/**
 * Re-enact a sequence fixture through the engine.
 *
 * Every member of the fixture becomes a `Member` (devices of one owner share that
 * owner's book, as their pairing would). Each step is pushed through the sending
 * member's own rule guard and state update, then delivered to each recipient,
 * which reacts as a real device would (in replay mode it never sends on its own).
 * Taps go to the member's tap list; expectations are compared with the member's
 * own picture of the scope.
 *
 * The result is the first broken rule, worded like tools/stream_session.py,
 * or null when the trace follows the rules.
 */
import { OwnerBook } from "./book.ts";
import { Member, parseHideKey, RuleViolation, type LeaseObserver } from "./member.ts";
import { SeededRand } from "./rng.ts";
import type { Claimed, DeviceKind, MemberId, Message, OwnerId, Scope } from "./types.ts";

export interface FixtureOwner {
  id: OwnerId;
  role: "host" | "co_streamer" | "guest" | "helper";
  label?: string;
}

export interface FixtureMember {
  id: MemberId;
  owner?: string;
  kind: DeviceKind;
  serves?: ("witness" | "relay")[];
  label?: string;
}

export type FixtureStep =
  | { t: number; from: string; to?: "all" | string[]; msg: Message; note?: string }
  | { t: number; at: string; tap: "take_over"; scope?: Scope; note?: string }
  | { t: number; at: string; expect: Record<string, unknown>; note?: string };

export interface SequenceFixture {
  description?: string;
  session: string;
  lookup?: string;
  witness?: { valid_for_ms: number; lock_delay_ms: number };
  owners: Record<string, FixtureOwner>;
  members: Record<string, FixtureMember>;
  feeds?: Record<string, string>;
  steps: FixtureStep[];
  expect: "ok" | { error: string };
  bench?: string;
}

/** Holders per (scope, epoch) across the whole trace: the one thing no single device can know. */
export class HolderLedger implements LeaseObserver {
  readonly holders = new Map<string, { member: MemberId; claimed: Claimed }>();
  readonly started = new Set<Scope>();
  /** Every (scope, epoch) that ended up with more than one holder (allowed only for manual-manual). */
  readonly clashes: { scope: Scope; epoch: number; members: MemberId[]; claimed: Claimed[] }[] = [];

  check(scope: Scope, epoch: number, member: MemberId, claimed: Claimed): string | null {
    if (claimed === "start" && epoch === 0) return this.started.has(scope) ? "start claimed for a scope that already started" : null;
    const existing = this.holders.get(`${scope}|${epoch}`);
    if (existing && existing.member !== member && !(existing.claimed === "manual" && claimed === "manual")) {
      return `two holders for ${scope} epoch ${epoch}`;
    }
    return null;
  }

  hold(scope: Scope, epoch: number, member: MemberId, claimed: Claimed): void {
    this.started.add(scope);
    const key = `${scope}|${epoch}`;
    const existing = this.holders.get(key);
    if (!existing) this.holders.set(key, { member, claimed });
    else if (existing.member !== member) this.clashes.push({ scope, epoch, members: [existing.member, member], claimed: [existing.claimed, claimed] });
  }
}

/** Python's repr() for the values an expectation compares, so mismatch messages read the same. */
export function pyRepr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v.includes("'") && !v.includes('"') ? `"${v}"` : `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  if (Array.isArray(v)) return `[${v.map(pyRepr).join(", ")}]`;
  return JSON.stringify(v);
}

function pyEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export interface ReplayResult {
  verdict: string | null;
  members: Map<string, Member>;
  ledger: HolderLedger;
  /** Each member's picture of every scope after every step: views[step][alias][scope]. */
  views: Record<string, Record<string, unknown>>[];
}

export interface ReplayOptions {
  /** Record every member's view after each step. */
  recordViews?: boolean;
}

export function replayFixture(fx: SequenceFixture, opts: ReplayOptions = {}): ReplayResult {
  const ownerAlias = new Map(Object.entries(fx.owners).map(([a, o]) => [a, o.id]));
  const hostEntry = Object.values(fx.owners).find((o) => o.role === "host");
  if (!hostEntry) throw new Error("fixture has no host owner");
  const host = hostEntry.id;
  const memberAlias = new Map<MemberId, string>(Object.entries(fx.members).map(([a, m]) => [m.id, a]));
  const feedAlias = new Map<string, string>(Object.entries(fx.feeds ?? {}).map(([a, id]) => [id, a]));
  const witnessCfg = fx.witness ?? { valid_for_ms: 15000, lock_delay_ms: 10000 };
  const server = Object.values(fx.members).find((m) => m.serves?.includes("witness"));
  const books = new Map<OwnerId, OwnerBook>();
  for (const o of Object.values(fx.owners)) books.set(o.id, new OwnerBook(o.id, o.label));
  const directory = new Map<MemberId, OwnerId | null>();
  for (const m of Object.values(fx.members)) directory.set(m.id, m.owner ? ownerAlias.get(m.owner)! : null);

  let now = 0;
  const clock = { now: () => now, wall: () => new Date(Date.UTC(2026, 10, 15, 14, 0, 0) + now).toISOString() };
  const ledger = new HolderLedger();
  const members = new Map<string, Member>();
  for (const [alias, m] of Object.entries(fx.members)) {
    const owner = m.owner ? ownerAlias.get(m.owner)! : null;
    const book = owner ? books.get(owner)! : null;
    book?.addDevice({ member: m.id, kind: m.kind, source: "" });
    members.set(alias, new Member({
      session: fx.session, member: m.id, owner, kind: m.kind, host, book, clock,
      rand: new SeededRand(`replay:${alias}`), replay: true, serves: m.serves ?? [],
      validForMs: witnessCfg.valid_for_ms, lockDelayMs: witnessCfg.lock_delay_ms,
      ...(fx.lookup && server ? { witness: { server: server.id, lookup: fx.lookup } } : {}),
      observer: ledger, directory: new Map(directory),
    }));
  }
  // devices of one owner learn each other's stream-status source ids only from owner state
  for (const b of books.values()) for (const d of b.devices.values()) d.source = "";

  const label = (kind: string, feed: string | null) => (feed === null ? kind : `${kind}:${feedAlias.get(feed) ?? feed}`);
  const aliasOf = (id: MemberId | null) => (id === null ? null : memberAlias.get(id) ?? id);
  const pictureOf = (member: Member, scope: Scope, t: number) => {
    const v = member.view(scope, t);
    return {
      epoch: v.epoch,
      holder: aliasOf(v.holder),
      leads: v.leads,
      standby: v.standby,
      conflict: v.conflict,
      hides: [...member.hides].map((k) => {
        const { kind, feed } = parseHideKey(k);
        return label(kind, feed);
      }).sort(),
      applied: member.applied.map((a) => label(a.action, a.feed)),
      refused: member.refused.map((r) => r.split(":").map((p) => feedAlias.get(p) ?? p).join(":")),
      moved_to: aliasOf(v.moved_to),
      told_unknown: v.told_unknown,
      coordinator_unknown: v.coordinator_unknown,
    };
  };

  const views: Record<string, Record<string, unknown>>[] = [];
  const scopes: Scope[] = ["show", ...Object.values(fx.owners).map((o) => `owner:${o.id}` as Scope)];
  let lastT = -1;
  let verdict: string | null = null;
  for (const [index, step] of fx.steps.entries()) {
    try {
      if (step.t < lastT) throw new RuleViolation("time goes backwards");
      lastT = step.t;
      now = step.t;
      if ("tap" in step) {
        const m = members.get(step.at)!;
        m.taps.push({ scope: step.scope ?? "show", t: step.t });
      } else if ("expect" in step) {
        const m = members.get(step.at)!;
        const scope = (step.expect.scope as Scope | undefined) ?? "show";
        const got = pictureOf(m, scope, step.t) as Record<string, unknown>;
        for (const [key, want] of Object.entries(step.expect)) {
          if (key === "scope") continue;
          if (!(key in got)) throw new RuleViolation(`unknown expectation '${key}'`);
          const value = key === "hides" ? [...(want as string[])].sort() : want;
          if (!pyEqual(got[key], value)) throw new RuleViolation(`expected ${step.at}.${key} = ${pyRepr(value)}, got ${pyRepr(got[key])}`);
        }
      } else {
        const sender = members.get(step.from)!;
        const to = step.to ?? "all";
        const recipients = to === "all" ? [...members.keys()].filter((a) => a !== step.from && !members.get(a)!.left) : [...to];
        const ids = recipients.map((a) => members.get(a)!.id);
        const broken = sender.guardSend(step.msg, ids);
        if (broken) throw new RuleViolation(broken);
        sender.commitSend(step.msg, ids);
        for (const r of recipients) {
          const peer = members.get(r)!.deliver(sender.id, step.msg);
          if (peer) throw new RuleViolation(peer);
        }
      }
      if (opts.recordViews) {
        const snap: Record<string, Record<string, unknown>> = {};
        for (const [alias, m] of members) {
          snap[alias] = {};
          for (const scope of scopes) snap[alias][scope] = pictureOf(m, scope, step.t);
        }
        views.push(snap);
      }
    } catch (e) {
      if (!(e instanceof RuleViolation)) throw e;
      verdict = `step ${index}: ${e.rule}`;
      break;
    }
  }
  return { verdict, members, ledger, views };
}

/** The verdict line `tools/stream_session.py sequence` prints for a fixture. */
export function verdictLine(verdict: string | null): string {
  return verdict === null ? "follows the rules" : `breaks a rule: ${verdict}`;
}

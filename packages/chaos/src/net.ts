/**
 * A seeded virtual network for stream-session members.
 *
 * Links are directional and each has its own state: up or cut, a drop rate, a delay
 * range and a duplication rate. Messages are delivered in (time, sequence) order, so a
 * run is fully determined by its seed.
 *
 * Two delivery modes:
 *
 * - `linearizable`: when a message reaches the front of the queue for one recipient, the
 *   network asks its sender whether it still stands by it (`stillValid`). If it does, the
 *   message is put on the wire at that instant and delivered; if not (the sender saw a
 *   higher epoch, sent a newer record, handed over, powered off), it is dropped. The
 *   resulting trace is one the synchronous reference checker can judge: every step is a
 *   message its sender would send at that moment. Delays, loss, partitions, power pulls,
 *   duplicates of idempotent messages and reordering across senders all still happen.
 * - `raw`: messages are delivered exactly as queued, late, twice or out of order. Traces
 *   from this mode are judged by the TypeScript invariants only (the reference checker's
 *   synchronous model can't express two messages crossing in flight).
 *
 * Membership messages (invite, join, grant, revoke, leave) travel over a reliable channel
 * with no delay, to every recipient at once, as the owner apps' own sync would deliver
 * them. Claims and claim results are request/response pairs: a claim only gets through
 * when both directions of the link to the server are up, and its result comes back at once.
 */
import { classOf, type Member, type SendMeta, type Transport } from "../../typescript/src/member.ts";
import type { SeededRand } from "../../typescript/src/rng.ts";
import type { MemberId, Message } from "../../typescript/src/types.ts";

export interface LinkState {
  up: boolean;
  drop: number;
  minDelay: number;
  maxDelay: number;
  dup: number;
}

export type NetMode = "linearizable" | "raw";

interface InFlight {
  at: number;
  seq: number;
  from: MemberId;
  to: MemberId;
  msg: Message;
  meta: SendMeta;
  copy: number;
}

export interface DeliveryEvent {
  t: number;
  from: MemberId;
  to: MemberId[];
  msg: Message;
}

export interface NetStats {
  sent: number;
  delivered: number;
  dropped: number;
  cut: number;
  stale: number;
  duplicated: number;
  deadRecipient: number;
}

/** Messages that must never arrive twice (the reference model treats a repeat as a new act). */
const NEVER_DUPLICATE = new Set(["handed", "claim_result", "transfer", "invite", "join", "grant", "revoke", "leave", "moved"]);

const QUANTUM_MS = 50;

export class VirtualNetwork implements Transport {
  readonly nodes = new Map<MemberId, Member>();
  private readonly links = new Map<string, LinkState>();
  private queue: InFlight[] = [];
  private seq = 0;
  readonly stats: NetStats = { sent: 0, delivered: 0, dropped: 0, cut: 0, stale: 0, duplicated: 0, deadRecipient: 0 };
  /** Called for every message put on the wire (before the recipients handle it). */
  onDeliver: ((e: DeliveryEvent) => void) | undefined;
  /** Called when a recipient reports a rule its sender broke. */
  onPeerViolation: ((from: MemberId, to: MemberId, msg: Message, rule: string) => void) | undefined;
  defaults: LinkState = { up: true, drop: 0, minDelay: 20, maxDelay: 120, dup: 0 };
  /** Per-link defaults, when some links should differ from `defaults` (e.g. a lossless path to a server). */
  defaultsFor: ((from: MemberId, to: MemberId) => Partial<LinkState>) | undefined;

  private baseline(from: MemberId, to: MemberId): LinkState {
    return { ...this.defaults, ...(this.defaultsFor?.(from, to) ?? {}) };
  }

  readonly rand: SeededRand;
  readonly mode: NetMode;
  readonly now: () => number;
  readonly setNow: (t: number) => void;

  constructor(rand: SeededRand, mode: NetMode, now: () => number, setNow: (t: number) => void) {
    this.rand = rand;
    this.mode = mode;
    this.now = now;
    this.setNow = setNow;
  }

  attach(m: Member): void {
    this.nodes.set(m.id, m);
    m.transport = this;
  }

  link(from: MemberId, to: MemberId): LinkState {
    const k = `${from}>${to}`;
    let l = this.links.get(k);
    if (!l) {
      l = this.baseline(from, to);
      this.links.set(k, l);
    }
    return l;
  }

  setLink(from: MemberId, to: MemberId, patch: Partial<LinkState>): void {
    // a fault on a link nobody uses would silently do nothing: refuse unknown members
    if (!this.nodes.has(from) || !this.nodes.has(to)) throw new Error(`no such link ${from} -> ${to}`);
    Object.assign(this.link(from, to), patch);
  }

  /** Cut (or restore) both directions between two members. */
  cut(a: MemberId, b: MemberId, up = false): void {
    this.setLink(a, b, { up });
    this.setLink(b, a, { up });
  }

  /** Split members into groups that can't reach each other (members in no group keep their links). */
  partition(groups: MemberId[][]): void {
    const groupOf = new Map<MemberId, number>();
    groups.forEach((g, i) => g.forEach((m) => groupOf.set(m, i)));
    for (const a of groupOf.keys()) for (const b of groupOf.keys()) if (a !== b) this.setLink(a, b, { up: groupOf.get(a) === groupOf.get(b) });
  }

  healAll(): void {
    for (const [k, l] of this.links) {
      const [from, to] = k.split(">") as [MemberId, MemberId];
      Object.assign(l, this.baseline(from, to));
    }
  }

  pending(): number {
    return this.queue.length;
  }

  nextAt(): number | null {
    return this.queue.length ? this.queue[0]!.at : null;
  }

  private delayFor(l: LinkState): number {
    const d = l.minDelay + this.rand.float() * (l.maxDelay - l.minDelay);
    return Math.max(QUANTUM_MS, Math.ceil(d / QUANTUM_MS) * QUANTUM_MS);
  }

  private enqueue(f: InFlight): void {
    // keep the queue sorted by (at, seq); it stays small
    let i = this.queue.length;
    while (i > 0 && (this.queue[i - 1]!.at > f.at || (this.queue[i - 1]!.at === f.at && this.queue[i - 1]!.seq > f.seq))) i--;
    this.queue.splice(i, 0, f);
  }

  send(from: Member, msg: Message, to: MemberId[], meta: SendMeta): void {
    const t = this.now();
    this.stats.sent += to.length;
    const cls = meta.cls ?? classOf(msg);
    if (cls === "membership") {
      // reliable, at once, one step for all recipients
      const live = to.filter((r) => this.nodes.get(r)?.powered);
      this.emit({ t, from: from.id, to: [...to], msg });
      for (const r of live) this.handOver(from.id, r, msg, meta);
      return;
    }
    if (this.mode === "linearizable" && (msg.type === "record" || msg.type === "owner_state")) {
      // A coordinator acts on its lease from the moment it sends it; the trace says so at once
      // (a step with no recipients), and each delivery follows as its own step.
      this.emit({ t, from: from.id, to: [], msg });
    }
    for (const r of to) {
      if (r === from.id) {
        this.enqueue({ at: t, seq: this.seq++, from: from.id, to: r, msg, meta, copy: 0 });
        continue;
      }
      const l = this.link(from.id, r);
      if (msg.type === "claim") {
        // request/response: needs both directions now
        if (!l.up || !this.link(r, from.id).up) {
          this.stats.cut++;
          continue;
        }
      } else if (!l.up) {
        this.stats.cut++;
        continue;
      }
      if (msg.type === "claim_result") {
        this.enqueue({ at: t, seq: this.seq++, from: from.id, to: r, msg, meta, copy: 0 });
        continue;
      }
      if (l.drop > 0 && this.rand.chance(l.drop)) {
        this.stats.dropped++;
        continue;
      }
      this.enqueue({ at: t + this.delayFor(l), seq: this.seq++, from: from.id, to: r, msg, meta, copy: 0 });
      if (l.dup > 0 && !NEVER_DUPLICATE.has(msg.type) && this.rand.chance(l.dup)) {
        this.stats.duplicated++;
        this.enqueue({ at: t + this.delayFor(l) + QUANTUM_MS, seq: this.seq++, from: from.id, to: r, msg, meta, copy: 1 });
      }
    }
  }

  /** Deliver everything due at or before `until`, advancing the clock to each delivery. */
  deliverUntil(until: number): void {
    while (this.queue.length && this.queue[0]!.at <= until) {
      const f = this.queue.shift()!;
      if (f.at > this.now()) this.setNow(f.at);
      this.deliverOne(f);
    }
  }

  private deliverOne(f: InFlight): void {
    const sender = this.nodes.get(f.from);
    const recipient = this.nodes.get(f.to);
    if (!sender || !recipient) return;
    if (!recipient.powered) {
      this.stats.deadRecipient++;
      return;
    }
    if (this.mode === "linearizable") {
      if (f.msg.type !== "claim_result" && (!sender.powered || !sender.stillValid(f.msg, f.to))) {
        this.stats.stale++;
        return;
      }
    }
    this.emit({ t: this.now(), from: f.from, to: [f.to], msg: f.msg });
    sender.onTransmitted(f.msg);
    this.handOver(f.from, f.to, f.msg, f.meta);
  }

  private emit(e: DeliveryEvent): void {
    this.stats.delivered += e.to.length;
    this.onDeliver?.(e);
  }

  private handOver(from: MemberId, to: MemberId, msg: Message, meta: SendMeta): void {
    const recipient = this.nodes.get(to)!;
    const peer = recipient.deliver(from, msg, meta.proof !== undefined ? { proof: meta.proof } : undefined);
    if (peer) this.onPeerViolation?.(from, to, msg, peer);
  }
}

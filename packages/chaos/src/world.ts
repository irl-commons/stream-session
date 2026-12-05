/**
 * A whole show in one process: the host's PC, phone, backpack box and companion, a
 * co-streamer with a phone and a box, a guest, a moderator and (optionally) a
 * coordination server, all real `Member`s talking over a seeded `VirtualNetwork`.
 *
 * The world plays the parts the protocol leaves to the apps and the media path:
 * pairing within an owner (a shared OwnerBook, session keys handed over on rotation),
 * the ingest the mixer watches, what each carrier knows about its own feed, and a
 * user who taps "take over" and presses buttons. It records every message put on the
 * wire as a step of a sequence fixture, so a run can be judged by the reference checker.
 */
import { OwnerBook } from "../../typescript/src/book.ts";
import { lookupFor, newKey, newSessionId, newShortId, parseInviteLink } from "../../typescript/src/keys.ts";
import { hideKey, Member, parseHideKey, type MediaView } from "../../typescript/src/member.ts";
import { forbiddenPaths, type CarrierStatus } from "../../typescript/src/projection.ts";
import { SeededRand } from "../../typescript/src/rng.ts";
import type { SequenceFixture, FixtureStep } from "../../typescript/src/replay.ts";
import {
  levelRank, locationRank, ownerScope, type DeviceKind, type FeedId, type MemberId, type Message, type OwnerId,
  type ProjectionMsg, type Scope, type ShowCap,
} from "../../typescript/src/types.ts";
import { VirtualNetwork, type NetMode } from "./net.ts";

export interface WorldOptions {
  seed: string;
  mode?: NetMode;
  /** A coordination server serves as witness (and relay). */
  witness?: boolean;
  /** Owners let their devices claim through the witness without a tap. Needs `witness`. */
  autoFailover?: boolean;
  coStreamer?: boolean;
  guest?: boolean;
  moderator?: boolean;
  validForMs?: number;
  lockDelayMs?: number;
}

export interface DeviceSpec {
  alias: string;
  owner: string | null;
  kind: DeviceKind;
  caps?: ShowCap[];
  label: string;
}

export interface OwnerSpec {
  alias: string;
  role: "host" | "co_streamer" | "guest" | "helper";
  label: string;
}

export const OWNERS: OwnerSpec[] = [
  { alias: "kim", role: "host", label: "Kim" },
  { alias: "ari", role: "co_streamer", label: "Ari" },
  { alias: "gus", role: "guest", label: "Gus" },
  { alias: "mo", role: "helper", label: "Mo" },
];

export const DEVICES: DeviceSpec[] = [
  { alias: "pc", owner: "kim", kind: "pc", caps: ["show.view", "show.hide", "show.mix"], label: "PC (OBS)" },
  { alias: "phone", owner: "kim", kind: "phone", caps: ["show.view", "show.hide", "show.mix"], label: "Phone" },
  { alias: "box", owner: "kim", kind: "box", caps: ["show.view", "show.hide", "show.mix"], label: "Backpack box" },
  { alias: "companion", owner: "kim", kind: "companion", caps: ["show.view", "show.hide"], label: "Companion" },
  { alias: "ari_phone", owner: "ari", kind: "phone", label: "Ari's phone" },
  { alias: "ari_box", owner: "ari", kind: "box", label: "Ari's box" },
  { alias: "gus_phone", owner: "gus", kind: "phone", label: "Guest phone" },
  { alias: "mo_pc", owner: "mo", kind: "pc", label: "Moderator" },
  { alias: "relay", owner: null, kind: "server", label: "Coordination server" },
];

/** Private facts about devices that must never reach another owner. */
export interface Secrets {
  installIds: Set<string>;
  wifiNames: Set<string>;
  places: Set<string>;
  coords: Set<string>;
  tokens: Set<string>;
}

export interface InvariantFailure {
  t: number;
  rule: string;
  detail: string;
}

const BASE_TIME = Date.UTC(2026, 11, 5, 20, 0, 0);
const TICK_MS = 100;

export class World implements MediaView {
  readonly opts: Required<WorldOptions>;
  readonly rand: SeededRand;
  t = 0;
  readonly session: string;
  readonly net: VirtualNetwork;
  readonly ownerId = new Map<string, OwnerId>();
  readonly ownerAlias = new Map<OwnerId, string>();
  readonly books = new Map<string, OwnerBook>();
  readonly members = new Map<string, Member>();
  readonly alias = new Map<MemberId, string>();
  readonly specs = new Map<string, DeviceSpec>();
  readonly feeds = new Map<string, FeedId>();
  readonly feedOwner = new Map<FeedId, string>();
  readonly uplink = new Map<string, boolean>();
  readonly steps: FixtureStep[] = [];
  readonly failures: InvariantFailure[] = [];
  readonly secrets: Secrets = { installIds: new Set(), wifiNames: new Set(), places: new Set(), coords: new Set(), tokens: new Set() };
  /** Hides someone permitted asked for and nobody permitted released (the user's intent). */
  readonly inForce = new Set<string>();
  readonly holders = new Map<string, Set<MemberId>>();
  readonly holderClaims = new Map<string, Set<string>>();
  readonly peerViolations: string[] = [];
  readonly log: string[] = [];
  readonly taps: { alias: string; scope: Scope; t: number }[] = [];
  lookup = "";
  record = true;
  private lastTick = 0;
  private sessionKey0: Uint8Array;
  readonly joinedAliases = new Set<string>();
  readonly grantsByHolder = new Map<string, string>();
  private readonly pendingInvites = new Map<string, { issuer: MemberId; role: string }>();

  constructor(o: WorldOptions) {
    this.opts = {
      seed: o.seed, mode: o.mode ?? "linearizable", witness: o.witness ?? false, autoFailover: (o.autoFailover ?? false) && (o.witness ?? false),
      coStreamer: o.coStreamer ?? true, guest: o.guest ?? true, moderator: o.moderator ?? true,
      validForMs: o.validForMs ?? 15000, lockDelayMs: o.lockDelayMs ?? 10000,
    };
    this.rand = new SeededRand(`world:${o.seed}`);
    const ids = this.rand.fork("ids");
    this.session = newSessionId(ids);
    this.net = new VirtualNetwork(this.rand.fork("net"), this.opts.mode, () => this.t, (t) => { this.t = t; });
    this.net.onDeliver = (e) => this.onDelivered(e.t, e.from, e.to, e.msg);
    this.net.onPeerViolation = (from, to, msg, rule) => this.fail("peer", `${this.alias.get(to)} says ${this.alias.get(from)}'s ${msg.type} broke: ${rule}`);
    for (const o of OWNERS) {
      const id = newShortId(ids);
      this.ownerId.set(o.alias, id);
      this.ownerAlias.set(id, o.alias);
      this.books.set(o.alias, new OwnerBook(id, o.label));
    }
    this.sessionKey0 = newKey(ids);
    this.lookup = lookupFor(this.sessionKey0);
    const kim = this.books.get("kim")!;
    kim.sessionKeys.set(0, this.sessionKey0);
    kim.autoFailover = this.opts.autoFailover;
    kim.scopeSecrets.set("show", newKey(ids));
    kim.scopeSecrets.set(ownerScope(kim.owner), newKey(ids));
    const ari = this.books.get("ari")!;
    ari.scopeSecrets.set(ownerScope(ari.owner), newKey(ids));
    for (const f of ["kim_cam", "ari_cam"]) {
      const id = newShortId(ids);
      this.feeds.set(f, id);
      this.feedOwner.set(id, f.split("_")[0]!);
    }
    kim.feeds.set(this.feeds.get("kim_cam")!, { feed: this.feeds.get("kim_cam")!, owner: kim.owner, ingest: "kim-main", label: "Kim cam" });
    kim.feeds.set(this.feeds.get("ari_cam")!, { feed: this.feeds.get("ari_cam")!, owner: ari.owner, ingest: "kim-guest-1" });
    ari.feeds.set(this.feeds.get("ari_cam")!, { feed: this.feeds.get("ari_cam")!, owner: ari.owner });

    const server = DEVICES.find((d) => d.kind === "server")!;
    for (const d of DEVICES) {
      if (d.kind === "server" && !this.opts.witness) continue;
      if (d.owner === "ari" && !this.opts.coStreamer) continue;
      if (d.owner === "gus" && !this.opts.guest) continue;
      if (d.owner === "mo" && !this.opts.moderator) continue;
      const id = newShortId(ids);
      const owner = d.owner ? this.ownerId.get(d.owner)! : null;
      const book = d.owner ? this.books.get(d.owner)! : null;
      const install = `inst-${d.alias}-${newShortId(ids).slice(0, 8)}`;
      this.secrets.installIds.add(install);
      this.secrets.wifiNames.add(`WLAN-${d.alias}-home`);
      if (book) book.addDevice({ member: id, kind: d.kind, source: install, ...(d.caps ? { caps: d.caps } : {}), label: d.label });
      const m = new Member({
        session: this.session, member: id, owner, kind: d.kind, host: this.ownerId.get("kim")!, book, label: d.label,
        clock: { now: () => this.t, wall: () => new Date(BASE_TIME + this.t).toISOString() },
        rand: this.rand.fork(`member:${d.alias}`), media: this,
        validForMs: this.opts.validForMs, lockDelayMs: this.opts.lockDelayMs,
        ...(d.kind === "server" ? { serves: ["witness", "relay"] as ("witness" | "relay")[] } : {}),
        ...(this.opts.witness ? { witness: { server: "", lookup: this.lookup } } : {}),
      });
      this.members.set(d.alias, m);
      this.alias.set(id, d.alias);
      this.specs.set(d.alias, d);
      this.uplink.set(d.alias, true);
      this.net.attach(m);
      m.onKeyRotated = (gen, key) => this.handOutKey(gen, key);
    }
    if (this.opts.witness) {
      const srv = this.members.get(server.alias)!;
      for (const m of this.members.values()) if (m.witness) m.witness.server = srv.id;
      // the first holders register their scopes with the server: claim key and lease timings
      for (const b of this.books.values()) {
        for (const [scope, secret] of b.scopeSecrets) {
          srv.witnessCore.register(this.lookup, scope, { claimKey: claimKeyFor(secret, scope), validForMs: this.opts.validForMs, lockDelayMs: this.opts.lockDelayMs });
        }
      }
    }
    // the host's devices are all in the show from the start (pairing), so they join no invite
    for (const d of DEVICES) if (d.owner === "kim") this.joinedAliases.add(d.alias);
    this.secrets.places.add("Leipzig Südvorstadt");
    this.secrets.coords.add("51.3201");
    this.secrets.coords.add("12.3788");
  }

  // ---------------------------------------------------------------- lookup

  m(alias: string): Member {
    const x = this.members.get(alias);
    if (!x) throw new Error(`no member ${alias}`);
    return x;
  }

  has(alias: string): boolean {
    return this.members.has(alias);
  }

  aliases(owner?: string): string[] {
    return [...this.members.keys()].filter((a) => owner === undefined || this.specs.get(a)!.owner === owner);
  }

  id(alias: string): MemberId {
    return this.m(alias).id;
  }

  owner(alias: string): OwnerId {
    return this.ownerId.get(alias)!;
  }

  private fail(rule: string, detail: string): void {
    this.failures.push({ t: this.t, rule, detail });
  }

  note(text: string): void {
    this.log.push(`${(this.t / 1000).toFixed(1)}s ${text}`);
  }

  // ----------------------------------------------------------------- media

  /** The device carrying an owner's feed: whoever coordinates that owner's scope, if it's up. */
  carrierOf(ownerAlias: string): string | null {
    for (const a of this.aliases(ownerAlias)) {
      const m = this.m(a);
      if (m.powered && m.leads(ownerScope(this.owner(ownerAlias)))) return a;
    }
    return null;
  }

  ingest(): { feed: FeedId; owner: OwnerId; carrier: MemberId | null; arriving: "up" | "down" | "unknown"; ingest?: string }[] {
    const out: { feed: FeedId; owner: OwnerId; carrier: MemberId | null; arriving: "up" | "down" | "unknown"; ingest?: string }[] = [];
    for (const [fa, fid] of this.feeds) {
      const oa = this.feedOwner.get(fid)!;
      if (!this.aliases(oa).length) continue;
      const c = this.carrierOf(oa);
      const up = c !== null && this.m(c).powered && this.uplink.get(c) === true;
      out.push({ feed: fid, owner: this.owner(oa), carrier: c ? this.id(c) : null, arriving: up ? "up" : "down", ingest: fa === "kim_cam" ? "kim-main" : "kim-guest-1" });
    }
    return out;
  }

  readyToCarry(member: MemberId): boolean {
    const a = this.alias.get(member)!;
    return this.m(a).powered && this.uplink.get(a) === true;
  }

  carrierStatus(member: MemberId, feed: FeedId): CarrierStatus | null {
    const a = this.alias.get(member);
    if (!a) return null;
    const spec = this.specs.get(a)!;
    const m = this.m(a);
    const book = this.books.get(spec.owner!)!;
    const up = m.powered && this.uplink.get(a) === true;
    const wall = new Date(BASE_TIME + this.t).toISOString();
    return {
      state: up ? "up" : "down",
      picture: "camera",
      installId: book.devices.get(member)!.source,
      boot: "b00t" + a.length,
      statusSeq: Math.floor(this.t / 1000),
      kind: spec.kind,
      generated: wall,
      live: { state: "live" },
      findings: [{
        code: "link.idle_connected", subject: { kind: "link", id: "wwan1", label: `WLAN-${a}-home` }, status: "active", severity: up ? "info" : "warning",
        confidence: "measured", since: wall, still_live: true, evidence: [{ key: "link.tx_rate", value: 640, unit: "bit/s", window_ms: 20000 }],
      }],
      checked: [{ subject: { kind: "link", id: "wlan0", label: `WLAN-${a}-home` }, state: "ok", as_of: wall }],
      ingest: feed === this.feeds.get("kim_cam") ? "kim-main" : "kim-guest-1",
      media: { codec: "hevc", width: 1920, height: 1080, fps: 30, bitrate_bps: 6000000 },
      expectedGapMs: 800,
      location: { area: "Leipzig Südvorstadt", lat: 51.3201, lon: 12.3788, accuracy_m: 25, as_of: wall },
    };
  }

  // ------------------------------------------------------------ key handout

  /** A new session key goes to the remaining owners over their paired channels (14.1). */
  private handOutKey(gen: number, key: Uint8Array): void {
    const kim = this.books.get("kim")!;
    for (const [alias, b] of this.books) {
      if (alias === "kim") continue;
      if (kim.removedOwners.has(b.owner)) continue;
      const stillIn = this.aliases(alias).some((a) => this.joinedAliases.has(a) && !kim.left.has(this.id(a)));
      if (stillIn) b.sessionKeys.set(gen, key);
    }
  }

  // ------------------------------------------------------------ recording

  private onDelivered(t: number, from: MemberId, to: MemberId[], msg: Message): void {
    if (this.record) {
      this.steps.push({ t, from: this.alias.get(from)!, to: to.map((x) => this.alias.get(x)!), msg: structuredClone(msg) });
    }
    if (msg.type === "record" || msg.type === "owner_state") {
      const key = `${msg.lease.scope}|${msg.lease.epoch}`;
      let h = this.holders.get(key);
      if (!h) this.holders.set(key, (h = new Set()));
      h.add(msg.lease.holder);
      let c = this.holderClaims.get(key);
      if (!c) this.holderClaims.set(key, (c = new Set()));
      c.add(msg.lease.claimed);
      if (h.size > 1 && !(c.size === 1 && c.has("manual"))) {
        this.fail("two-holders", `${key} held by ${[...h].map((x) => this.alias.get(x)).join(", ")} (${[...c].join("/")})`);
      }
    }
    this.checkLeaks(from, to, msg);
  }

  /** No secret and no ungranted field ever reaches another owner. */
  private checkLeaks(from: MemberId, to: MemberId[], msg: Message): void {
    const fromOwner = this.specs.get(this.alias.get(from)!)!.owner;
    const text = JSON.stringify(msg);
    if (text.includes("sst0_")) this.fail("leak", `${msg.type} carries an invite token`);
    for (const r of to) {
      const ra = this.alias.get(r)!;
      const rOwner = this.specs.get(ra)!.owner;
      if (rOwner === fromOwner) continue;
      for (const s of this.secrets.installIds) if (text.includes(s)) this.fail("leak", `${msg.type} to ${ra} carries an install id`);
      for (const s of this.secrets.wifiNames) if (text.includes(s)) this.fail("leak", `${msg.type} to ${ra} carries a network name`);
      if (msg.type !== "projection") {
        for (const s of [...this.secrets.places, ...this.secrets.coords]) if (text.includes(s)) this.fail("leak", `${msg.type} to ${ra} carries location`);
        continue;
      }
      this.checkProjection(msg, ra);
    }
  }

  private checkProjection(p: ProjectionMsg, ra: string): void {
    const issuerAlias = this.ownerAlias.get(p.from)!;
    const holderAlias = this.ownerAlias.get(p.to)!;
    if (this.specs.get(ra)!.owner !== holderAlias) this.fail("leak", `projection for ${holderAlias} delivered to ${ra}`);
    const g = this.books.get(issuerAlias)!.grants.get(p.grant);
    if (!g) {
      this.fail("leak", `projection under a grant its issuer doesn't know`);
      return;
    }
    if (levelRank(p.level) > levelRank(g.msg.level)) this.fail("leak", `projection to ${ra} above its grant's level`);
    if (locationRank(p.shares_location) > locationRank(g.msg.location)) this.fail("leak", `projection to ${ra} shares more location than granted`);
    const bad = forbiddenPaths(p);
    if (bad.length) this.fail("leak", `projection to ${ra} at ${p.level} carries ${bad.join(", ")}`);
    const text = JSON.stringify(p);
    if (p.shares_location !== "live") for (const c of this.secrets.coords) if (text.includes(c)) this.fail("leak", `projection to ${ra} carries coordinates`);
    if (p.shares_location === "off") for (const c of this.secrets.places) if (text.includes(c)) this.fail("leak", `projection to ${ra} carries a place`);
  }

  // ------------------------------------------------------------------ time

  /** Run the world for `ms` milliseconds of simulated time. */
  run(ms: number): void {
    const until = this.t + ms;
    while (this.t < until) {
      const next = Math.min(until, this.lastTick + TICK_MS);
      this.net.deliverUntil(next);
      this.t = next;
      if (next >= this.lastTick + TICK_MS) {
        this.lastTick = next;
        for (const m of this.members.values()) if (m.powered) m.tick();
        this.net.deliverUntil(this.t);
        this.checkLeaders();
      }
    }
  }

  /** At no moment may two devices coordinate one scope at one epoch (manual-manual excepted: flagged as a conflict). */
  private checkLeaders(): void {
    const byKey = new Map<string, string[]>();
    for (const [a, m] of this.members) {
      if (!m.powered) continue;
      for (const [scope, s] of m.scopes) {
        if (!m.leads(scope) || s.leads === null) continue;
        const k = `${scope}|${s.leads}`;
        const l = byKey.get(k) ?? [];
        l.push(a);
        byKey.set(k, l);
      }
    }
    for (const [k, l] of byKey) {
      if (l.length < 2) continue;
      const manual = l.every((a) => this.m(a).scopes.get(k.split("|")[0] as Scope)!.claimed === "manual");
      if (!manual) this.fail("two-coordinators", `${k} coordinated by ${l.join(" and ")}`);
    }
  }

  // ------------------------------------------------------------- the user

  /** The highest epoch any device has reached for a scope. */
  maxEpoch(scope: Scope): number {
    let e = 0;
    for (const m of this.members.values()) e = Math.max(e, m.scopes.get(scope)?.epoch ?? 0);
    return e;
  }

  leaderOf(scope: Scope): string | null {
    const e = this.maxEpoch(scope);
    for (const [a, m] of this.members) if (m.powered && m.leads(scope) && m.scopes.get(scope)!.leads === e) return a;
    return null;
  }

  transferInProgress(scope: Scope): boolean {
    for (const m of this.members.values()) {
      const s = m.scopes.get(scope);
      if (s && ((s.transferOut && !s.transferOut.handedSent) || (s.transferIn && !s.transferIn.handed))) return true;
    }
    return false;
  }

  hostScopes(): Scope[] {
    return ["show", ownerScope(this.owner("kim"))];
  }

  /** Go live on the PC: it starts the show and the host's own scope. */
  start(at = "pc"): void {
    const m = this.m(at);
    for (const s of this.hostScopes()) m.start(s);
    if (this.has("ari_phone")) this.m("ari_phone").start(ownerScope(this.owner("ari")));
    this.net.deliverUntil(this.t);
  }

  /** "Move to …": the coordinator hands the show (and the host's own scope) to another device. */
  move(target: string): boolean {
    let moved = false;
    for (const scope of this.hostScopes()) {
      const from = this.leaderOf(scope);
      if (!from || from === target || this.transferInProgress(scope)) continue;
      try {
        this.m(from).moveTo(scope, this.id(target));
        moved = true;
      } catch {
        // not now
      }
    }
    if (moved) this.note(`move to ${target}`);
    this.net.deliverUntil(this.t);
    return moved;
  }

  moveOwner(ownerAlias: string, target: string): boolean {
    const scope = ownerScope(this.owner(ownerAlias));
    const from = this.leaderOf(scope);
    if (!from || from === target || this.transferInProgress(scope)) return false;
    try {
      this.m(from).moveTo(scope, this.id(target));
    } catch {
      return false;
    }
    this.net.deliverUntil(this.t);
    return true;
  }

  /** The streamer taps "take over" on a device (for every scope that device offers). */
  tap(alias: string, scopes?: Scope[]): boolean {
    const m = this.m(alias);
    let any = false;
    for (const scope of scopes ?? (this.specs.get(alias)!.owner === "kim" ? this.hostScopes() : [ownerScope(m.owner!)])) {
      if (!m.takeoverOffer(scope)) continue;
      this.taps.push({ alias, scope, t: this.t });
      if (this.record) this.steps.push({ t: this.t, at: alias, tap: "take_over", scope });
      m.tap(scope);
      any = true;
    }
    if (any) this.note(`tap on ${alias}`);
    this.net.deliverUntil(this.t);
    return any;
  }

  /** A hide from a permitted member (the moderator on an incident, the companion, the streamer). */
  hide(by: string, action: "brb_on" | "off_air", feedAlias?: string): void {
    const m = this.m(by);
    const feed = feedAlias ? this.feeds.get(feedAlias) : undefined;
    if (!m.mayOrder(action, feed ?? null, "show")) return;
    m.order(action, feed);
    this.inForce.add(hideKey(action === "brb_on" ? "brb" : "off_air", feed ?? null));
    this.note(`${by} ${action}${feedAlias ? " " + feedAlias : ""}`);
    this.net.deliverUntil(this.t);
  }

  /** The streamer shows more on the coordinator itself (BRB off, a feed back on air). */
  showMore(action: "brb_off" | "on_air", feedAlias?: string): boolean {
    const leader = this.leaderOf("show");
    if (!leader) return false;
    const m = this.m(leader);
    const before = m.applied.length;
    const feed = feedAlias ? this.feeds.get(feedAlias) : undefined;
    m.order(action, feed);
    this.net.deliverUntil(this.t);
    const done = m.applied.length > before && m.applied[m.applied.length - 1]!.action === action;
    if (done) {
      this.inForce.delete(hideKey(action === "brb_off" ? "brb" : "off_air", feed ?? null));
      this.note(`${leader} ${action}${feedAlias ? " " + feedAlias : ""}`);
    }
    return done;
  }

  /** Ari (or a holder of Ari's feed.hide) covers Ari's camera at the source. */
  privacy(by: string, on: boolean): void {
    const feed = this.feeds.get("ari_cam")!;
    const m = this.m(by);
    m.order(on ? "privacy_on" : "privacy_off", feed, { scope: ownerScope(this.owner("ari")) });
    this.net.deliverUntil(this.t);
  }

  /** Split the network into groups of devices (by alias); links across groups go down. */
  partition(groups: string[][]): void {
    this.net.partition(groups.map((g) => g.map((a) => this.id(a))));
    this.note(`partition ${groups.map((g) => g.join(",")).join(" | ")}`);
  }

  powerOff(alias: string): void {
    this.m(alias).powerOff();
    this.note(`power pulled on ${alias}`);
  }

  powerOn(alias: string): void {
    const m = this.m(alias);
    if (m.powered) return;
    m.wake();
    this.note(`${alias} back on`);
    this.net.deliverUntil(this.t);
  }

  // ------------------------------------------------------------ membership

  private hostIssuer(): Member | null {
    const l = this.leaderOf("show");
    return l ? this.m(l) : null;
  }

  /** The host shows an invite QR; every device of `ownerAlias` scans it and joins. Returns whether it worked. */
  invite(ownerAlias: string, role: "co_streamer" | "guest" | "helper", offers: Parameters<Member["invite"]>[1]): boolean {
    const link = this.createInvite(ownerAlias, role, offers);
    return link !== null && this.scanInvite(ownerAlias, link);
  }

  /** The host's coordinator makes an invite; the link is what the QR code carries. */
  createInvite(ownerAlias: string, role: "co_streamer" | "guest" | "helper", offers: Parameters<Member["invite"]>[1]): string | null {
    const issuer = this.hostIssuer();
    if (!issuer) return null;
    const { link, token } = issuer.invite(role, offers, { uses: this.aliases(ownerAlias).length, ttlMs: 300000 });
    this.secrets.tokens.add(token);
    this.pendingInvites.set(link, { issuer: issuer.id, role });
    this.net.deliverUntil(this.t);
    return link;
  }

  /** The devices of `ownerAlias` scan an invite link and join through the device that issued it. */
  scanInvite(ownerAlias: string, link: string): boolean {
    const pending = this.pendingInvites.get(link);
    if (!pending) return false;
    const issuer = this.m(this.alias.get(pending.issuer)!);
    const parsed = parseInviteLink(link);
    const inv = issuer.inviteLinks.get(parsed.invite)?.invite;
    if (!inv) return false;
    let any = false;
    for (const a of this.aliases(ownerAlias)) {
      const m = this.m(a);
      if (!m.powered || this.joinedAliases.has(a)) continue;
      m.join(inv, parsed.token, [issuer.id], this.specs.get(a)!.label);
      this.joinedAliases.add(a);
      any = true;
      this.net.deliverUntil(this.t);
    }
    if (!any) return false;
    // the grant the host issued in answer to the join
    const kim = this.books.get("kim")!;
    for (const g of kim.grants.grants.values()) if (g.msg.invite === inv.invite) this.grantsByHolder.set(ownerAlias, g.msg.grant);
    // the newcomer's apps get the session key over the host's paired channel
    const b = this.books.get(ownerAlias)!;
    for (const [gen, key] of kim.sessionKeys) b.sessionKeys.set(gen, key);
    this.note(`${ownerAlias} joined as ${pending.role}`);
    return true;
  }

  /** Another owner gives the host consent and visibility over their feed (10.4). */
  consent(ownerAlias: string, caps: Parameters<Member["grant"]>[1], level: Parameters<Member["grant"]>[2], location: Parameters<Member["grant"]>[3]): boolean {
    const scope = ownerScope(this.owner(ownerAlias));
    const issuerAlias = this.leaderOf(scope) ?? this.aliases(ownerAlias).find((a) => this.m(a).powered);
    if (!issuerAlias) return false;
    const issuer = this.m(issuerAlias);
    const to = this.aliases("kim").filter((a) => this.m(a).powered).map((a) => this.id(a));
    issuer.grant(this.owner("kim"), caps, level, location, to);
    this.net.deliverUntil(this.t);
    return true;
  }

  /** The host removes an owner: revoke its grant (10.6). */
  remove(ownerAlias: string): boolean {
    const issuer = this.hostIssuer();
    const g = this.grantsByHolder.get(ownerAlias);
    if (!issuer || !g) return false;
    const to = [...this.members.values()].filter((m) => m.powered && m.id !== issuer.id && m.kind !== "server").map((m) => m.id);
    issuer.revoke(g, to, "removed");
    this.net.deliverUntil(this.t);
    this.note(`${ownerAlias} removed`);
    return true;
  }

  /** A device leaves the show (10.6). */
  leave(alias: string): boolean {
    const m = this.m(alias);
    if (!m.powered || m.left) return false;
    const to = [...this.members.values()].filter((x) => x.powered && x.id !== m.id && x.kind !== "server" && !x.left).map((x) => x.id);
    m.leave(to);
    this.net.deliverUntil(this.t);
    this.note(`${alias} left`);
    return true;
  }

  // ------------------------------------------------------------ checking

  /** After everything healed and settled: one coordinator, everyone agrees, every hide in force is in force everywhere. */
  checkSettled(): void {
    for (const scope of this.hostScopes()) {
      const leader = this.leaderOf(scope);
      if (!leader) {
        this.fail("settle", `no coordinator for ${scope} after healing`);
        continue;
      }
      const lm = this.m(leader);
      const e = lm.scopes.get(scope)!.leads!;
      for (const [a, m] of this.members) {
        if (!m.powered || m.left || m.kind === "server" || !this.joinedAliases.has(a)) continue;
        if (scope !== "show" && this.specs.get(a)!.owner !== "kim") continue;
        if (this.removedAlias(a)) continue;
        const v = m.view(scope);
        if (v.epoch !== e || v.holder !== lm.id) this.fail("settle", `${a} sees ${scope} at ${v.epoch}/${this.alias.get(v.holder ?? "") ?? v.holder}, coordinator is ${leader} at ${e}`);
        if (v.conflict) this.fail("settle", `${a} still flags a conflict on ${scope}`);
      }
    }
    const leader = this.leaderOf("show");
    if (leader) {
      const rec = this.m(leader).record!;
      const hides = new Set((rec.hides ?? []).filter((h) => h.kind !== "privacy").map((h) => hideKey(h.kind, h.feed)));
      for (const h of this.inForce) {
        const { kind, feed } = parseHideKey(h);
        if (kind === "off_air" && feed && !rec.feeds.some((f) => f.feed === feed)) continue;
        if (!hides.has(h)) this.fail("hide-lost", `${h} is in force but the coordinator's record dropped it`);
        for (const [a, m] of this.members) {
          if (!m.powered || m.left || m.kind === "server" || !this.joinedAliases.has(a) || this.removedAlias(a)) continue;
          if (!m.hides.has(h)) this.fail("hide-lost", `${a} lost ${h}`);
        }
      }
      if (hides.has(hideKey("brb")) && rec.output.showing === "program") this.fail("hide-lost", "BRB on but the output shows the program");
    }
  }

  removedAlias(a: string): boolean {
    const o = this.specs.get(a)!.owner;
    return o !== null && this.books.get("kim")!.removedOwners.has(this.owner(o));
  }

  /** Expectations on every live member, for the reference checker to confirm from its own model. */
  addExpectations(): void {
    if (!this.record) return;
    for (const [a, m] of this.members) {
      if (!m.powered || m.left || m.kind === "server" || !this.joinedAliases.has(a) || this.removedAlias(a)) continue;
      const scopes: Scope[] = ["show"];
      const o = this.specs.get(a)!.owner!;
      if (o === "kim" || o === "ari") scopes.push(ownerScope(this.owner(o)));
      for (const scope of scopes) {
        const v = m.view(scope);
        if (v.epoch === null) continue;
        const expect: Record<string, unknown> = {
          epoch: v.epoch, holder: this.alias.get(v.holder!) ?? null, leads: v.leads, standby: v.standby, conflict: v.conflict,
          coordinator_unknown: v.coordinator_unknown,
        };
        if (scope !== "show") expect.scope = scope;
        else if (!m.sticky.size) {
          expect.hides = [...m.hides].map((k) => {
            const { kind, feed } = parseHideKey(k);
            return feed ? `${kind}:${[...this.feeds].find(([, id]) => id === feed)?.[0] ?? feed}` : kind;
          }).sort();
        }
        this.steps.push({ t: this.t, at: a, expect });
      }
    }
  }

  fixture(description: string): SequenceFixture {
    const owners: SequenceFixture["owners"] = {};
    for (const o of OWNERS) {
      if (!this.aliases(o.alias).length) continue;
      owners[o.alias] = { id: this.owner(o.alias), role: o.role, label: o.label };
    }
    const members: SequenceFixture["members"] = {};
    for (const [a, m] of this.members) {
      const spec = this.specs.get(a)!;
      members[a] = { id: m.id, ...(spec.owner ? { owner: spec.owner } : {}), kind: spec.kind, ...(m.serves.length ? { serves: [...m.serves] } : {}) };
    }
    return {
      description,
      session: this.session,
      ...(this.opts.witness ? { lookup: this.lookup, witness: { valid_for_ms: this.opts.validForMs, lock_delay_ms: this.opts.lockDelayMs } } : {}),
      owners,
      members,
      feeds: Object.fromEntries(this.feeds),
      steps: this.steps,
      expect: "ok",
    };
  }
}

import { claimKey as claimKeyFor } from "../../typescript/src/keys.ts";

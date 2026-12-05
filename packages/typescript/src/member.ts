/**
 * The stream-session v0 member: one device in one show.
 *
 * A Member follows the coordinators of the scopes it cares about, coordinates the
 * scopes it holds, applies orders (hiding always wins), handles invites, grants and
 * projections, and refuses to send anything that breaks a rule of the spec.
 *
 * Every outgoing message passes `guardSend` (the rules tools/stream_session.py
 * checks, evaluated on this device's own knowledge) before `commitSend` updates
 * local state, so the same code path both drives the device and re-enacts traces.
 * Every incoming message goes through `deliver`, which mirrors the reference
 * member model of the sequence checker (epochs, standby, conflicts, hides,
 * applied/refused orders) and adds the engine's own reactions.
 */
import { GrantSet, OwnerBook, within, type GrantRecord } from "./book.ts";
import { claimProof, joinProof, newKey, newShortId, open as openSealed, seal, verifyJoinProof, lookupFor } from "./keys.ts";
import { buildProjection, type CarrierStatus } from "./projection.ts";
import type { Rand } from "./rng.ts";
import {
  base, HIDE_ACTIONS, HIDE_KIND, RELEASES, ownerScope, scopeOwner, levelRank, locationRank,
  type Cap, type ClaimMsg, type ClaimResultMsg, type DeviceKind, type FeedEntry, type FeedId, type GrantMsg, type HelloMsg, type HideEntry,
  type HideKind, type IngestEntry, type InviteMsg, type JoinMsg, type Lease, type MemberEntry, type MemberId, type Message,
  type MovedMsg, type OrderAction, type OrderMsg, type Output, type OwnerEntry, type OwnerId, type OwnerStateMsg,
  type ProjectionMsg, type ReadyMsg, type RecordMsg, type RevokeMsg, type Scope, type SealedMsg, type SessionId, type ShowCap,
  type TransferMsg, type Claimed, type HandedMsg, type LeaveMsg, type Offer, type GrantLevel, type LocationMode, type Role,
  type HideId,
} from "./types.ts";
import { validate } from "./validate.ts";
import { Witness } from "./witness.ts";

export const DEFAULT_VALID_FOR_MS = 15000;
export const DEFAULT_LOCK_DELAY_MS = 10000;
/** Records and owner state go out on change and at least this often (spec: at least every 5 s). */
export const PUBLISH_INTERVAL_MS = 4000;
export const PROJECTION_INTERVAL_MS = 4000;
export const TRANSFER_TIMEOUT_MS = 10000;
export const MOVED_WINDOW_MS = 30000;
export const READY_RETRY_MS = 1500;
export const HIDE_REASSERT_MS = 2000;
export const HIDE_REASSERT_MAX_MS = 16000;
/** After stepping down, hides we coordinated go to the next coordinator this soon. */
export const STEP_DOWN_REASSERT_MS = 500;
export const CLAIM_RETRY_MS = 2000;
/** Refusals without a retry hint after which a tapped takeover stops waiting for the witness. */
export const WITNESS_GIVE_UP = 3;
/** Witness amendment: how often a holder asks its witness again to move the lease for a handover. */
export const TRANSFER_CLAIM_RETRY_MS = 1000;
/** Witness amendment: how long a device offered a handover waits for `handed` while the witness is asked. */
export const TRANSFER_IN_WAIT_MS = 60000;
/** Witness amendment: how many released hide actions a record lists (the most recent). */
export const RELEASED_MAX = 64;
/** Witness amendment: how many released hide actions a member remembers. */
export const RELEASED_MEMORY = 512;

/**
 * `v0`: draft 1 as published. `v0.1`: with the witness amendment (A1 every epoch after `start`
 * goes through the witness of a witnessed scope, A3 typed claim results, A4 hide identities).
 */
export type Protocol = "v0" | "v0.1";

/** Grants are re-sent this often while the holder is in the show (spec: at least every 5 min). */
export const GRANT_RENEW_MS = 240000;
/** A grant counts as expired this much early on our side, so nothing races its expiry. */
export const GRANT_MARGIN_MS = 2000;

export type MsgClass = "state" | "control" | "membership" | "witness";

export interface SendMeta {
  cls: MsgClass;
  /** Transport-level claim proof for witness renewals (sealed envelopes to a server). */
  proof?: string;
  /** For sealed relay envelopes: the member ids the relay should forward to. */
  relayTo?: MemberId[];
}

export interface Transport {
  send(from: Member, msg: Message, to: MemberId[], meta: SendMeta): void;
}

/** What a mixer sees at its ingests, and what a carrier knows about its own feed. Simulations provide it. */
export interface MediaView {
  /** Feeds arriving at the host's ingests, as the mixer sees them. */
  ingest(): { feed: FeedId; owner: OwnerId; carrier: MemberId | null; arriving: "up" | "down" | "unknown"; ingest?: string }[];
  /** This device's own feed is healthy enough to take over (make-before-break). */
  readyToCarry(member: MemberId): boolean;
  /** Private status of a feed as its carrier sees it (cut down before it leaves the owner). */
  carrierStatus(member: MemberId, feed: FeedId): CarrierStatus | null;
}

export interface Clock {
  now(): number;
  /** RFC 3339 time on this device's wall clock, for display fields only. */
  wall(): string;
}

export class RuleViolation extends Error {
  readonly rule: string;
  constructor(rule: string) {
    super(rule);
    this.rule = rule;
  }
}

export type HideKey = string;
export function hideKey(kind: HideKind | string, feed?: FeedId | null): HideKey {
  return `${kind}|${kind === "brb" ? "" : (feed ?? "")}`;
}
export function parseHideKey(k: HideKey): { kind: HideKind; feed: FeedId | null } {
  const [kind, feed] = k.split("|");
  return { kind: kind as HideKind, feed: feed ? feed : null };
}

/** A hide this member must keep in what it coordinates (9.2), with the actions it stands for. */
export interface KeptHide {
  /** Hide action id -> the epoch in which this member took it on. */
  ids: Map<HideId, number>;
  /** Kept from a sender without hide ids (v0): kept until a show-more reaches this member. */
  legacy: boolean;
}

/** What happens to a member, for observers (timelines, metrics). Never changes behaviour. */
export type MemberEvent =
  | { kind: "lead"; scope: Scope; epoch: number; claimed: Claimed }
  | { kind: "step_down"; scope: Scope; epoch: number; seen: number }
  | { kind: "claim_result"; scope: Scope; epoch: number; holder: MemberId; result: "granted" | "refused"; reason: string; transfer: boolean }
  | { kind: "adopted"; scope: Scope; epoch: number; holder: MemberId; from: number }
  | { kind: "released_refused"; scope: Scope; hide: HideKey };

export interface ScopeState {
  epoch: number;
  holder: MemberId | null;
  lease: Lease | null;
  rxT: number | null;
  leads: number | null;
  standby: boolean;
  conflict: boolean;
  handed: number | null;
  /** Version of the last record/owner state this member sent in the scope. */
  version: number;
  minVersion: number;
  mustInclude: Set<HideKey>;
  movedTo: MemberId | null;
  // engine-only state below
  lastSeq: number;
  suspended: boolean;
  claimed: Claimed | null;
  transferOut: {
    epoch: number; to: MemberId; t: number; timeoutMs: number; ready: boolean; handedSent: boolean;
    /** Witness amendment: the witness has been asked to move the lease (and whether it did). */
    witness?: { granted: boolean; lastT: number | null; asked: number };
  } | null;
  transferIn: { epoch: number; from: MemberId; t: number; readyT: number | null; handed: boolean } | null;
  handedAt: number | null;
  handedTo: MemberId | null;
  handedTransmitted: boolean;
  claim: { epoch: number; viaWitness: boolean; firstT: number; lastT: number; granted: boolean; refusedHard: number; notBefore?: number; lastReason?: string } | null;
  lastPublishT: number | null;
  dirty: boolean;
  seq: number;
  otherHolders: Set<MemberId>;
  lastSent: RecordMsg | OwnerStateMsg | null;
  /** Witness amendment: the hide actions behind each entry of `mustInclude`. */
  kept: Map<HideKey, KeptHide>;
}

function newScopeState(): ScopeState {
  return {
    epoch: 0, holder: null, lease: null, rxT: null, leads: null, standby: false, conflict: false, handed: null,
    version: 0, minVersion: 0, mustInclude: new Set(), movedTo: null,
    lastSeq: -1, suspended: false, claimed: null, transferOut: null, transferIn: null, handedAt: null, handedTo: null,
    handedTransmitted: false, claim: null, lastPublishT: null, dirty: false, seq: 0, otherHolders: new Set(), lastSent: null,
    kept: new Map(),
  };
}

interface ShowModel {
  output: Output;
  feeds: Map<FeedId, FeedEntry & { want: boolean }>;
  ingests: IngestEntry[];
  hides: Map<HideKey, HideEntry>;
  reach?: RecordMsg["reach"];
  dropped: Set<MemberId>;
  /** Witness amendment: released hide actions, most recent last. */
  released: HideId[];
}

interface OwnerModel {
  feeds: Map<FeedId, { feed: FeedId; carrier: MemberId | null; state: "open" | "closed"; privacy: "on" | "off" }>;
}

interface PendingHide {
  action: OrderAction;
  scope: Scope;
  feed: FeedId | null;
  firstT: number;
  lastT: number | null;
  /** A hide this member doesn't have the right to re-send: it only keeps it in view. */
  passive: boolean;
  /** Current re-send interval (backs off while nobody includes it; resets on a new epoch). */
  interval: number;
  /** The epoch of the scope when we last sent it. */
  epochSent: number;
  /** Witness amendment: the hide actions this pending hide stands for. */
  ids: Set<HideId>;
}

export interface TakeoverOffer {
  scope: Scope;
  silentMs: number;
  holder: MemberId | null;
  prompt: string;
}

export interface WitnessConfig {
  server: MemberId;
  lookup: string;
}

export interface MemberOptions {
  session: SessionId;
  member: MemberId;
  owner: OwnerId | null;
  kind: DeviceKind;
  host: OwnerId;
  book: OwnerBook | null;
  clock: Clock;
  rand: Rand;
  transport?: Transport;
  media?: MediaView;
  label?: string;
  validForMs?: number;
  lockDelayMs?: number;
  serves?: ("witness" | "relay")[];
  /** Re-enacting a recorded trace: never act on its own, accept the trace's (unverifiable) proofs. */
  replay?: boolean;
  witness?: WitnessConfig;
  /** Wall-clock label used for `since`/`issued` fields. */
  displayName?: string;
  observer?: LeaseObserver;
  /** Owners of members this device has learned about (from records, invites, pairing). */
  directory?: Map<MemberId, OwnerId | null>;
  /** Protocol level; `v0.1` (the witness amendment) unless told otherwise. */
  protocol?: Protocol;
}

/**
 * What no single device can know: whether someone else already holds an epoch.
 * A trace observer (the replay harness, the chaos runner) can plug one in; the
 * same rules then apply as in the reference checker. Real devices run without it
 * and rely on the witness, the lock-delay and conflict detection instead.
 */
export interface LeaseObserver {
  /** The rule a new holder of (scope, epoch) would break, or null. */
  check(scope: Scope, epoch: number, member: MemberId, claimed: Claimed): string | null;
  hold(scope: Scope, epoch: number, member: MemberId, claimed: Claimed): void;
}

export interface Note {
  t: number;
  text: string;
}

const LABEL_RE = /^.{1,64}$/u;

export class Member {
  readonly session: SessionId;
  readonly id: MemberId;
  readonly owner: OwnerId | null;
  readonly kind: DeviceKind;
  readonly host: OwnerId;
  readonly book: OwnerBook | null;
  readonly clock: Clock;
  readonly rand: Rand;
  readonly serves: ("witness" | "relay")[];
  readonly replay: boolean;
  readonly validForMs: number;
  readonly lockDelayMs: number;
  label: string | undefined;
  transport: Transport | undefined;
  media: MediaView | undefined;
  witness: WitnessConfig | undefined;
  observer: LeaseObserver | undefined;
  readonly directory: Map<MemberId, OwnerId | null>;
  readonly protocol: Protocol;
  /** Observer hook (timelines, metrics). */
  onEvent: ((e: MemberEvent) => void) | undefined;

  readonly scopes = new Map<Scope, ScopeState>();
  /** Latest show record adopted (or sent) by this member. */
  record: RecordMsg | null = null;
  readonly ownerStates = new Map<Scope, OwnerStateMsg>();
  readonly projections = new Map<OwnerId, { msg: ProjectionMsg; rxT: number }>();

  // checker-mirroring view
  hides = new Set<HideKey>();
  sticky = new Set<HideKey>();
  /** Witness amendment: the hide actions behind each sticky hide. */
  readonly stickyIds = new Map<HideKey, { ids: Set<HideId>; legacy: boolean }>();
  /** Witness amendment: hide actions this member knows a current coordinator released. */
  readonly releasedIds = new Set<HideId>();
  readonly applied: { action: OrderAction; feed: FeedId | null }[] = [];
  readonly refused: string[] = [];
  readonly taps: { scope: Scope; t: number }[] = [];
  toldUnknown = false;
  left = false;
  /** Grants a member without an owner book knows (servers). */
  private readonly ownGrants = new GrantSet();

  // engine state
  private show: ShowModel | null = null;
  private readonly ownerModels = new Map<Scope, OwnerModel>();
  readonly pendingHides = new Map<string, PendingHide>();
  private projectionSeq = 0;
  private lastProjectionT = new Map<OwnerId, number>();
  private lastProjectionBody = new Map<OwnerId, string>();
  private lastGrantRenewT = new Map<string, number>();
  readonly inviteLinks = new Map<string, { invite: InviteMsg; token: string }>();
  readonly notes: Note[] = [];
  readonly violations: string[] = [];
  private maxKeyGenSeen = 0;
  powered = true;

  // witness (server members)
  /** Server members: the witness core (lease per scope, compare-and-set grants). */
  readonly witnessCore = new Witness();
  /** Server members: who claimed which (scope, epoch), as the checker counts claims. */
  readonly witnessClaims = new Map<string, Set<MemberId>>();
  /** Server members (witness amendment): transfer claims, scope|epoch|new holder -> the holder handing over. */
  readonly witnessTransfers = new Map<string, MemberId>();

  constructor(o: MemberOptions) {
    this.session = o.session;
    this.id = o.member;
    this.owner = o.owner;
    this.kind = o.kind;
    this.host = o.host;
    this.book = o.book;
    this.clock = o.clock;
    this.rand = o.rand;
    this.transport = o.transport;
    this.media = o.media;
    this.label = o.label;
    this.serves = o.serves ?? [];
    this.replay = o.replay ?? false;
    this.validForMs = o.validForMs ?? DEFAULT_VALID_FOR_MS;
    this.lockDelayMs = o.lockDelayMs ?? DEFAULT_LOCK_DELAY_MS;
    this.witness = o.witness;
    this.observer = o.observer;
    this.directory = o.directory ?? new Map();
    this.protocol = o.protocol ?? "v0.1";
    this.witnessCore.protocol = this.protocol;
    this.witnessCore.defaults = { validForMs: this.validForMs, lockDelayMs: this.lockDelayMs };
    this.witnessCore.trustProofs = this.replay;
  }

  // ---------------------------------------------------------------- helpers

  /** With the witness amendment (v0.1). */
  get amended(): boolean {
    return this.protocol !== "v0";
  }

  /** Witness amendment: a scope a coordination server witnesses (every scope of a show that has one). */
  witnessed(scope: Scope): boolean {
    void scope;
    return this.amended && !!this.witness;
  }

  now(): number {
    return this.clock.now();
  }

  scope(scope: Scope): ScopeState {
    let s = this.scopes.get(scope);
    if (!s) {
      s = newScopeState();
      this.scopes.set(scope, s);
    }
    return s;
  }

  get grants(): GrantSet {
    return this.book?.grants ?? this.ownGrants;
  }

  private note(text: string): void {
    this.notes.push({ t: this.now(), text });
    if (this.notes.length > 400) this.notes.splice(0, this.notes.length - 400);
  }

  isHostDevice(): boolean {
    return this.owner === this.host;
  }

  /** Show rights this device holds, from the latest record (or, for the host's own devices, from pairing). */
  showCaps(member: MemberId = this.id): Set<ShowCap> {
    const rec = this.record;
    if (rec) {
      const x = rec.members.find((m) => m.member === member);
      if (x) return x.state === "joined" ? new Set(x.caps) : new Set();
    }
    const paired = this.book?.devices.get(member);
    if (paired?.caps && this.isHostDevice()) return new Set(paired.caps);
    return new Set();
  }

  /** Can this device hold the lease of the scope? (7.2: only devices that carry media or mix.) */
  canLead(scope: Scope): boolean {
    if (this.kind === "companion" || this.kind === "server") return false;
    if (scope === "show") {
      if (!this.isHostDevice()) return false;
      const paired = this.book?.devices.get(this.id);
      return !!paired?.caps?.includes("show.mix");
    }
    return scopeOwner(scope) === this.owner;
  }

  ownerOf(member: MemberId): OwnerId | null | undefined {
    if (this.book?.devices.has(member)) return this.owner;
    const j = this.book?.joined.get(member);
    if (j) return j.owner;
    const x = this.record?.members.find((m) => m.member === member);
    if (x) return x.owner;
    return this.directory.has(member) ? this.directory.get(member) : undefined;
  }

  private ownDevices(): MemberId[] {
    return this.book ? [...this.book.devices.keys()] : [];
  }

  private feedOwner(feed: FeedId): OwnerId | null {
    const f = this.record?.feeds.find((x) => x.feed === feed);
    if (f) return f.owner;
    const b = this.book?.feeds.get(feed);
    return b ? b.owner : null;
  }

  /** Wall-clock time for display fields. */
  private wall(): string {
    return this.clock.wall();
  }

  hostBook(): OwnerBook | null {
    return this.isHostDevice() ? this.book : null;
  }

  // ------------------------------------------------------------ views (mirror)

  coordinatorUnknown(scope: Scope, t = this.now()): boolean {
    const s = this.scopes.get(scope);
    if (!s || !s.lease || s.rxT === null) return true;
    return s.leads === null && t - s.rxT > s.lease.valid_for_ms;
  }

  leads(scope: Scope): boolean {
    const s = this.scopes.get(scope);
    return !!s && s.leads !== null && !s.suspended && !s.handedAt;
  }

  /** The member's picture of a scope, in the vocabulary of the sequence checker's `expect`. */
  view(scope: Scope = "show", t = this.now()): {
    epoch: number | null; holder: MemberId | null; leads: boolean; standby: boolean; conflict: boolean;
    coordinator_unknown: boolean; hides: HideKey[]; moved_to: MemberId | null; told_unknown: boolean;
  } {
    const s = this.scopes.get(scope);
    return {
      epoch: s && s.epoch > 0 ? s.epoch : null,
      holder: s?.holder ?? null,
      leads: !!s && s.leads !== null,
      standby: s?.standby ?? false,
      conflict: s?.conflict ?? false,
      coordinator_unknown: this.coordinatorUnknown(scope, t),
      hides: [...this.hides].sort(),
      moved_to: s?.movedTo ?? null,
      told_unknown: this.toldUnknown,
    };
  }

  // ------------------------------------------------------------- sending

  /**
   * Check that sending `msg` to `to` follows the rules, given what this device knows.
   * Returns the broken rule, or null. Rules and wording follow tools/stream_session.py.
   */
  guardSend(msg: Message, to: MemberId[]): string | null {
    try {
      this.checkSend(msg, to);
      return null;
    } catch (e) {
      if (e instanceof RuleViolation) return e.rule;
      throw e;
    }
  }

  private checkSend(m: Message, to: MemberId[]): void {
    const t = this.now();
    const errors = validate(m);
    if (errors.length) throw new RuleViolation("invalid message: " + errors.slice(0, 3).join("; "));
    if ("session" in m && m.session !== this.session) throw new RuleViolation("message for another session");
    if (this.left && m.type !== "join") throw new RuleViolation("a member that left keeps sending");
    switch (m.type) {
      case "record":
      case "owner_state":
        this.checkLease(t, m, to);
        break;
      case "transfer": {
        const s = this.scope(m.scope);
        if (s.leads === null || m.from !== this.id) throw new RuleViolation("transfer from a device that doesn't hold the lease");
        if (m.epoch !== s.leads + 1) throw new RuleViolation("transfer must name the next epoch");
        break;
      }
      case "ready": {
        const s = this.scope(m.scope);
        if (!s.transferIn || s.transferIn.epoch !== m.epoch || m.member !== this.id) throw new RuleViolation("ready without a matching transfer");
        break;
      }
      case "handed": {
        const s = this.scope(m.scope);
        const p = s.transferOut;
        if (!p || p.epoch !== m.epoch || m.from !== this.id || p.to !== m.to) throw new RuleViolation("handed without a matching transfer");
        if (!p.ready) throw new RuleViolation("handed before the new device was ready");
        // a handed that never got onto the wire may be sent again; one that did, never
        if (s.leads === null && !(p.handedSent && s.handed === m.epoch - 1 && !s.handedTransmitted)) {
          throw new RuleViolation("handed without a matching transfer");
        }
        // witness amendment (A1): in a witnessed scope the witness moves the lease first
        if (this.witnessed(m.scope) && !p.witness?.granted) throw new RuleViolation("handed before the witness granted the transfer");
        break;
      }
      case "moved":
        if (this.scope(m.scope).handed !== m.epoch - 1) throw new RuleViolation("moved without having handed over");
        break;
      case "claim": {
        if (this.amended && m.via === "transfer") {
          // witness amendment (A1): the holder asks the witness to move the lease, after ready
          const s = this.scope(m.scope);
          const p = s.transferOut;
          if (m.from !== this.id || s.leads === null || m.epoch !== s.leads + 1 || !p || p.epoch !== m.epoch || p.to !== m.member || !p.ready) {
            throw new RuleViolation("transfer claim without a ready handover");
          }
        } else {
          const tapped = this.taps.some((x) => x.scope === m.scope);
          if (!tapped && !this.autoFailover(m.scope)) throw new RuleViolation("automatic claim while automatic failover is off");
        }
        if (this.witness && m.lookup !== this.witness.lookup) throw new RuleViolation("claim with the wrong lookup key");
        break;
      }
      case "claim_result":
        this.checkClaimResult(t, m);
        break;
      case "sealed":
        for (const r of to) if (this.isRemovedOrLeft(r)) throw new RuleViolation("sealed message sent to a removed member");
        if (this.hostBook()?.rotationNeededAbove != null && m.key_gen <= this.hostBook()!.rotationNeededAbove!) {
          throw new RuleViolation("sealed with the old session key after a member was removed or left");
        }
        break;
      case "order":
        if (m.by !== this.id) throw new RuleViolation("order names someone else as its sender");
        break;
      case "invite":
        if (this.owner !== m.issuer) throw new RuleViolation("invite issued by someone else's device");
        break;
      case "join":
        if (m.member !== this.id || m.owner !== this.owner) throw new RuleViolation("join names another device or owner");
        break;
      case "grant":
        this.checkGrant(t, m);
        break;
      case "revoke": {
        const g = this.grants.get(m.grant);
        if (!g) throw new RuleViolation("revoke of an unknown grant");
        if (this.owner !== g.msg.issuer && !(m.reason === "left" && this.owner === g.msg.holder)) {
          throw new RuleViolation("revoked by someone who neither issued nor holds it");
        }
        break;
      }
      case "leave":
        if (m.member !== this.id) throw new RuleViolation("leave for another device");
        break;
      case "projection":
        this.checkProjection(t, m, to);
        break;
      default:
        break;
    }
  }

  private isRemovedOrLeft(member: MemberId): boolean {
    const hb = this.hostBook();
    if (!hb) return false;
    const owner = this.ownerOf(member);
    return hb.left.has(member) || (owner != null && hb.removedOwners.has(owner));
  }

  private autoFailover(scope: Scope): boolean {
    const owner = scope === "show" ? this.host : scopeOwner(scope)!;
    for (const st of this.ownerStates.values()) if (st.owner === owner) return st.auto_failover;
    if (this.book && this.book.owner === owner) return this.book.autoFailover && this.ownerStateSeen(owner);
    return false;
  }

  private ownerStateSeen(owner: OwnerId): boolean {
    const s = this.scopes.get(ownerScope(owner));
    return !!s && (s.lastSent !== null || s.lease !== null);
  }

  private checkLease(t: number, m: RecordMsg | OwnerStateMsg, to: MemberId[]): void {
    const lease = m.lease;
    const scope = lease.scope;
    const epoch = lease.epoch;
    const s = this.scope(scope);
    if (lease.holder !== this.id) throw new RuleViolation("lease holder is not the sender");
    if (m.type === "owner_state" && scope !== ownerScope(this.owner ?? "")) throw new RuleViolation("owner_state for another owner's scope");
    if (s.epoch > epoch) throw new RuleViolation(`kept coordinating ${scope} after seeing a higher epoch`);
    if (s.handed === epoch) throw new RuleViolation(`kept coordinating ${scope} after handing it over`);
    if (s.leads !== epoch) {
      this.justify(t, lease);
      const clash = this.observer?.check(scope, epoch, this.id, lease.claimed);
      if (clash) throw new RuleViolation(clash);
    }
    if (m.version < s.version && s.epoch === epoch) throw new RuleViolation("version went backwards within an epoch");
    if (m.version < (s.leads === epoch ? s.minVersion : 0)) throw new RuleViolation("applied a decision without raising the version");
    if (m.type === "record") this.checkRecordRules(t, m);
    else this.checkOwnerRules(m);
    for (const r of to) {
      if (this.isLeftMember(r)) throw new RuleViolation(`${m.type} sent to a member that left`);
      if (m.type === "record") {
        const ow = this.ownerOf(r);
        if (ow != null && this.hostBook()?.removedOwners.has(ow)) throw new RuleViolation("record sent to a removed member");
      }
      if (m.type === "owner_state" && !this.book?.devices.has(r)) throw new RuleViolation("owner_state sent outside its owner");
    }
  }

  private lastLeaseOf(scope: Scope): Lease | null {
    return this.scopes.get(scope)?.lease ?? null;
  }

  private isLeftMember(member: MemberId): boolean {
    return !!this.hostBook()?.left.has(member) || this.knownLeft.has(member);
  }

  private readonly knownLeft = new Set<MemberId>();

  private justify(t: number, lease: Lease): void {
    const { scope, epoch, claimed } = lease;
    const s = this.scope(scope);
    const known = s.epoch;
    if (claimed === "start") {
      if (epoch !== 1 || s.epoch > 0 || s.lease !== null || this.observer?.check(scope, 0, this.id, "start")) {
        throw new RuleViolation("start claimed for a scope that already started");
      }
      return;
    }
    if (epoch !== known + 1) throw new RuleViolation(`claimed epoch ${epoch} but last saw ${known}: skipped an epoch`);
    if (claimed === "transfer") {
      const p = s.transferIn;
      if (!p || p.epoch !== epoch || !p.handed) throw new RuleViolation("transfer epoch without a completed handover");
    } else if (claimed === "manual") {
      // witness amendment (A1): with a witness, a tap only lets a device claim through it
      if (this.witnessed(scope)) throw new RuleViolation("manual claim in a scope with a witness");
      const taps = this.taps.filter((x) => x.scope === scope).map((x) => x.t);
      if (!taps.length) throw new RuleViolation("manual claim without the streamer's tap");
      if (!s.lease || s.rxT === null) throw new RuleViolation("manual claim with no lease to take over");
      const wait = s.lease.valid_for_ms + s.lease.lock_delay_ms;
      if (Math.max(...taps) - s.rxT < wait) throw new RuleViolation("tap accepted before the lease and lock-delay ran out");
    } else if (claimed === "witness") {
      if (!s.claim || s.claim.epoch !== epoch || !s.claim.granted) throw new RuleViolation("witness epoch without a granted claim");
    }
  }

  private checkRecordRules(t: number, m: RecordMsg): void {
    const s = this.scope("show");
    const hides = new Set((m.hides ?? []).map((h) => hideKey(h.kind, h.feed)));
    const missing = [...s.mustInclude].filter((h) => !hides.has(h) && !h.startsWith("privacy|")).sort();
    if (missing.length) {
      const { kind, feed } = parseHideKey(missing[0]!);
      throw new RuleViolation(`dropped a hide (${feed ? `${kind}:${feed}` : kind}) without a show-more order`);
    }
    if (this.amended) {
      // witness amendment (A4): a hide action a current coordinator released never comes back
      const released = new Set([...this.releasedIds, ...(m.released ?? [])]);
      for (const h of m.hides ?? []) {
        if (h.hide_ids?.length && h.hide_ids.every((x) => released.has(x))) {
          throw new RuleViolation(`revived a released hide (${h.feed ? `${h.kind}:${h.feed}` : h.kind})`);
        }
      }
    }
    const hb = this.hostBook();
    if (hb) {
      if (hb.rotationNeededAbove !== null && m.key_gen <= hb.rotationNeededAbove) {
        throw new RuleViolation("kept the old session key after a member was removed or left");
      }
    }
    if (m.key_gen < this.maxKeyGenSeen) throw new RuleViolation("session key generation went backwards");
    const removed = hb?.removedOwners ?? new Set<OwnerId>();
    for (const o of m.owners) if (removed.has(o.owner) && o.state === "joined") throw new RuleViolation("a removed owner is still listed as joined");
    for (const x of m.members) {
      if (x.state === "joined" && this.isLeftMember(x.member)) throw new RuleViolation("a member that left is still listed as joined");
      if (x.state === "joined" && x.owner !== null && x.owner !== this.host && !hb?.joined.has(x.member)) {
        throw new RuleViolation("another owner's device is listed without having joined");
      }
      if (x.state === "joined" && x.owner !== null && x.owner !== this.host && x.caps.length) {
        const live = this.grants.liveCaps(this.host, x.owner, t);
        if (!x.caps.every((c) => live.has(c))) throw new RuleViolation("a member has show rights no live grant gives");
      }
    }
    for (const f of m.feeds) {
      if (removed.has(f.owner) && f.state === "open") throw new RuleViolation("a removed owner's feed is still open");
      if (f.carrier && this.isLeftMember(f.carrier)) throw new RuleViolation("a feed is still carried by a member that left");
      if (f.on_air && f.owner !== this.host && !this.grants.has(f.owner, this.host, "feed.on_air", t)) {
        throw new RuleViolation("another owner's feed is on air without that owner's consent");
      }
    }
  }

  private checkOwnerRules(m: OwnerStateMsg): void {
    const s = this.scope(m.lease.scope);
    const priv = new Set(m.feeds.filter((f) => f.privacy === "on").map((f) => f.feed));
    {
      for (const k of s.mustInclude) {
        const { kind, feed } = parseHideKey(k);
        if (kind === "privacy" && feed && !priv.has(feed)) throw new RuleViolation(`dropped a hide (privacy:${feed}) without a show-more order`);
      }
    }
    for (const d of m.devices) {
      const before = this.book?.devices.get(d.member)?.source;
      if (before && before !== d.source) throw new RuleViolation("a device's identity changed between shows or joins");
    }
  }

  private checkClaimResult(t: number, m: ClaimResultMsg): void {
    if (!this.serves.includes("witness")) throw new RuleViolation("claim_result from a member that isn't a witness");
    if (m.result !== "granted") return;
    if (!this.witnessClaims.get(`${m.scope}|${m.epoch}`)?.has(m.holder)) throw new RuleViolation("witness granted a claim nobody made");
    const prior = this.witnessCore.granted.get(`${m.lookup}|${m.scope}|${m.epoch}`);
    if (prior !== undefined) {
      // witness amendment (A3): the same grant said again, after its answer got lost
      if (this.amended && prior === m.holder) return;
      throw new RuleViolation(`two holders for ${m.scope} epoch ${m.epoch}`);
    }
    const w = this.witnessCore.lease(m.lookup, m.scope);
    if (w) {
      if (m.epoch !== w.epoch + 1) throw new RuleViolation("witness granted a non-consecutive epoch");
      const from = this.amended ? this.witnessTransfers.get(`${m.scope}|${m.epoch}|${m.holder}`) : undefined;
      if (from !== undefined) {
        if (w.holder !== from) throw new RuleViolation("witness granted a transfer from a member that doesn't hold the lease");
        return;
      }
      const { validForMs, lockDelayMs } = this.witnessCore.timings(m.lookup, m.scope);
      if (t - w.renewedT < validForMs + lockDelayMs) throw new RuleViolation("witness granted the lease before it and the lock-delay ran out");
    }
  }

  private checkGrant(t: number, m: GrantMsg): void {
    if (this.owner !== m.issuer) throw new RuleViolation("grant issued by someone else's device");
    if (m.invite !== null) {
      const inv = this.book?.invites.get(m.invite);
      if (!inv || inv.msg.issuer !== m.issuer) throw new RuleViolation("grant for an invite its issuer never made");
      if (!inv.owners.includes(m.holder)) throw new RuleViolation("grant for an invite nobody redeemed");
      if (!within(m, { ...inv.msg.offers, ttl_ms: m.ttl_ms })) throw new RuleViolation("grant gives more than its invite offered");
    }
    if (m.parent !== null) {
      const parent = this.grants.get(m.parent);
      if (!parent || !this.grants.live(parent, t)) throw new RuleViolation("grant under a parent that is not live");
      if (parent.msg.holder !== m.issuer || !parent.msg.caps.includes("grant.attenuate")) throw new RuleViolation("grant passed on without grant.attenuate");
      if (!within(m, parent.msg)) throw new RuleViolation("grant widens its parent");
    }
    const old = this.grants.get(m.grant);
    if (old) {
      if (old.revokedT !== null) throw new RuleViolation("a revoked grant can't be renewed");
      if (m.renewal <= old.msg.renewal) throw new RuleViolation("grant renewal counter didn't go up");
      if (!within(m, old.msg)) throw new RuleViolation("renewal widens the grant");
    }
  }

  private checkProjection(t: number, m: ProjectionMsg, to: MemberId[]): void {
    if (this.owner !== m.from) throw new RuleViolation("projection sent by another owner's device");
    const g = this.grants.get(m.grant);
    if (!g || g.msg.issuer !== m.from || g.msg.holder !== m.to) throw new RuleViolation("projection without a matching grant");
    if (g.revokedT !== null) throw new RuleViolation("projection under a revoked grant");
    if (t - g.renewedT > g.msg.ttl_ms) throw new RuleViolation("projection under an expired grant");
    if (levelRank(m.level) > levelRank(g.msg.level)) throw new RuleViolation("projection above its grant's level");
    if (locationRank(m.shares_location) > locationRank(g.msg.location)) throw new RuleViolation("projection shares location its grant doesn't allow");
    for (const r of to) if (this.ownerOf(r) !== m.to) throw new RuleViolation("projection delivered outside its grant");
  }

  /** Update local state for a message this member sends (the checker's sender-side bookkeeping). */
  commitSend(m: Message, to: MemberId[]): void {
    const t = this.now();
    switch (m.type) {
      case "record":
      case "owner_state": {
        const lease = m.lease;
        const s = this.scope(lease.scope);
        if (s.leads !== lease.epoch) {
          this.observer?.hold(lease.scope, lease.epoch, this.id, lease.claimed);
          s.leads = lease.epoch;
          s.standby = false;
          s.minVersion = 0;
          s.claimed = lease.claimed;
          s.handedAt = null;
          s.suspended = false;
          s.conflict = s.epoch === lease.epoch ? s.conflict : false;
        }
        s.epoch = lease.epoch;
        s.holder = this.id;
        s.lease = lease;
        s.version = m.version;
        s.rxT = t;
        s.lastSeq = Math.max(s.lastSeq, m.seq);
        s.lastSent = m;
        s.lastPublishT = t;
        if (m.type === "record") {
          this.hides = new Set([...(m.hides ?? []).map((h) => hideKey(h.kind, h.feed))]);
          const hb = this.hostBook();
          if (hb && hb.rotationNeededAbove !== null && m.key_gen > hb.rotationNeededAbove) hb.rotationNeededAbove = null;
          this.maxKeyGenSeen = Math.max(this.maxKeyGenSeen, m.key_gen);
          if (hb) hb.keyGen = Math.max(hb.keyGen, m.key_gen);
          this.record = m;
          for (const x of m.members) if (!this.directory.has(x.member)) this.directory.set(x.member, x.owner);
          if (this.amended) this.learnReleased(m.released ?? []);
        } else {
          for (const d of m.devices) this.learnSource(d.member, d.source, d.kind);
          this.ownerStates.set(lease.scope, m);
        }
        break;
      }
      case "transfer": {
        const s = this.scope(m.scope);
        s.transferOut = { epoch: m.epoch, to: m.to, t, timeoutMs: m.timeout_ms ?? TRANSFER_TIMEOUT_MS, ready: false, handedSent: false };
        break;
      }
      case "ready": {
        const s = this.scope(m.scope);
        if (s.transferIn) s.transferIn.readyT = t;
        break;
      }
      case "handed": {
        const s = this.scope(m.scope);
        if (s.transferOut) s.transferOut.handedSent = true;
        if (s.leads !== null) {
          s.handed = s.leads;
          s.leads = null;
          s.standby = true;
          s.handedAt = t;
          s.handedTo = m.to;
          s.handedTransmitted = this.replay;
          this.onStepDown(m.scope);
        }
        break;
      }
      case "claim": {
        const s = this.scope(m.scope);
        if (this.amended && m.via === "transfer") {
          const p = s.transferOut;
          if (p) {
            p.witness ??= { granted: false, lastT: null, asked: 0 };
            p.witness.lastT = t;
            p.witness.asked += 1;
          }
          break;
        }
        const viaWitness = true;
        if (!s.claim || s.claim.epoch !== m.epoch) s.claim = { epoch: m.epoch, viaWitness, firstT: t, lastT: t, granted: false, refusedHard: 0 };
        else s.claim.lastT = t;
        break;
      }
      case "claim_result":
        if (m.result === "granted") this.witnessCore.commitGrant(m.lookup, m.scope, m.epoch, m.holder, t);
        break;
      case "invite":
        if (this.book && !this.book.invites.has(m.invite)) {
          const link = this.inviteLinks.get(m.invite);
          this.book.invites.set(m.invite, { msg: m, token: link?.token ?? "", t, used: 0, owners: [] });
        }
        break;
      case "grant":
        this.grants.put(m, t);
        if (this.book) this.book.transmittedRenewal.set(m.grant, Math.max(m.renewal, this.book.transmittedRenewal.get(m.grant) ?? -1));
        this.lastGrantRenewT.set(m.grant, t);
        break;
      case "revoke":
        this.applyRevoke(t, m);
        break;
      case "leave":
        this.left = true;
        break;
      case "join":
        this.left = false;
        break;
      case "hello":
        this.toldUnknown = false;
        break;
      default:
        break;
    }
  }

  private learnSource(member: MemberId, source: string, kind: DeviceKind): void {
    if (!this.book) return;
    const d = this.book.devices.get(member);
    if (d) {
      if (!d.source) d.source = source;
    } else this.book.devices.set(member, { member, kind, source });
  }

  /**
   * Send a message: guard it, commit it, hand it to the transport. Throws RuleViolation
   * (and sends nothing) when the message would break a rule.
   */
  send(m: Message, to: MemberId[], meta: SendMeta = { cls: classOf(m) }): void {
    const broken = this.guardSend(m, to);
    if (broken) {
      this.violations.push(`${this.now()}: ${broken}`);
      throw new RuleViolation(broken);
    }
    this.commitSend(m, to);
    this.transport?.send(this, m, to, meta);
  }

  /** Like send, but a refusal is recorded and swallowed (autonomous operation). */
  private trySend(m: Message, to: MemberId[], meta?: SendMeta): boolean {
    try {
      this.send(m, to, meta);
      return true;
    } catch (e) {
      if (e instanceof RuleViolation) {
        this.note(`refused to send ${m.type}: ${e.rule}`);
        return false;
      }
      throw e;
    }
  }

  // ------------------------------------------------------------ receiving

  /**
   * Receive a message from `from`. Returns a rule the *sender* broke, if this device can
   * tell (an expired or reused invite, an invalid message), else null.
   */
  deliver(from: MemberId, m: Message, meta?: { proof?: string }): string | null {
    const t = this.now();
    if (!this.powered) return null;
    const errors = validate(m);
    if (errors.length) {
      this.refused.push(`invalid:${m && (m as any).type}`);
      return "invalid message: " + errors.slice(0, 3).join("; ");
    }
    if ("session" in m && m.session !== this.session) return "message for another session";
    switch (m.type) {
      case "record":
      case "owner_state":
        this.deliverLease(t, from, m);
        return null;
      case "transfer":
        this.onTransfer(t, from, m);
        return null;
      case "ready":
        this.onReady(t, from, m);
        return null;
      case "handed":
        this.onHanded(t, from, m);
        return null;
      case "moved":
        this.onMoved(t, from, m);
        return null;
      case "order":
        this.onOrder(t, from, m);
        return null;
      case "invite":
        return null;
      case "join":
        return this.onJoin(t, from, m);
      case "grant":
        this.onGrant(t, from, m);
        return null;
      case "revoke":
        this.applyRevoke(t, m);
        return null;
      case "leave":
        this.onLeave(t, from, m);
        return null;
      case "projection":
        if (m.to === this.owner) this.projections.set(m.from, { msg: m, rxT: t });
        return null;
      case "unknown_member":
        this.toldUnknown = true;
        return null;
      case "hello":
        this.onHello(t, from, m);
        return null;
      case "claim":
        return this.onClaim(t, from, m);
      case "claim_result":
        this.onClaimResult(t, from, m);
        return null;
      case "sealed":
        this.onSealed(t, from, m, meta?.proof);
        return null;
    }
  }

  private deliverLease(t: number, from: MemberId, m: RecordMsg | OwnerStateMsg): void {
    const lease = m.lease;
    const { scope, epoch, holder } = lease;
    const s = this.scope(scope);
    const mine = s.epoch;
    const staleHides = m.type === "record"
      ? new Set((m.hides ?? []).map((h) => hideKey(h.kind, h.feed)))
      : new Set(m.feeds.filter((f) => f.privacy === "on").map((f) => hideKey("privacy", f.feed)));
    if (epoch > mine) {
      if (s.leads !== null && s.leads < epoch) {
        const led = s.leads;
        s.leads = null;
        s.standby = true;
        this.onStepDown(scope);
        this.note(`saw ${scope} epoch ${epoch} from ${holder}: stepped down`);
        this.onEvent?.({ kind: "step_down", scope, epoch: led, seen: epoch });
      }
      s.epoch = epoch;
      s.holder = holder;
      s.lease = lease;
      s.rxT = t;
      s.conflict = false;
      s.otherHolders.clear();
      s.lastSeq = m.seq;
      if (s.suspended) s.suspended = false;
      this.adopt(scope, m, staleHides);
      if (s.transferIn && s.transferIn.epoch <= epoch && holder !== this.id) s.transferIn = null;
      if (s.transferOut && s.transferOut.epoch <= epoch) s.transferOut = null;
      if (s.claim && s.claim.epoch <= epoch) s.claim = null;
    } else if (epoch === mine) {
      if (holder !== s.holder) {
        s.conflict = true;
        s.otherHolders.add(holder);
        if (s.leads !== epoch) s.holder = s.holder !== null && s.holder > holder ? s.holder : holder;
      }
      if (holder === s.holder) {
        s.rxT = t;
        s.lease = lease;
        s.lastSeq = Math.max(s.lastSeq, m.seq);
      }
      this.adopt(scope, m, staleHides);
    } else {
      this.refused.push(`stale:${m.type}:${epoch}`);
      // witness amendment (A4): a hide whose every action a current coordinator released is over
      const ids = this.hideIdsOf(m);
      const live = [...staleHides].filter((h) => !this.isReleased(ids.get(h)));
      if (s.leads !== null) {
        for (const h of live) this.keep(s, h, ids.get(h) ?? [], s.leads);
        if (this.leadsShowOrOwner(scope)) this.absorbHides(scope, m);
      } else {
        for (const h of live) {
          this.stick(h, ids.get(h) ?? []);
          this.hides.add(h);
          this.keepPending(h, scope, true, ids.get(h) ?? []);
        }
      }
      // a straggler still coordinating an old epoch: tell it where the scope went
      if (!this.replay && s.leads !== null && m.lease.holder !== this.id) this.publishTo(scope, [from]);
    }
    if (m.type === "owner_state" && m.owner === this.owner) {
      for (const d of m.devices) this.learnSource(d.member, d.source, d.kind);
    }
  }

  private leadsShowOrOwner(scope: Scope): boolean {
    return this.leads(scope);
  }

  /** The checker's `adopt`: replace hides with the current record's, keeping sticky ones. */
  private adopt(scope: Scope, m: RecordMsg | OwnerStateMsg, hides: Set<HideKey>): void {
    if (m.type === "owner_state") {
      if (m.lease.epoch >= this.scope(scope).epoch) this.ownerStates.set(scope, m);
      this.clearPendingSeen(scope, hides);
      return;
    }
    const s = this.scope(scope);
    if (s.leads !== null) return;
    if (m.lease.holder === s.holder || !this.record || m.lease.epoch > this.record.lease.epoch) this.record = m;
    for (const x of m.members) if (!this.directory.has(x.member)) this.directory.set(x.member, x.owner);
    this.maxKeyGenSeen = Math.max(this.maxKeyGenSeen, m.key_gen);
    // witness amendment (A4): releases a current coordinator lists end our kept, sticky and pending copies
    if (this.amended) this.learnReleased(m.released ?? []);
    // sticky hides stay until a current record carries them (then the record tracks them)
    this.sticky = new Set([...this.sticky].filter((h) => !hides.has(h)));
    for (const k of [...this.stickyIds.keys()]) if (!this.sticky.has(k)) this.stickyIds.delete(k);
    this.hides = new Set([...hides, ...this.sticky]);
    this.clearPendingSeen(scope, hides);
  }

  private clearPendingSeen(scope: Scope, hides: Set<HideKey>): void {
    for (const [k, p] of this.pendingHides) {
      if (p.scope === scope && hides.has(k)) this.pendingHides.delete(k);
    }
  }

  // ------------------------------------------- hide identities (witness amendment A4)

  /** The hide actions behind each hide of a record (none for owner state or v0 senders). */
  private hideIdsOf(m: RecordMsg | OwnerStateMsg): Map<HideKey, HideId[]> {
    const out = new Map<HideKey, HideId[]>();
    if (!this.amended || m.type !== "record") return out;
    for (const h of m.hides ?? []) if (h.hide_ids?.length) out.set(hideKey(h.kind, h.feed), [...h.hide_ids]);
    return out;
  }

  /** A hide is over when a current coordinator released every action it stands for (never for v0 hides). */
  isReleased(ids: Iterable<HideId> | undefined): boolean {
    if (!this.amended || !ids) return false;
    let any = false;
    for (const x of ids) {
      any = true;
      if (!this.releasedIds.has(x)) return false;
    }
    return any;
  }

  /** Keep a hide in what this member coordinates (9.2): `mustInclude`, with the actions behind it. */
  private keep(s: ScopeState, k: HideKey, ids: Iterable<HideId>, epoch: number | null): void {
    const list = [...ids];
    const fresh = list.filter((x) => !this.releasedIds.has(x));
    if (list.length && !fresh.length) return;
    s.mustInclude.add(k);
    let kh = s.kept.get(k);
    if (!kh) s.kept.set(k, (kh = { ids: new Map(), legacy: false }));
    if (!list.length) kh.legacy = true;
    for (const x of fresh) kh.ids.set(x, Math.max(kh.ids.get(x) ?? 0, epoch ?? 0));
  }

  /** A hide applied while not coordinating (sticky), with the actions behind it. */
  private stick(k: HideKey, ids: Iterable<HideId>): void {
    this.sticky.add(k);
    if (!this.amended) return;
    let st = this.stickyIds.get(k);
    if (!st) this.stickyIds.set(k, (st = { ids: new Set(), legacy: false }));
    const list = [...ids];
    if (!list.length) st.legacy = true;
    for (const x of list) st.ids.add(x);
  }

  /** Learn released hide actions: they end kept, sticky and pending copies of themselves. */
  private learnReleased(ids: Iterable<HideId>): void {
    let fresh = false;
    for (const x of ids) {
      if (this.releasedIds.has(x)) continue;
      this.releasedIds.add(x);
      fresh = true;
    }
    if (!fresh) return;
    while (this.releasedIds.size > RELEASED_MEMORY) this.releasedIds.delete(this.releasedIds.values().next().value!);
    for (const sc of this.scopes.values()) {
      for (const [k, kh] of sc.kept) {
        for (const x of [...kh.ids.keys()]) if (this.releasedIds.has(x)) kh.ids.delete(x);
        if (!kh.ids.size && !kh.legacy) {
          sc.kept.delete(k);
          sc.mustInclude.delete(k);
        }
      }
    }
    for (const [k, st] of this.stickyIds) {
      for (const x of [...st.ids]) if (this.releasedIds.has(x)) st.ids.delete(x);
      if (!st.ids.size && !st.legacy) {
        this.stickyIds.delete(k);
        this.sticky.delete(k);
      }
    }
    for (const [k, p] of this.pendingHides) {
      if (!p.ids.size) continue;
      for (const x of [...p.ids]) if (this.releasedIds.has(x)) p.ids.delete(x);
      if (!p.ids.size) this.pendingHides.delete(k);
    }
  }

  /** A show-more at this coordinator releases every action behind the hide it ends. */
  private release(s: ScopeState, k: HideKey): void {
    const ids = new Set<HideId>(s.kept.get(k)?.ids.keys() ?? []);
    for (const h of this.record?.hides ?? []) if (hideKey(h.kind, h.feed) === k) for (const x of h.hide_ids ?? []) ids.add(x);
    for (const x of this.show?.hides.get(k)?.hide_ids ?? []) ids.add(x);
    if (!ids.size) return;
    this.learnReleased(ids);
    if (this.show) this.show.released = [...this.show.released.filter((x) => !ids.has(x)), ...ids].slice(-RELEASED_MAX);
  }

  private keepPending(key: HideKey, scope: Scope, fromSticky: boolean, ids: Iterable<HideId> = []): void {
    if (this.replay) return;
    const { kind, feed } = parseHideKey(key);
    const action: OrderAction = kind === "brb" ? "brb_on" : kind === "off_air" ? "off_air" : kind === "privacy" ? "privacy_on" : "brb_on";
    const hideScope: Scope = action === "privacy_on" && feed ? ownerScope(this.feedOwner(feed) ?? this.host) : "show";
    const known = this.pendingHides.get(key);
    if (known && this.amended) for (const x of ids) if (!this.releasedIds.has(x)) known.ids.add(x);
    if (!known) {
      // A hide we merely heard of gives the coordinator time to publish it first; one we held as
      // coordinator goes to the next coordinator almost at once.
      const wait = fromSticky ? 0 : HIDE_REASSERT_MS - STEP_DOWN_REASSERT_MS;
      this.pendingHides.set(key, {
        action, scope: hideScope, feed, firstT: this.now(), lastT: this.now() - wait, passive: fromSticky && !this.mayOrder(action, feed, hideScope),
        interval: HIDE_REASSERT_MS, epochSent: this.scope(hideScope).epoch,
        ids: new Set(this.amended ? [...ids].filter((x) => !this.releasedIds.has(x)) : []),
      });
    }
    void scope;
  }

  /** When a coordinator steps down or hands over, the hides it held must reach the next one. */
  private onStepDown(scope: Scope): void {
    if (this.replay) return;
    if (scope === "show" && this.show) {
      for (const [k, h] of this.show.hides) this.keepPending(k, "show", false, h.hide_ids ?? []);
      this.show = null;
    } else if (scope !== "show") {
      const om = this.ownerModels.get(scope);
      if (om) for (const f of om.feeds.values()) if (f.privacy === "on") this.keepPending(hideKey("privacy", f.feed), scope, false);
      this.ownerModels.delete(scope);
    }
  }

  /** May this member send this order at all (its own rights, as far as it knows)? */
  mayOrder(action: OrderAction, feed: FeedId | null, scope: Scope): boolean {
    if (scope !== "show") {
      const so = scopeOwner(scope)!;
      if (this.owner === so) return true;
      if (action === "privacy_on") return this.owner !== null && this.grants.has(so, this.owner, "feed.hide", this.now());
      return false;
    }
    const caps = this.showCaps();
    if (action === "brb_on" || action === "cancel_countdown") return caps.has("show.hide") || caps.has("show.mix");
    if (action === "off_air") return caps.has("show.hide") || caps.has("show.mix") || (feed !== null && this.feedOwner(feed) === this.owner);
    return caps.has("show.mix");
  }

  /** The checker's `permitted`, evaluated by the receiving device. */
  private permitted(t: number, by: MemberId, m: OrderMsg): boolean {
    const senderOwner = this.ownerOf(by);
    if (m.scope !== "show") {
      const so = scopeOwner(m.scope)!;
      if (senderOwner === so) return true;
      if (m.action === "privacy_on" && senderOwner) {
        if (this.grants.has(so, senderOwner, "feed.hide", t)) return true;
        // A passed-on feed.hide we haven't seen: trust it while a live grant of ours allows passing feed.hide on.
        if (so === this.owner) {
          for (const g of this.grants.issuedBy(so, t)) {
            if (g.msg.caps.includes("feed.hide") && g.msg.caps.includes("grant.attenuate")) return this.isShowMemberOwner(senderOwner);
          }
        }
      }
      return false;
    }
    const caps = this.showCaps(by);
    if (m.action === "brb_on" || m.action === "cancel_countdown") return caps.has("show.hide") || caps.has("show.mix");
    if (m.action === "off_air") return caps.has("show.hide") || caps.has("show.mix") || (m.feed !== undefined && this.feedOwner(m.feed) === senderOwner);
    return caps.has("show.mix");
  }

  private isShowMemberOwner(owner: OwnerId): boolean {
    return !!this.record?.owners.some((o) => o.owner === owner && o.state === "joined");
  }

  private onOrder(t: number, from: MemberId, m: OrderMsg): void {
    const s = this.scope(m.scope);
    const feed = m.feed ?? null;
    const label = { action: m.action, feed };
    const tag = feed ? `${m.action}:${feed}` : m.action;
    const kind = HIDE_KIND[m.action];
    const hk = kind ? hideKey(kind, feed) : null;
    // witness amendment (A4): the hide action this order stands for, if the sender named one
    const ids: HideId[] = this.amended && kind && m.hide_id ? [m.hide_id] : [];
    if (s.leads === null || s.suspended) {
      if (kind && this.permitted(t, m.by, m)) {
        if (this.isReleased(ids)) {
          this.refused.push(`${tag}:released`);
          this.onEvent?.({ kind: "released_refused", scope: m.scope, hide: hk! });
          return;
        }
        this.stick(hk!, ids);
        this.hides.add(hk!);
        this.applied.push(label);
        this.keepPending(hk!, m.scope, true, ids);
        // A coordinator woken from sleep is still the one the hide was given to: it keeps the
        // hide in whatever it coordinates later, like any hide it accepted (9.2).
        if (s.leads !== null) this.keep(s, hk!, ids, s.leads);
      } else {
        this.refused.push(`${tag}:not_coordinator`);
        if (!this.replay) this.redirect(m.scope, from);
      }
      return;
    }
    if (!this.permitted(t, m.by, m)) {
      // a refusal changes nothing in the record: no new version needed (as in the reference model)
      this.refused.push(`${tag}:not_permitted`);
      return;
    }
    if (HIDE_ACTIONS.has(m.action)) {
      if (this.isReleased(ids)) {
        // a re-sent or delayed copy of a hide a show-more already released: it changes nothing
        this.refused.push(`${tag}:released`);
        this.onEvent?.({ kind: "released_refused", scope: m.scope, hide: hk! });
        return;
      }
      this.applied.push(label);
      if (hk) this.keep(s, hk, ids, s.leads);
      s.minVersion = s.version + 1;
      this.applyHide(m.scope, m.action, feed, m.by, false, ids.length ? ids : undefined);
      return;
    }
    if (m.epoch !== s.leads || m.against !== s.version) {
      // a refusal changes nothing in the record: no new version needed (as in the reference model)
      this.refused.push(`${tag}:stale`);
      return;
    }
    this.applied.push(label);
    const rel = RELEASES[m.action];
    if (rel) {
      if (this.amended) this.release(s, hideKey(rel, feed));
      s.mustInclude.delete(hideKey(rel, feed));
      s.kept.delete(hideKey(rel, feed));
    }
    s.minVersion = s.version + 1;
    this.applyShowMore(m.scope, m, t);
  }

  /** Mark a scope's next publication as a new decision (the version goes up). */
  private touch(scope: Scope): void {
    const s = this.scope(scope);
    s.dirty = true;
    s.minVersion = Math.max(s.minVersion, s.version + 1);
  }

  private redirect(scope: Scope, to: MemberId): void {
    const s = this.scope(scope);
    if (s.handed !== null && s.handedAt !== null && s.handedTransmitted && this.now() - s.handedAt <= MOVED_WINDOW_MS && s.handedTo) {
      const moved: MovedMsg = { ...base("moved"), session: this.session, scope, epoch: s.handed + 1, holder: s.handedTo };
      this.trySend(moved, [to]);
    }
  }

  private onTransfer(t: number, from: MemberId, m: TransferMsg): void {
    if (m.to !== this.id) return;
    const s = this.scope(m.scope);
    if (s.epoch >= m.epoch) return;
    s.transferIn = { epoch: m.epoch, from: m.from, t, readyT: null, handed: false };
    this.note(`${m.from} offers ${m.scope} epoch ${m.epoch}`);
    if (!this.replay) this.maybeReady(m.scope);
  }

  private maybeReady(scope: Scope): void {
    const s = this.scope(scope);
    const p = s.transferIn;
    if (!p || p.handed) return;
    if (!this.canLead(scope)) return;
    if (this.media && !this.media.readyToCarry(this.id)) return;
    const msg: ReadyMsg = { ...base("ready"), session: this.session, scope, epoch: p.epoch, member: this.id };
    this.trySend(msg, [p.from]);
  }

  private onReady(t: number, from: MemberId, m: ReadyMsg): void {
    const s = this.scope(m.scope);
    const p = s.transferOut;
    if (p && p.epoch === m.epoch && p.to === m.member && from === m.member) {
      p.ready = true;
      if (p.handedSent && s.handedTransmitted) return;
      if (!this.replay && this.witnessed(m.scope) && !p.witness?.granted) {
        // witness amendment (A1): the witness moves the lease first; handed follows its grant
        this.askWitnessForTransfer(m.scope);
        return;
      }
      if (!this.replay) {
        const handed: HandedMsg = { ...base("handed"), session: this.session, scope: m.scope, epoch: m.epoch, from: this.id, to: m.member };
        if (this.trySend(handed, [m.member])) this.note(`handed ${m.scope} to ${m.member} (epoch ${m.epoch})`);
      }
      return;
    }
    if (!this.replay && s.handed === m.epoch - 1) this.redirect(m.scope, from);
    void t;
  }

  private onHanded(t: number, from: MemberId, m: HandedMsg): void {
    if (m.to !== this.id) return;
    const s = this.scope(m.scope);
    const p = s.transferIn;
    if (!p || p.epoch !== m.epoch) return;
    p.handed = true;
    if (!this.replay) this.takeLead(m.scope, m.epoch, "transfer");
    void t; void from;
  }

  private onMoved(t: number, from: MemberId, m: MovedMsg): void {
    const s = this.scope(m.scope);
    s.movedTo = m.holder;
    if (m.holder === this.id && s.transferIn && s.transferIn.epoch === m.epoch && !s.transferIn.handed) {
      // the handed message got lost; the old coordinator says we hold it now
      s.transferIn.handed = true;
      if (!this.replay) this.takeLead(m.scope, m.epoch, "transfer");
    }
    void t; void from;
  }

  private onHello(t: number, from: MemberId, m: HelloMsg): void {
    if (this.replay) return;
    if (!this.leads("show")) {
      this.redirect("show", from);
      return;
    }
    const known = this.record?.members.some((x) => x.member === m.member && x.state !== "removed") || this.book?.devices.has(m.member);
    if (!known) {
      const um = { ...base("unknown_member"), session: this.session, member: m.member } as Message;
      this.trySend(um, [from]);
      return;
    }
    this.publishTo("show", [from]);
    void t;
  }

  private onJoin(t: number, from: MemberId, m: JoinMsg): string | null {
    const hb = this.book;
    if (!hb || this.owner === null) return null;
    const inv = hb.invites.get(m.invite);
    if (!inv) return hb.owner === this.host ? "join for an unknown invite" : null;
    if (from !== m.member) return "join names another device or owner";
    if (t - inv.t > inv.msg.ttl_ms) return "invite used after it expired";
    // devices of one owner share the book: count each join once, however many of them hear it
    const joinKey = `${m.invite}|${m.member}|${m.proof}|${t}`;
    if (hb.seenJoins.has(joinKey)) return null;
    hb.seenJoins.add(joinKey);
    if (!this.replay && !verifyJoinProof(inv.token, this.session, m.invite, m.member, m.proof)) return "join with a proof that doesn't match the invite";
    inv.used += 1;
    if (inv.used > inv.msg.uses) return "invite used more times than allowed";
    if (inv.owners.length && inv.owners[0] !== m.owner) return "invite reused by another owner";
    inv.owners.push(m.owner);
    hb.joined.set(m.member, { member: m.member, owner: m.owner, kind: m.kind, invite: m.invite, ...(m.label ? { label: m.label } : {}) });
    hb.left.delete(m.member);
    this.knownLeft.delete(m.member);
    hb.ownerRoles.set(m.owner, inv.msg.role);
    if (m.label && LABEL_RE.test(m.label)) hb.ownerLabels.set(m.owner, m.label);
    this.note(`${m.member} joined with invite ${m.invite}`);
    if (!this.replay) this.afterJoin(m, inv.msg);
    return null;
  }

  private onGrant(t: number, from: MemberId, m: GrantMsg): void {
    const g = this.grants.get(m.grant);
    if (g && g.revokedT !== null) return;
    if (g && m.renewal <= g.msg.renewal) return;
    this.grants.put(m, t);
    void from;
  }

  private applyRevoke(t: number, m: RevokeMsg): void {
    const g = this.grants.get(m.grant);
    if (!g) return;
    this.grants.revoke(m.grant, t);
    const hb = this.hostBook();
    if (!hb) return;
    // an owner whose last live host grant with show.view ended is removed (10.6)
    const holders = new Set([...this.grants.grants.values()].map((x) => x.msg.holder));
    for (const oid of holders) {
      if (oid === this.host) continue;
      if (!this.grants.has(this.host, oid, "show.view", t) && this.grants.everHad(this.host, oid, "show.view") && !hb.removedOwners.has(oid)) {
        hb.removedOwners.add(oid);
        hb.rotationNeededAbove = hb.keyGen;
        this.note(`owner ${oid} removed`);
      }
    }
    if (this.leads("show")) this.touch("show");
  }

  private onLeave(t: number, from: MemberId, m: LeaveMsg): void {
    if (from !== m.member) return;
    this.knownLeft.add(m.member);
    const hb = this.hostBook();
    if (hb) {
      hb.left.add(m.member);
      hb.rotationNeededAbove = hb.keyGen;
      if (this.leads("show")) this.touch("show");
    }
    void t;
  }

  // --------------------------------------------------------- witness (server)

  private onClaim(t: number, from: MemberId, m: ClaimMsg): string | null {
    if (!this.serves.includes("witness")) return null;
    const key = `${m.scope}|${m.epoch}`;
    let set = this.witnessClaims.get(key);
    if (!set) this.witnessClaims.set(key, (set = new Set()));
    set.add(m.member);
    const transfer = this.amended && m.via === "transfer";
    if (transfer && m.from) this.witnessTransfers.set(`${m.scope}|${m.epoch}|${m.member}`, m.from);
    if (this.replay) return null;
    // compare and set: grant exactly one claimant per epoch (a transfer comes from the holder handing over)
    const sender = transfer ? m.from : m.member;
    const d = from === sender
      ? this.witnessCore.decide(m.lookup, m.scope, m.epoch, m.member, m.proof, t, { ...(m.via ? { via: m.via } : {}), ...(m.from ? { from: m.from } : {}) })
      : { result: "refused" as const, holder: this.witnessCore.lease(m.lookup, m.scope)?.holder ?? m.member, epoch: this.witnessCore.lease(m.lookup, m.scope)?.epoch ?? m.epoch, retryAfterMs: undefined, reason: "bad_proof" as const };
    const res: ClaimResultMsg = {
      ...base("claim_result"), lookup: m.lookup, scope: m.scope, epoch: d.epoch, holder: d.holder, result: d.result,
      ...(d.retryAfterMs !== undefined ? { retry_after_ms: Math.ceil(d.retryAfterMs) } : {}),
      ...(this.amended ? { reason: d.reason } : {}),
    };
    this.trySend(res, [from], { cls: "witness" });
    return null;
  }

  private onClaimResult(t: number, from: MemberId, m: ClaimResultMsg): void {
    if (this.amended) {
      this.onClaimResultAmended(m);
      return;
    }
    const s = this.scope(m.scope);
    if (!s.claim) return;
    if (m.epoch === s.claim.epoch && m.holder === this.id && (m.result === "granted" || s.claim.granted)) {
      s.claim.granted = true;
      if (!this.replay) this.takeLead(m.scope, m.epoch, "witness");
    } else if (m.result === "refused" && !s.claim.granted) {
      // A refusal names the lease the witness holds. Still running out (a retry hint), someone
      // else granted, or a newer epoch we haven't seen yet: wait for their record and retry later
      // (rate-limited by CLAIM_RETRY_MS). Only a witness whose lease is older than the epoch we
      // follow can't ever grant ours: it missed a handover.
      const behind = m.retry_after_ms === undefined && m.epoch < s.claim.epoch - 1;
      s.claim.refusedHard = behind ? s.claim.refusedHard + 1 : 0;
    }
    void t; void from;
  }

  /**
   * Witness amendment (A3): every answer is typed, and a refusal names the lease the witness holds.
   * `granted` for our handover lets us send `handed`; `granted` for our takeover lets us coordinate;
   * `behind` means the scope already moved on: we adopt the witness's epoch and holder (and step down
   * if we coordinated an older one); `lease_live` tells us when to ask again. Nothing in a refusal
   * ever lets a device claim on its own (no manual fallback in a witnessed scope).
   */
  private onClaimResultAmended(m: ClaimResultMsg): void {
    const s = this.scope(m.scope);
    const p = s.transferOut;
    const transfer = !!p?.witness && m.epoch === p.epoch && m.holder === p.to;
    this.onEvent?.({ kind: "claim_result", scope: m.scope, epoch: m.epoch, holder: m.holder, result: m.result, reason: m.reason ?? "none", transfer });
    if (m.result === "granted") {
      if (transfer) {
        if (!p!.witness!.granted) {
          p!.witness!.granted = true;
          this.note(`witness moved ${m.scope} to ${m.holder} (epoch ${m.epoch})`);
          if (!this.replay && p!.ready && s.leads === p!.epoch - 1 && !p!.handedSent) this.sendHanded(m.scope);
        }
        return;
      }
      if (s.claim && m.epoch === s.claim.epoch && m.holder === this.id) {
        s.claim.granted = true;
        if (!this.replay) this.takeLead(m.scope, m.epoch, "witness");
      }
      return;
    }
    if (m.reason === "behind" && m.epoch > s.epoch) {
      this.adoptFromWitness(m.scope, m.epoch, m.holder, m.retry_after_ms);
      return;
    }
    if (s.claim && !s.claim.granted) {
      s.claim.lastReason = m.reason ?? "none";
      if (m.reason === "lease_live" && m.retry_after_ms !== undefined) s.claim.notBefore = this.now() + m.retry_after_ms;
    }
  }

  /**
   * Witness amendment (A3): a `behind` refusal tells us the scope is at `epoch`, held by `holder`.
   * We follow it as if we had seen that lease when the witness last heard from the holder
   * (`retry_after_ms` before it runs out there), so our next claim is for the epoch after it.
   */
  private adoptFromWitness(scope: Scope, epoch: number, holder: MemberId, retryAfterMs: number | undefined): void {
    const s = this.scope(scope);
    if (epoch <= s.epoch) return;
    const t = this.now();
    const before = s.epoch;
    if (s.leads !== null && s.leads < epoch) {
      const led = s.leads;
      s.leads = null;
      s.standby = true;
      this.onStepDown(scope);
      this.note(`witness holds ${scope} epoch ${epoch} (${holder}): stepped down`);
      this.onEvent?.({ kind: "step_down", scope, epoch: led, seen: epoch });
    }
    const lease: Lease = { scope, epoch, holder, claimed: "witness", valid_for_ms: this.validForMs, lock_delay_ms: this.lockDelayMs };
    s.epoch = epoch;
    s.holder = holder;
    s.lease = lease;
    s.rxT = t - (this.validForMs + this.lockDelayMs) + (retryAfterMs ?? 0);
    s.conflict = false;
    s.otherHolders.clear();
    s.lastSeq = -1;
    if (s.suspended) s.suspended = false;
    if (s.transferIn && s.transferIn.epoch <= epoch && holder !== this.id) s.transferIn = null;
    if (s.transferOut && s.transferOut.epoch <= epoch) s.transferOut = null;
    if (s.claim && s.claim.epoch <= epoch) s.claim = null;
    this.note(`caught up with the witness: ${scope} epoch ${epoch} held by ${holder}`);
    this.onEvent?.({ kind: "adopted", scope, epoch, holder, from: before });
  }

  /** Witness amendment (A1): ask the witness to move the lease to the device we hand over to. */
  private askWitnessForTransfer(scope: Scope): boolean {
    const s = this.scope(scope);
    const p = s.transferOut;
    if (!p || !p.ready || !this.witness || s.leads !== p.epoch - 1 || p.witness?.granted) return false;
    if (p.witness?.lastT != null && this.now() - p.witness.lastT < TRANSFER_CLAIM_RETRY_MS) return false;
    const ck = this.claimKeyFor(scope);
    if (!ck) return false;
    const claim: ClaimMsg = {
      ...base("claim"), lookup: this.witness.lookup, scope, epoch: p.epoch, member: p.to,
      proof: claimProof(ck, this.witness.lookup, scope, p.epoch, p.to), via: "transfer", from: this.id,
    };
    return this.trySend(claim, [this.witness.server], { cls: "witness" });
  }

  private sendHanded(scope: Scope): void {
    const p = this.scope(scope).transferOut;
    if (!p) return;
    const handed: HandedMsg = { ...base("handed"), session: this.session, scope, epoch: p.epoch, from: this.id, to: p.to };
    if (this.trySend(handed, [p.to])) this.note(`handed ${scope} to ${p.to} (epoch ${p.epoch})`);
  }

  /** Witness bookkeeping for a sealed renewal (the checker's `sealed`), and relay opening for members. */
  private onSealed(t: number, from: MemberId, m: SealedMsg, proof: string | undefined): void {
    if (this.serves.includes("witness")) {
      this.witnessCore.renew(m.lookup, m.scope, m.epoch, from, proof, t);
      return;
    }
    const key = this.sessionKey(m.key_gen);
    if (!key) return;
    const inner = openSealed(m, key);
    if (inner) this.deliver(from, inner);
  }

  sessionKey(gen: number): Uint8Array | undefined {
    return this.book?.sessionKeys.get(gen) ?? this.sessionKeys.get(gen);
  }

  readonly sessionKeys = new Map<number, Uint8Array>();

  // ------------------------------------------------------------- user actions

  /** Go live: claim epoch 1 of a scope with `claimed: "start"`. */
  start(scope: Scope): void {
    this.takeLead(scope, 1, "start");
  }

  /** "Move to <device>": a planned two-step handover (8.1). */
  moveTo(scope: Scope, target: MemberId): void {
    const s = this.scope(scope);
    if (!this.leads(scope) || s.leads === null) throw new RuleViolation("transfer from a device that doesn't hold the lease");
    if (s.transferOut) throw new RuleViolation("a handover is already in progress");
    const msg: TransferMsg = { ...base("transfer"), session: this.session, scope, epoch: s.leads + 1, from: this.id, to: target, timeout_ms: TRANSFER_TIMEOUT_MS };
    this.send(msg, [target]);
    this.note(`offered ${scope} to ${target}`);
  }

  /** The takeover question the app may show (8.2), when the lease and lock-delay ran out. */
  takeoverOffer(scope: Scope, t = this.now()): TakeoverOffer | null {
    if (!this.canLead(scope) || this.leads(scope)) return null;
    const s = this.scopes.get(scope);
    if (!s || !s.lease || s.rxT === null) return null;
    if (s.transferIn && !s.transferIn.handed) return null;
    const silent = t - s.rxT;
    if (silent < s.lease.valid_for_ms + s.lease.lock_delay_ms) return null;
    return {
      scope, silentMs: silent, holder: s.holder,
      prompt: `The coordinator hasn't answered for ${Math.floor(silent / 1000)} s. It may still be streaming. Take over from this device instead?`,
    };
  }

  /** The streamer says yes on this device. Claims at once if allowed; returns whether a claim went out. */
  tap(scope: Scope): boolean {
    const t = this.now();
    this.taps.push({ scope, t });
    return this.tryTakeover(scope, true);
  }

  private tryTakeover(scope: Scope, tapped: boolean): boolean {
    const t = this.now();
    const offer = this.takeoverOffer(scope, t);
    if (!offer) return false;
    const s = this.scope(scope);
    const lastTap = Math.max(-Infinity, ...this.taps.filter((x) => x.scope === scope).map((x) => x.t));
    const wait = s.lease!.valid_for_ms + s.lease!.lock_delay_ms;
    const tapOk = lastTap - s.rxT! >= wait;
    const next = s.epoch + 1;
    if (this.witness && this.claimKeyFor(scope)) {
      if (!tapOk && !(this.autoFailover(scope))) return false;
      if (s.claim && s.claim.epoch === next) {
        if (s.claim.granted) return this.takeLead(scope, next, "witness");
        if (t - s.claim.lastT < CLAIM_RETRY_MS) return false;
        // witness amendment (A3): a lease still running at the witness says when to ask again
        if (this.amended && s.claim.notBefore !== undefined && t < s.claim.notBefore) return false;
        // v0: the witness keeps answering with a lease older than the epoch we follow: it missed an
        // epoch (a handover whose first renewal never reached it) and can't grant the next one.
        // Fall back to the serverless takeover the streamer's tap already allows (8.2). The witness
        // amendment removes this: the witness can't fall behind, and a refusal never permits this.
        if (!this.amended && tapOk && s.claim.refusedHard >= WITNESS_GIVE_UP) {
          this.note(`witness can't grant ${scope} epoch ${next}: taking over by the streamer's tap instead`);
          return this.takeLead(scope, next, "manual");
        }
      }
      const claim: ClaimMsg = {
        ...base("claim"), lookup: this.witness.lookup, scope, epoch: next, member: this.id,
        proof: claimProof(this.claimKeyFor(scope)!, this.witness.lookup, scope, next, this.id),
      };
      return this.trySend(claim, [this.witness.server], { cls: "witness" });
    }
    // witness amendment (A1): no manual epochs in a witnessed scope
    if (this.witnessed(scope)) return false;
    if (!tapOk || !tapped && !tapOk) return false;
    return this.takeLead(scope, next, "manual");
  }

  claimKeyFor(scope: Scope): Uint8Array | null {
    const secret = this.book?.scopeSecrets.get(scope);
    if (!secret) return null;
    return this.claimKeyCache.get(scope) ?? this.cacheClaimKey(scope, secret);
  }

  private readonly claimKeyCache = new Map<Scope, Uint8Array>();
  private cacheClaimKey(scope: Scope, secret: Uint8Array): Uint8Array {
    const k = claimKeyOf(secret, scope);
    this.claimKeyCache.set(scope, k);
    return k;
  }

  /** Ask a coordinator for a decision (9.1). Hides go to every member that may hold the scope; the rest to the holder. */
  order(action: OrderAction, feed?: FeedId, opts: { to?: MemberId; scope?: Scope } = {}): OrderMsg | null {
    const scope: Scope = opts.scope ?? (action === "privacy_on" || action === "privacy_off" || action === "move_feed" || action === "end_feed"
      ? ownerScope(this.feedOwner(feed!) ?? this.owner ?? this.host) : "show");
    const s = this.scope(scope);
    const epoch = Math.max(1, s.epoch);
    const against = s.leads !== null ? s.version : (scope === "show" ? (this.record?.version ?? 0) : (this.ownerStates.get(scope)?.version ?? 0));
    // witness amendment (A4): a hide action gets its own identity, which every re-send keeps
    const hideId = this.amended && (action === "brb_on" || action === "off_air") ? newShortId(this.rand) : undefined;
    const msg: OrderMsg = {
      ...base("order"), session: this.session, scope, epoch, against, action,
      ...(feed ? { feed } : {}), ...(opts.to ? { to: opts.to } : {}), by: this.id, ...(hideId ? { hide_id: hideId } : {}),
    };
    const targets = this.orderTargets(scope, action, feed ?? null);
    if (s.leads !== null && !s.suspended) {
      // we coordinate: the order goes to ourselves (through the transport, so traces show it)
      const others = HIDE_ACTIONS.has(action) ? targets.filter((x) => x !== this.id) : [];
      if (this.transport) this.trySend(msg, [this.id, ...others]);
      else {
        this.deliver(this.id, msg);
        if (others.length) this.trySend(msg, others);
      }
      return msg;
    }
    if (HIDE_KIND[action]) {
      const hk = hideKey(HIDE_KIND[action]!, feed ?? null);
      const ids = new Set<HideId>([...(this.pendingHides.get(hk)?.ids ?? []), ...(hideId ? [hideId] : [])]);
      this.pendingHides.set(hk, { action, scope, feed: feed ?? null, firstT: this.now(), lastT: this.now(), passive: false, interval: HIDE_REASSERT_MS, epochSent: s.epoch, ids });
    }
    if (!targets.length) return msg;
    this.trySend(msg, targets);
    return msg;
  }

  private broadcastHide(msg: OrderMsg, targets: MemberId[]): void {
    if (targets.length) this.trySend(msg, targets);
  }

  private orderTargets(scope: Scope, action: OrderAction, feed: FeedId | null): MemberId[] {
    const s = this.scope(scope);
    const holder = s.holder && s.holder !== this.id ? s.holder : null;
    if (!HIDE_ACTIONS.has(action)) return holder ? [holder] : [];
    // a hide reaches every member that might coordinate the scope, and the carrier that renders it
    const out = new Set<MemberId>();
    if (holder) out.add(holder);
    const rec = this.record;
    if (scope === "show") {
      for (const x of rec?.members ?? []) if (x.state === "joined" && x.caps.includes("show.mix") && x.member !== this.id) out.add(x.member);
    } else {
      const so = scopeOwner(scope)!;
      for (const x of rec?.members ?? []) if (x.state === "joined" && x.owner === so && x.member !== this.id) out.add(x.member);
      if (so === this.owner) for (const d of this.ownDevices()) if (d !== this.id) out.add(d);
    }
    void feed;
    return [...out];
  }

  /** Issue an invite (10.2). Returns the link for the QR code; the token never enters a message. */
  invite(role: Exclude<Role, "host">, offers: Offer, opts: { uses?: number; ttlMs?: number; server?: string } = {}): { invite: InviteMsg; link: string; token: string } {
    if (!this.book || !this.owner) throw new Error("only an owner's device can invite");
    const token = newInviteTokenFrom(this.rand);
    const msg: InviteMsg = {
      ...base("invite"), session: this.session, invite: newShortId(this.rand), issuer: this.owner, role, offers,
      uses: opts.uses ?? 1, ttl_ms: opts.ttlMs ?? 300000, issued: this.wall(),
    };
    this.inviteLinks.set(msg.invite, { invite: msg, token });
    this.send(msg, [], { cls: "membership" });
    const rec = this.book.invites.get(msg.invite)!;
    rec.token = token;
    return { invite: msg, link: inviteLinkOf(this.session, msg.invite, token, opts.server), token };
  }

  /** Join with a scanned invite (10.3). */
  join(invite: InviteMsg, token: string, to: MemberId[], label?: string): void {
    if (!this.owner) throw new Error("a server doesn't join");
    this.joinedInvite = { invite, token };
    const msg: JoinMsg = {
      ...base("join"), session: this.session, invite: invite.invite, proof: joinProof(token, this.session, invite.invite, this.id),
      owner: this.owner, member: this.id, kind: this.kind, ...(label ? { label } : {}),
    };
    this.left = false;
    this.send(msg, to, { cls: "membership" });
  }

  joinedInvite: { invite: InviteMsg; token: string } | null = null;

  /** Grant another owner rights and/or visibility (10.4). */
  grant(holder: OwnerId, caps: Cap[], level: GrantLevel, location: LocationMode, to: MemberId[], opts: { invite?: string | null; parent?: string | null; ingests?: string[]; ttlMs?: number } = {}): GrantMsg {
    if (!this.owner || !this.book) throw new Error("only an owner's device can grant");
    const msg: GrantMsg = {
      ...base("grant"), session: this.session, grant: newShortId(this.rand), invite: opts.invite ?? null, parent: opts.parent ?? null,
      issuer: this.owner, holder, caps, level, location, ...(opts.ingests ? { ingests: opts.ingests } : {}),
      ttl_ms: opts.ttlMs ?? 600000, issued: this.wall(), renewal: 0, state: "active",
    };
    this.book.grantKeys.set(msg.grant, newKey(this.rand));
    this.send(msg, to, { cls: "membership" });
    return msg;
  }

  /** Revoke a grant this owner issued (or, with reason "left", one it holds). */
  revoke(grant: string, to: MemberId[], reason: RevokeMsg["reason"] = "removed"): void {
    const msg: RevokeMsg = { ...base("revoke"), session: this.session, grant, by: this.id, reason };
    this.send(msg, to, { cls: "membership" });
  }

  /** Leave the show (10.6). */
  leave(to: MemberId[]): void {
    const msg: LeaveMsg = { ...base("leave"), session: this.session, member: this.id };
    this.send(msg, to, { cls: "membership" });
  }

  /** After waking from sleep: every lease held or followed is expired (section 4). */
  wake(): void {
    this.powered = true;
    for (const [scope, s] of this.scopes) {
      if (s.leads !== null) {
        s.suspended = true;
        this.onStepDownSuspend(scope);
      }
      s.rxT = s.rxT === null ? null : Math.min(s.rxT, this.now() - (s.lease ? s.lease.valid_for_ms + 1 : 0));
      s.transferIn = null;
      s.transferOut = null;
      s.claim = null;
    }
    if (!this.replay && this.record) {
      const known = [...this.scopes.entries()].filter(([, s]) => s.epoch > 0).map(([scope, s]) => ({ scope, epoch: s.epoch }));
      const hello: HelloMsg = { ...base("hello"), session: this.session, member: this.id, known };
      const to = (this.record.members ?? []).filter((x) => x.member !== this.id && x.state === "joined" && x.kind !== "server").map((x) => x.member);
      this.trySend(hello, to);
    }
  }

  private onStepDownSuspend(scope: Scope): void {
    if (scope === "show" && this.show) for (const [k, h] of this.show.hides) this.keepPending(k, "show", false, h.hide_ids ?? []);
    if (scope !== "show") {
      const om = this.ownerModels.get(scope);
      if (om) for (const f of om.feeds.values()) if (f.privacy === "on") this.keepPending(hideKey("privacy", f.feed), scope, false);
    }
  }

  powerOff(): void {
    this.powered = false;
  }

  // ------------------------------------------------------------ coordinating

  /** Become the coordinator of a scope at `epoch` (start, after handed, after a tap or a witness grant). */
  private takeLead(scope: Scope, epoch: number, claimed: Claimed): boolean {
    const s = this.scope(scope);
    if (claimed !== "start" && epoch !== s.epoch + 1) return false;
    if (scope === "show") this.show = this.initShowModel();
    else this.ownerModels.set(scope, this.initOwnerModel(scope));
    // our own pending hides carry over into what we now coordinate
    for (const [k, p] of this.pendingHides) {
      if (p.scope !== scope) continue;
      this.applyHide(scope, p.action, p.feed, this.id, true, p.ids.size ? p.ids : undefined);
      if (scope === "show") this.keep(s, k, p.ids, epoch);
    }
    for (const k of this.sticky) {
      const { kind, feed } = parseHideKey(k);
      const st = this.stickyIds.get(k);
      if (scope === "show" && kind !== "privacy") this.applyHide("show", kind === "brb" ? "brb_on" : "off_air", feed, this.id, true, st && !st.legacy && st.ids.size ? st.ids : undefined);
    }
    this.imposeKeptHides(scope);
    const msg = scope === "show" ? this.buildRecord(epoch, claimed, s.leads === epoch ? s.version : 0) : this.buildOwnerState(scope, epoch, claimed, 0);
    if (!msg) return false;
    const ok = this.trySendLease(scope, msg);
    if (ok) {
      this.note(`coordinating ${scope} at epoch ${epoch} (${claimed})`);
      this.onEvent?.({ kind: "lead", scope, epoch, claimed });
      if (s.transferIn?.epoch === epoch) s.transferIn = null;
      s.claim = null;
      if (scope === "show") this.rotateKeyIfNeeded();
    } else if (scope === "show") this.show = null;
    else this.ownerModels.delete(scope);
    return ok;
  }

  private initShowModel(): ShowModel {
    const rec = this.record;
    const feeds = new Map<FeedId, FeedEntry & { want: boolean }>();
    for (const f of rec?.feeds ?? []) feeds.set(f.feed, { ...f, want: f.on_air });
    const hides = new Map<HideKey, HideEntry>();
    for (const h of rec?.hides ?? []) {
      if (this.isReleased(h.hide_ids)) continue;
      hides.set(hideKey(h.kind, h.feed), { ...h, ...(h.hide_ids ? { hide_ids: h.hide_ids.filter((x) => !this.releasedIds.has(x)) } : {}) });
    }
    return {
      output: rec ? { ...rec.output } : { state: "live", showing: "program", since: this.wall() },
      feeds,
      ingests: rec?.ingests ? rec.ingests.map((i) => ({ ...i, ...(i.feeds ? { feeds: [...i.feeds] } : {}) })) : [],
      hides,
      ...(rec?.reach ? { reach: rec.reach } : {}),
      dropped: new Set(),
      released: this.amended ? [...(rec?.released ?? [])] : [],
    };
  }

  private initOwnerModel(scope: Scope): OwnerModel {
    const prev = this.ownerStates.get(scope);
    const feeds = new Map<FeedId, OwnerModel["feeds"] extends Map<any, infer V> ? V : never>();
    for (const f of prev?.feeds ?? []) feeds.set(f.feed, { ...f });
    for (const f of this.book?.feeds.values() ?? []) {
      if (f.owner === this.owner && !feeds.has(f.feed)) feeds.set(f.feed, { feed: f.feed, carrier: this.id, state: "open", privacy: "off" });
    }
    // the coordinator of an owner scope carries the owner's open feeds (7.2)
    for (const f of feeds.values()) if (f.state === "open" && this.kind !== "companion") f.carrier = this.id;
    return { feeds };
  }

  private applyHide(scope: Scope, action: OrderAction, feed: FeedId | null, by: MemberId, quiet = false, ids?: Iterable<HideId>): void {
    const s = this.scope(scope);
    let changed = false;
    // witness amendment (A4): only actions nobody released; a hide of released actions only is over
    const named = ids && this.amended ? [...ids] : [];
    const fresh = named.filter((x) => !this.releasedIds.has(x));
    if (named.length && !fresh.length) return;
    const merge = (e: HideEntry): void => {
      if (!fresh.length) return;
      const all = [...new Set([...(e.hide_ids ?? []), ...fresh])].filter((x) => !this.releasedIds.has(x)).slice(-16);
      if (JSON.stringify(all) !== JSON.stringify(e.hide_ids ?? [])) {
        e.hide_ids = all;
        changed = true;
      }
    };
    if (scope === "show" && this.show) {
      const kind = HIDE_KIND[action];
      if (kind === "brb") {
        const e = this.show.hides.get(hideKey("brb"));
        if (!e) {
          this.show.hides.set(hideKey("brb"), { kind: "brb", by, since: this.wall(), ...(fresh.length ? { hide_ids: fresh.slice(-16) } : {}) });
          changed = true;
        } else merge(e);
      } else if (kind === "off_air" && feed && this.show.feeds.has(feed)) {
        const e = this.show.hides.get(hideKey("off_air", feed));
        if (!e) {
          this.show.hides.set(hideKey("off_air", feed), { kind: "off_air", feed, by, since: this.wall(), ...(fresh.length ? { hide_ids: fresh.slice(-16) } : {}) });
          changed = true;
        } else merge(e);
        this.show.feeds.get(feed)!.want = false;
      } else if (action === "cancel_countdown") changed = true;
    } else if (scope !== "show") {
      const om = this.ownerModels.get(scope);
      if (om && action === "privacy_on" && feed) {
        const f = om.feeds.get(feed);
        if (f && f.privacy !== "on") {
          f.privacy = "on";
          changed = true;
        }
      }
    }
    if (changed) s.dirty = true;
    if (!quiet && !this.replay) this.publish(scope);
  }

  private applyShowMore(scope: Scope, m: OrderMsg, t: number): void {
    const feed = m.feed ?? null;
    if (scope === "show" && this.show) {
      const sm = this.show;
      switch (m.action) {
        case "brb_off":
          sm.hides.delete(hideKey("brb"));
          break;
        case "on_air":
          if (feed) {
            sm.hides.delete(hideKey("off_air", feed));
            const f = sm.feeds.get(feed);
            if (f) f.want = true;
          }
          break;
        case "go_live":
          sm.output = { ...sm.output, state: "live", since: this.wall() };
          break;
        case "end":
          sm.output = { state: "not_live", showing: sm.output.showing, since: this.wall() };
          for (const f of sm.feeds.values()) f.want = false;
          break;
        default:
          break;
      }
    } else if (scope !== "show") {
      const om = this.ownerModels.get(scope);
      if (om && feed) {
        const f = om.feeds.get(feed);
        if (f) {
          if (m.action === "privacy_off") f.privacy = "off";
          else if (m.action === "end_feed") { f.state = "closed"; f.carrier = null; }
          else if (m.action === "move_feed" && m.to && this.book?.devices.has(m.to)) f.carrier = m.to;
        }
      }
    }
    this.scope(scope).dirty = true;
    if (!this.replay) this.publish(scope);
    void t;
  }

  /** Absorb the hides of a stale record or owner state into what we coordinate (9.2). */
  private absorbHides(scope: Scope, m: RecordMsg | OwnerStateMsg): void {
    if (m.type === "record") {
      for (const h of m.hides ?? []) {
        if (h.kind === "privacy") continue;
        this.applyHide("show", h.kind === "brb" ? "brb_on" : "off_air", h.feed ?? null, this.memberKnown(h.by) ? h.by : this.id, true, h.hide_ids?.length ? h.hide_ids : undefined);
      }
    } else {
      for (const f of m.feeds) if (f.privacy === "on") this.applyHide(scope, "privacy_on", f.feed, this.id, true);
    }
    this.touch(scope);
    if (!this.replay) this.publish(scope);
  }

  private memberKnown(member: MemberId): boolean {
    return !!this.record?.members.some((x) => x.member === member);
  }

  /** Recompute membership, feeds and on-air state of the show model from facts; marks it dirty on change. */
  private buildRecord(epoch: number, claimed: Claimed, prevVersion: number): RecordMsg | null {
    const sm = this.show;
    const hb = this.book;
    if (!sm || !hb) return null;
    const t = this.now();
    const s = this.scope("show");
    // owners
    const owners: OwnerEntry[] = [{ owner: this.host, role: "host", state: "joined", ...(hb.label ? { label: hb.label } : {}) }];
    const otherOwners = new Set<OwnerId>([...hb.joined.values()].map((j) => j.owner));
    for (const o of this.record?.owners ?? []) if (o.owner !== this.host) otherOwners.add(o.owner);
    for (const oid of [...otherOwners].sort()) {
      if (sm.dropped.has(oid)) continue;
      const role = hb.ownerRoles.get(oid) ?? (this.record?.owners.find((o) => o.owner === oid)?.role as OwnerEntry["role"]) ?? "guest";
      const removed = hb.removedOwners.has(oid) || !this.grants.has(this.host, oid, "show.view", t, GRANT_MARGIN_MS);
      const label = hb.ownerLabels.get(oid) ?? this.record?.owners.find((o) => o.owner === oid)?.label;
      owners.push({ owner: oid, role: role as OwnerEntry["role"], state: removed ? "removed" : "joined", ...(label ? { label } : {}) });
    }
    const ownerState = new Map(owners.map((o) => [o.owner, o.state]));
    // members
    const members: MemberEntry[] = [];
    for (const d of hb.devices.values()) {
      members.push({ member: d.member, owner: this.host, kind: d.kind, caps: [...(d.caps ?? ["show.view"])], state: hb.left.has(d.member) ? "left" : "joined" });
    }
    const listed = new Set(members.map((x) => x.member));
    const others = new Map<MemberId, MemberEntry>();
    for (const x of this.record?.members ?? []) if (!listed.has(x.member) && !sm.dropped.has(x.member)) others.set(x.member, { ...x });
    for (const j of hb.joined.values()) {
      if (listed.has(j.member) || sm.dropped.has(j.member)) continue;
      const g = this.showGrantFor(j.owner, t);
      others.set(j.member, { member: j.member, owner: j.owner, kind: j.kind, caps: [], state: "joined", grant: g?.msg.grant ?? others.get(j.member)?.grant ?? null });
    }
    for (const x of others.values()) {
      if (x.owner === null) {
        members.push({ ...x, caps: [], state: "joined" });
        continue;
      }
      const os = ownerState.get(x.owner);
      const g = this.showGrantFor(x.owner, t);
      let state: MemberEntry["state"] = hb.left.has(x.member) ? "left" : os === "removed" ? "removed" : x.state === "removed" ? "removed" : "joined";
      if (state === "joined" && !hb.joined.has(x.member)) state = x.state === "joined" ? "left" : x.state;
      const caps: ShowCap[] = state === "joined" && g
        ? (["show.view", "show.hide", "show.mix"] as ShowCap[]).filter((c) => this.grants.liveCaps(this.host, x.owner!, t, GRANT_MARGIN_MS).has(c))
        : (x.caps.filter((c) => state !== "joined" || this.grants.liveCaps(this.host, x.owner!, t, GRANT_MARGIN_MS).has(c)));
      members.push({ member: x.member, owner: x.owner, kind: x.kind, caps, state, grant: g?.msg.grant ?? x.grant ?? null });
    }
    if (this.witness && !members.some((x) => x.member === this.witness!.server)) {
      members.push({ member: this.witness.server, owner: null, kind: "server", caps: [], state: "joined", serves: ["witness", "relay"] });
    }
    const memberState = new Map(members.map((x) => [x.member, x]));
    // feeds: facts from the ingests, decisions from orders, consent from grants
    const facts = new Map((this.media?.ingest() ?? []).map((f) => [f.feed, f]));
    for (const fi of hb.feeds.values()) {
      if (!sm.feeds.has(fi.feed) && (fi.owner === this.host || ownerState.get(fi.owner) === "joined")) {
        sm.feeds.set(fi.feed, {
          feed: fi.feed, owner: fi.owner, carrier: null, state: "open", arriving: "unknown", on_air: false,
          want: fi.owner === this.host, ...(fi.ingest ? { ingest: fi.ingest } : {}), ...(fi.label ? { label: fi.label } : {}),
        });
      }
    }
    const feeds: FeedEntry[] = [];
    for (const f of sm.feeds.values()) {
      const fact = facts.get(f.feed);
      const ostate = ownerState.get(f.owner);
      let state = f.state;
      if (ostate !== "joined") state = "closed";
      let carrier: MemberId | null = fact ? fact.carrier : f.carrier;
      const c = carrier ? memberState.get(carrier) : undefined;
      if (!c || c.state !== "joined" || c.owner !== f.owner) carrier = null;
      if (state === "closed") carrier = null;
      const arriving = state === "closed" ? f.arriving : fact ? fact.arriving : this.media ? "unknown" : f.arriving;
      const consent = f.owner === this.host || this.grants.has(f.owner, this.host, "feed.on_air", t, GRANT_MARGIN_MS);
      const offHide = sm.hides.has(hideKey("off_air", f.feed));
      const onAir = f.want && state === "open" && consent && !offHide && sm.output.state !== "not_live" && (this.media ? arriving === "up" && carrier !== null : true);
      if (!consent && f.owner !== this.host) f.want = f.want && false;
      feeds.push({
        feed: f.feed, owner: f.owner, carrier, state, arriving, on_air: onAir,
        ...(f.ingest ? { ingest: f.ingest } : {}), ...(f.label ? { label: f.label } : {}),
      });
    }
    // hides: drop those whose feed or author is gone from the record
    const feedIds = new Set(feeds.map((f) => f.feed));
    const hides: HideEntry[] = [];
    for (const h of sm.hides.values()) {
      if (h.kind !== "brb" && (!h.feed || !feedIds.has(h.feed))) continue;
      if (h.hide_ids?.length) {
        // witness amendment (A4): actions released since stay out; a hide of released actions only is over
        const ids = h.hide_ids.filter((x) => !this.releasedIds.has(x));
        if (!ids.length) continue;
        hides.push({ ...h, hide_ids: ids, by: memberState.has(h.by) ? h.by : this.id });
        continue;
      }
      hides.push({ ...h, by: memberState.has(h.by) ? h.by : this.id });
    }
    // privacy the owner set is visible to the mixer so it can cut away (it never depends on it)
    for (const [, st] of this.ownerStates) {
      for (const f of st.feeds) {
        if (f.privacy === "on" && feedIds.has(f.feed) && !sm.hides.has(hideKey("privacy", f.feed))) {
          hides.push({ kind: "privacy", feed: f.feed, by: f.carrier && memberState.has(f.carrier) ? f.carrier : this.id, since: this.wall() });
        }
      }
    }
    const brb = hides.some((h) => h.kind === "brb");
    const output: Output = { ...sm.output, showing: sm.output.showing === "unknown" ? "unknown" : brb ? "cover" : "program" };
    const keyGen = hb.keyGen;
    const ingests = this.buildIngests(sm, feeds);
    const lease: Lease = { scope: "show", epoch, holder: this.id, claimed, valid_for_ms: this.validForMs, lock_delay_ms: this.lockDelayMs };
    const released = this.amended ? sm.released.slice(-RELEASED_MAX) : [];
    const body = { output, owners, members, feeds, ingests, hides, keyGen, released };
    const bodyKey = JSON.stringify(body);
    const changed = bodyKey !== this.lastShowBody || s.dirty || s.leads !== epoch;
    this.lastShowBody = bodyKey;
    const version = changed ? Math.max(prevVersion + 1, s.minVersion, 1) : Math.max(prevVersion, s.minVersion, 1);
    s.seq += 1;
    const rec: RecordMsg = {
      ...base("record"), session: this.session, lease, version, seq: s.seq, key_gen: keyGen,
      output, owners, members, feeds, ...(ingests.length ? { ingests } : {}), ...(hides.length ? { hides } : {}),
      ...(released.length ? { released } : {}), ...(sm.reach ? { reach: sm.reach } : {}),
    };
    return rec;
  }

  private lastShowBody = "";
  private lastOwnerBody = new Map<Scope, string>();

  private showGrantFor(owner: OwnerId, t: number): GrantRecord | null {
    for (const g of this.grants.issuedBy(this.host, t, GRANT_MARGIN_MS)) if (g.msg.holder === owner && g.msg.caps.includes("show.view")) return g;
    return null;
  }

  private buildIngests(sm: ShowModel, feeds: FeedEntry[]): IngestEntry[] {
    const out = sm.ingests.map((i) => ({ ...i, ...(i.feeds ? { feeds: [...i.feeds] } : {}) }));
    const byId = new Map(out.map((i) => [i.ingest, i]));
    for (const f of feeds) {
      if (!f.ingest) continue;
      let ing = byId.get(f.ingest);
      if (!ing) {
        ing = { ingest: f.ingest, owner: this.host, protocol: "srt", shared: f.owner !== this.host };
        out.push(ing);
        byId.set(f.ingest, ing);
      }
      if (f.owner !== this.host) ing.shared = true;
      if (ing.shared) {
        ing.feeds = ing.feeds ?? [];
        if (!ing.feeds.includes(f.feed)) ing.feeds.push(f.feed);
      }
    }
    sm.ingests = out;
    return out;
  }

  private buildOwnerState(scope: Scope, epoch: number, claimed: Claimed, prevVersion: number): OwnerStateMsg | null {
    const om = this.ownerModels.get(scope);
    if (!om || !this.book || !this.owner) return null;
    const s = this.scope(scope);
    const feeds = [...om.feeds.values()].map((f) => ({ ...f, carrier: f.state === "closed" ? null : f.carrier }));
    const devices = [...this.book.devices.values()].filter((d) => d.source).map((d) => ({ member: d.member, source: d.source, kind: d.kind }));
    const grants = [...this.book.grants.grants.values()].filter((g) => g.msg.issuer === this.owner && this.grants.live(g, this.now())).map((g) => g.msg.grant);
    const body = JSON.stringify({ feeds, devices, af: this.book.autoFailover, grants });
    const changed = body !== this.lastOwnerBody.get(scope) || s.dirty || s.leads !== epoch;
    this.lastOwnerBody.set(scope, body);
    const version = changed ? Math.max(prevVersion + 1, s.minVersion, 1) : Math.max(prevVersion, s.minVersion, 1);
    s.seq += 1;
    return {
      ...base("owner_state"), session: this.session, owner: this.owner,
      lease: { scope, epoch, holder: this.id, claimed, valid_for_ms: this.validForMs, lock_delay_ms: this.lockDelayMs },
      version, seq: s.seq, feeds, devices, auto_failover: this.book.autoFailover, ...(grants.length ? { grants: [...new Set(grants)].slice(0, 64) } : {}),
    };
  }

  /** Recipients of a scope's state: every joined member (record) or the owner's other devices (owner state). */
  private leaseRecipients(scope: Scope): MemberId[] {
    if (scope === "show") {
      const rec = this.record;
      const hb = this.hostBook();
      return (rec?.members ?? [])
        .filter((x) => x.member !== this.id && x.state === "joined" && x.kind !== "server" && !hb?.left.has(x.member) && !(x.owner && hb?.removedOwners.has(x.owner)))
        .map((x) => x.member);
    }
    return this.ownDevices().filter((d) => d !== this.id && !this.knownLeft.has(d) && !this.hostBook()?.left.has(d) && !this.leftOwnDevice(d));
  }

  private leftOwnDevice(d: MemberId): boolean {
    const x = this.record?.members.find((m) => m.member === d);
    return !!x && x.state === "left";
  }

  private trySendLease(scope: Scope, msg: RecordMsg | OwnerStateMsg): boolean {
    const to = scope === "show" ? this.leaseRecipientsAfter(msg as RecordMsg) : this.leaseRecipients(scope);
    const ok = this.trySend(msg, to, { cls: "state" });
    if (ok) {
      this.scope(scope).dirty = false;
      this.renewAtWitness(scope, msg);
    }
    return ok;
  }

  private leaseRecipientsAfter(rec: RecordMsg): MemberId[] {
    return rec.members
      .filter((x) => x.member !== this.id && x.state === "joined" && x.kind !== "server")
      .map((x) => x.member);
  }

  /** Each send also reaches the witness, sealed (8.3 step 1). */
  private renewAtWitness(scope: Scope, msg: RecordMsg | OwnerStateMsg): void {
    if (!this.witness || this.replay) return;
    const ck = this.claimKeyFor(scope);
    const key = this.sessionKey(this.hostKeyGen());
    if (!ck || !key) return;
    const env = seal(msg, { lookup: this.witness.lookup, scope, epoch: msg.lease.epoch, keyGen: this.hostKeyGen(), to: "all", key }, this.rand);
    const proof = claimProof(ck, this.witness.lookup, scope, msg.lease.epoch, this.id);
    this.trySend(env, [this.witness.server], { cls: "witness", proof });
  }

  private hostKeyGen(): number {
    return this.record?.key_gen ?? this.book?.keyGen ?? 0;
  }

  /**
   * Hides this device accepted as coordinator stay in force in everything it coordinates
   * until someone permitted shows more to it (9.2), also when it coordinates again later.
   */
  private imposeKeptHides(scope: Scope): void {
    const s = this.scope(scope);
    for (const k of s.mustInclude) {
      const { kind, feed } = parseHideKey(k);
      const kh = this.amended ? s.kept.get(k) : undefined;
      const ids = kh && !kh.legacy && kh.ids.size ? [...kh.ids.keys()] : undefined;
      if (scope === "show" && kind !== "privacy") this.applyHide("show", kind === "brb" ? "brb_on" : "off_air", feed, this.id, true, ids);
      else if (scope !== "show" && kind === "privacy" && feed) this.applyHide(scope, "privacy_on", feed, this.id, true);
    }
  }

  /** Send the current state of a scope we coordinate (now, to everyone). */
  publish(scope: Scope): boolean {
    const s = this.scope(scope);
    if (!this.leads(scope) || s.leads === null) return false;
    this.imposeKeptHides(scope);
    if (scope === "show") this.rotateKeyIfNeeded();
    const msg = scope === "show" ? this.buildRecord(s.leads, s.claimed ?? "manual", s.version) : this.buildOwnerState(scope, s.leads, s.claimed ?? "manual", s.version);
    if (!msg) return false;
    return this.trySendLease(scope, msg);
  }

  /** Re-send our current state of a scope to a few members (a straggler, a member saying hello). */
  private publishTo(scope: Scope, to: MemberId[]): void {
    const s = this.scope(scope);
    if (!this.leads(scope) || !s.lastSent) return;
    const fresh = scope === "show" ? this.buildRecord(s.leads!, s.claimed ?? "manual", s.version) : this.buildOwnerState(scope, s.leads!, s.claimed ?? "manual", s.version);
    if (!fresh) return;
    const all = scope === "show" ? this.leaseRecipientsAfter(fresh as RecordMsg) : this.leaseRecipients(scope);
    const targets = [...new Set([...all, ...to.filter((x) => scope !== "show" ? this.book?.devices.has(x) : all.includes(x))])];
    if (this.trySend(fresh, targets, { cls: "state" })) {
      s.dirty = false;
      this.renewAtWitness(scope, fresh);
    }
  }

  private rotateKeyIfNeeded(): void {
    const hb = this.hostBook();
    if (!hb || hb.rotationNeededAbove === null || hb.keyGen > hb.rotationNeededAbove) return;
    hb.keyGen = hb.rotationNeededAbove + 1;
    hb.sessionKeys.set(hb.keyGen, newKey(this.rand));
    this.note(`rotated the session key to generation ${hb.keyGen}`);
    this.onKeyRotated?.(hb.keyGen, hb.sessionKeys.get(hb.keyGen)!);
  }

  /** Hook: hand a new session key to the remaining members over their paired channels. */
  onKeyRotated: ((gen: number, key: Uint8Array) => void) | undefined;

  // ------------------------------------------------------------ the clock

  /** Advance timers: publish, renew, retry, offer takeovers. Call every ~100 ms. */
  tick(): void {
    if (!this.powered || this.replay) return;
    const t = this.now();
    for (const [scope, s] of this.scopes) {
      // transfers
      if (s.transferOut && !s.transferOut.ready && t - s.transferOut.t > s.transferOut.timeoutMs) {
        this.note(`handover of ${scope} to ${s.transferOut.to} got no ready: nothing changed`);
        s.transferOut = null;
      }
      // witness amendment (A1): ask the witness again until it answers; never hand over without it
      if (s.transferOut && s.transferOut.ready && this.witnessed(scope) && !s.transferOut.witness?.granted && this.leads(scope)) this.askWitnessForTransfer(scope);
      if (s.transferIn && !s.transferIn.handed) {
        if (t - s.transferIn.t > (this.witnessed(scope) ? TRANSFER_IN_WAIT_MS : TRANSFER_TIMEOUT_MS + 5000)) s.transferIn = null;
        else if (s.transferIn.readyT === null || t - s.transferIn.readyT >= READY_RETRY_MS) this.maybeReady(scope);
      }
      if (this.leads(scope)) {
        if (s.dirty || s.lastPublishT === null || t - s.lastPublishT >= PUBLISH_INTERVAL_MS) this.publish(scope);
        continue;
      }
      // takeover with a witness and automatic failover on, or after a tap
      if (this.canLead(scope) && (s.claim || this.witness && this.autoFailover(scope))) this.tryTakeover(scope, false);
      else if (this.canLead(scope) && this.taps.some((x) => x.scope === scope && s.rxT !== null && x.t > s.rxT)) this.tryTakeover(scope, true);
    }
    if (this.leads("show")) this.refreshShowFacts();
    this.reassertHides(t);
    this.renewGrants(t);
    this.sendProjections(t);
  }

  /** Republish when facts the mixer sees changed (feeds arriving, grants expiring). */
  private refreshShowFacts(): void {
    const s = this.scope("show");
    if (!this.show || s.leads === null) return;
    const probe = this.buildRecord(s.leads, s.claimed ?? "manual", s.version);
    s.seq -= 1;
    if (probe && probe.version !== s.version) {
      s.dirty = true;
      this.lastShowBody = "";
      this.publish("show");
    }
  }

  /**
   * Hides we hold that the coordinator hasn't shown yet go to it again, until a current
   * record (or owner state) carries them. Nobody gives up on a hide: the interval backs off
   * while no coordinator answers and starts over when a new epoch appears.
   */
  private reassertHides(t: number): void {
    for (const [k, p] of this.pendingHides) {
      const held = this.hides.has(k) || this.sticky.has(k) || !p.passive;
      if (!held) {
        this.pendingHides.delete(k);
        continue;
      }
      if (p.passive) continue;
      if (this.leads(p.scope)) {
        this.applyHide(p.scope, p.action, p.feed, this.id, false, p.ids.size ? p.ids : undefined);
        const sc = this.scope(p.scope);
        if (this.amended) this.keep(sc, k, p.ids, sc.leads);
        else sc.mustInclude.add(k);
        this.pendingHides.delete(k);
        continue;
      }
      const s = this.scope(p.scope);
      const newEpoch = s.epoch !== p.epochSent;
      if (!newEpoch && p.lastT !== null && t - p.lastT < p.interval) continue;
      if (!this.mayOrder(p.action, p.feed, p.scope)) {
        p.passive = true;
        continue;
      }
      const targets = this.orderTargets(p.scope, p.action, p.feed);
      if (!targets.length) continue;
      // witness amendment (A4): a re-send keeps the identity of the action it repeats
      const hideId = this.amended && p.scope === "show" ? [...p.ids].filter((x) => !this.releasedIds.has(x)).pop() : undefined;
      const msg: OrderMsg = {
        ...base("order"), session: this.session, scope: p.scope, epoch: Math.max(1, s.epoch),
        against: p.scope === "show" ? (this.record?.version ?? 0) : (this.ownerStates.get(p.scope)?.version ?? 0),
        action: p.action, ...(p.feed ? { feed: p.feed } : {}), by: this.id, ...(hideId ? { hide_id: hideId } : {}),
      };
      p.interval = newEpoch ? HIDE_REASSERT_MS : Math.min(HIDE_REASSERT_MAX_MS, p.interval * 2);
      p.epochSent = s.epoch;
      p.lastT = t;
      this.trySend(msg, targets);
    }
  }

  /** Re-send live grants this owner issued, renewal + 1, while the holder is in the show. */
  private renewGrants(t: number): void {
    if (!this.book || !this.owner) return;
    const coordinates = this.leads(ownerScope(this.owner)) || (this.isHostDevice() && this.leads("show"));
    if (!coordinates) return;
    for (const g of this.book.grants.grants.values()) {
      if (g.msg.issuer !== this.owner || !this.grants.live(g, t, GRANT_MARGIN_MS)) continue;
      if (t - g.renewedT < GRANT_RENEW_MS) continue;
      const to = this.holderDevices(g.msg.holder);
      if (!to.length) continue;
      const next: GrantMsg = { ...g.msg, renewal: Math.max(g.msg.renewal, this.book.transmittedRenewal.get(g.msg.grant) ?? -1) + 1, issued: g.msg.issued };
      this.trySend(next, to, { cls: "membership" });
    }
  }

  holderDevices(owner: OwnerId): MemberId[] {
    const out = new Set<MemberId>();
    for (const x of this.record?.members ?? []) if (x.owner === owner && x.state === "joined") out.add(x.member);
    for (const j of this.hostBook()?.joined.values() ?? []) if (j.owner === owner && !this.hostBook()!.left.has(j.member)) out.add(j.member);
    return [...out];
  }

  /** Projections: what this owner lets each other owner see, cut down on this side (11.2). */
  private sendProjections(t: number): void {
    if (!this.book || !this.owner || !this.leads(ownerScope(this.owner))) return;
    const best = new Map<OwnerId, GrantRecord>();
    for (const g of this.grants.issuedBy(this.owner, t, GRANT_MARGIN_MS)) {
      if (g.msg.parent !== null || g.msg.level === "none" || g.msg.holder === this.owner) continue;
      const cur = best.get(g.msg.holder);
      if (!cur || levelRank(g.msg.level) > levelRank(cur.msg.level)) best.set(g.msg.holder, g);
    }
    const om = this.ownerModels.get(ownerScope(this.owner));
    for (const [holder, g] of best) {
      if (this.hostBook()?.removedOwners.has(holder)) continue;
      const to = this.holderDevices(holder);
      if (!to.length) continue;
      const feeds = [...(om?.feeds.values() ?? [])];
      const proj = buildProjection({
        session: this.session, from: this.owner, to: holder, grant: g.msg, seq: this.projectionSeq + 1, now: this.wall(),
        feeds: feeds.map((f) => ({ feed: f.feed, state: f.state, privacy: f.privacy, carrier: f.carrier, status: this.media?.carrierStatus(f.carrier ?? this.id, f.feed) ?? null })),
        handover: this.scope(ownerScope(this.owner)).transferOut ? "pending" : "none",
      });
      // what the recipient would act on; timestamps inside snapshots don't count as a change
      const body = JSON.stringify([proj.level, proj.shares_location, proj.location?.mode, proj.location?.area,
        proj.feeds.map((f) => [f.feed, f.state, f.picture, f.worst, f.handover?.state, f.status?.[0]?.findings.map((x) => [x.code, x.status, x.severity])])]);
      const due = t - (this.lastProjectionT.get(holder) ?? -Infinity) >= PROJECTION_INTERVAL_MS;
      if (!due && body === this.lastProjectionBody.get(holder)) continue;
      this.projectionSeq += 1;
      if (this.trySend(proj, to, { cls: "state" })) {
        this.lastProjectionT.set(holder, t);
        this.lastProjectionBody.set(holder, body);
      }
    }
  }

  /** The host side of a join: grant what the invite offered, and list the device from the next record. */
  private afterJoin(m: JoinMsg, inv: InviteMsg): void {
    if (!this.book || !this.owner) return;
    const t = this.now();
    const existing = [...this.grants.grants.values()].find((g) => g.msg.invite === m.invite && g.msg.holder === m.owner && this.grants.live(g, t));
    const anyLive = this.showGrantFor(m.owner, t);
    if (!existing && !anyLive) {
      const to = [m.member];
      this.grant(m.owner, inv.offers.caps, inv.offers.level, inv.offers.location, to, {
        invite: m.invite, ...(inv.offers.ingests ? { ingests: inv.offers.ingests } : {}), ttlMs: 600000,
      });
    }
    if (this.leads("show")) this.touch("show");
  }

  /** Is a queued message still one this member stands by? (Used by networks that delay sends.) */
  stillValid(m: Message, recipient: MemberId | null): boolean {
    if (!this.powered || this.left) return false;
    const hb = this.hostBook();
    const rotating = hb !== null && hb.rotationNeededAbove !== null;
    switch (m.type) {
      case "record":
      case "owner_state": {
        const s = this.scopes.get(m.lease.scope);
        if (!s || s.leads !== m.lease.epoch || s.suspended || s.handedAt !== null) return false;
        if (!s.lastSent || s.lastSent.seq !== m.seq) return false;
        if (recipient && m.type === "record" && this.isRemovedOrLeft(recipient)) return false;
        if (recipient && this.isLeftMember(recipient)) return false;
        if (m.type === "record" && rotating && m.key_gen <= hb!.rotationNeededAbove!) return false;
        return true;
      }
      case "transfer": {
        const s = this.scopes.get(m.scope);
        return !!s && s.leads === m.epoch - 1 && !!s.transferOut && s.transferOut.epoch === m.epoch && !s.transferOut.ready;
      }
      case "ready": {
        const s = this.scopes.get(m.scope);
        return !!s && !!s.transferIn && s.transferIn.epoch === m.epoch && !s.transferIn.handed && s.epoch < m.epoch;
      }
      case "handed": {
        const s = this.scopes.get(m.scope);
        return !!s && s.epoch === m.epoch - 1 && s.handed === m.epoch - 1 && !s.handedTransmitted;
      }
      case "moved": {
        const s = this.scopes.get(m.scope);
        return !!s && s.handedTransmitted;
      }
      case "sealed": {
        const s = this.scopes.get(m.scope);
        if (this.serves.length) return true;
        if (rotating && m.key_gen <= hb!.rotationNeededAbove!) return false;
        return !!s && s.leads === m.epoch && !s.suspended && s.handedAt === null && m.key_gen === this.hostKeyGen();
      }
      case "projection": {
        const g = this.grants.get(m.grant);
        return !!g && g.revokedT === null && this.grants.live(g, this.now(), GRANT_MARGIN_MS / 2);
      }
      case "claim": {
        const s = this.scopes.get(m.scope);
        if (this.amended && m.via === "transfer") {
          const p = s?.transferOut;
          return !!s && !!p && s.leads === m.epoch - 1 && !s.handedAt && p.epoch === m.epoch && p.to === m.member && p.ready && !p.witness?.granted;
        }
        return !!s && !!s.claim && s.claim.epoch === m.epoch && s.epoch < m.epoch;
      }
      case "grant": {
        const g = this.grants.get(m.grant);
        if (!g || g.revokedT !== null) return false;
        return (this.book?.transmittedRenewal.get(m.grant) ?? -1) < m.renewal || m.renewal === 0;
      }
      default:
        return true;
    }
  }

  /** Called by the transport once a message is actually on the wire. */
  onTransmitted(m: Message): void {
    if (m.type === "handed") {
      const s = this.scopes.get(m.scope);
      if (s && s.handed === m.epoch - 1) s.handedTransmitted = true;
    }
    if (m.type === "grant" && this.book) {
      this.book.transmittedRenewal.set(m.grant, Math.max(m.renewal, this.book.transmittedRenewal.get(m.grant) ?? -1));
    }
  }
}

export function classOf(m: Message): MsgClass {
  switch (m.type) {
    case "record":
    case "owner_state":
    case "projection":
      return "state";
    case "invite":
    case "join":
    case "grant":
    case "revoke":
    case "leave":
      return "membership";
    case "claim":
    case "claim_result":
    case "sealed":
      return "witness";
    default:
      return "control";
  }
}

import { claimKey as claimKeyOf, newInviteToken as newInviteTokenFrom, inviteLink as inviteLinkOf } from "./keys.ts";
void lookupFor;

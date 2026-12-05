/**
 * stream-session v0 message types, matching schema/stream-session.v0.schema.json.
 * Every id is a lowercase hex string (session: 32, everything else: 16).
 */

export type SessionId = string;
export type OwnerId = string;
export type MemberId = string;
export type FeedId = string;
export type GrantId = string;
export type InviteId = string;
/** Identity of one hide action (witness amendment A4): 16 hex, made when someone presses the button. */
export type HideId = string;
export type Scope = "show" | `owner:${string}`;

export type DeviceKind = "box" | "phone" | "pc" | "companion" | "hub" | "server" | "other";
export type ShowCap = "show.view" | "show.hide" | "show.mix";
export type Cap = ShowCap | "feed.contribute" | "feed.on_air" | "feed.hide" | "ingest.use" | "grant.attenuate";
export type GrantLevel = "none" | "minimal" | "crew" | "production";
export type Level = Exclude<GrantLevel, "none">;
export type LocationMode = "off" | "area" | "live";
export type Claimed = "start" | "transfer" | "manual" | "witness";
export type Role = "host" | "co_streamer" | "guest" | "helper";
export type PresenceState = "joined" | "left" | "removed";

export const LEVELS: readonly GrantLevel[] = ["none", "minimal", "crew", "production"];
export const LOCATION_MODES: readonly LocationMode[] = ["off", "area", "live"];

export interface Lease {
  scope: Scope;
  epoch: number;
  holder: MemberId;
  claimed: Claimed;
  valid_for_ms: number;
  lock_delay_ms: number;
}

interface Base<T extends string> {
  format: "stream-session";
  v: 0;
  type: T;
  generated?: string;
}

export interface Output {
  state: "live" | "not_live" | "unknown";
  showing: "program" | "cover" | "unknown";
  since: string | null;
}

export interface OwnerEntry {
  owner: OwnerId;
  role: Role;
  state: PresenceState;
  label?: string;
}

export interface MemberEntry {
  member: MemberId;
  owner: OwnerId | null;
  kind: DeviceKind;
  caps: ShowCap[];
  state: PresenceState;
  grant?: GrantId | null;
  serves?: ("witness" | "relay")[];
  heard_ms_ago?: number;
}

export interface FeedEntry {
  feed: FeedId;
  owner: OwnerId;
  carrier: MemberId | null;
  state: "open" | "closed";
  arriving: "up" | "down" | "unknown";
  on_air: boolean;
  ingest?: string;
  label?: string;
}

export interface IngestEntry {
  ingest: string;
  owner: OwnerId;
  protocol: "srt" | "srtla" | "rtmp" | "whip" | "rist" | "other";
  shared: boolean;
  feeds?: FeedId[];
}

export type HideKind = "brb" | "privacy" | "off_air";

export interface HideEntry {
  kind: HideKind;
  feed?: FeedId;
  by: MemberId;
  since: string;
  /** Witness amendment (A4): the hide actions this entry stands for. */
  hide_ids?: HideId[];
}

export interface Reach {
  via: "lan" | "server";
  service?: string;
  url?: string;
}

export interface RecordMsg extends Base<"record"> {
  session: SessionId;
  previous?: SessionId | null;
  lease: Lease;
  version: number;
  seq: number;
  key_gen: number;
  output: Output;
  owners: OwnerEntry[];
  members: MemberEntry[];
  feeds: FeedEntry[];
  ingests?: IngestEntry[];
  hides?: HideEntry[];
  /** Witness amendment (A4): hide actions a show-more released, most recent last (at most 64). */
  released?: HideId[];
  reach?: Reach[];
}

export interface OwnerStateMsg extends Base<"owner_state"> {
  session: SessionId;
  owner: OwnerId;
  lease: Lease;
  version: number;
  seq: number;
  feeds: { feed: FeedId; carrier: MemberId | null; state: "open" | "closed"; privacy: "on" | "off" }[];
  devices: { member: MemberId; source: string; kind: DeviceKind }[];
  auto_failover: boolean;
  grants?: GrantId[];
}

export interface Offer {
  caps: Cap[];
  level: GrantLevel;
  location: LocationMode;
  ingests?: string[];
}

export interface InviteMsg extends Base<"invite"> {
  session: SessionId;
  invite: InviteId;
  issuer: OwnerId;
  role: Exclude<Role, "host">;
  offers: Offer;
  uses: number;
  ttl_ms: number;
  issued: string;
  label?: string;
}

export interface JoinMsg extends Base<"join"> {
  session: SessionId;
  invite: InviteId;
  proof: string;
  owner: OwnerId;
  member: MemberId;
  kind: DeviceKind;
  label?: string;
}

export interface GrantMsg extends Base<"grant"> {
  session: SessionId;
  grant: GrantId;
  invite: InviteId | null;
  parent: GrantId | null;
  issuer: OwnerId;
  holder: OwnerId;
  caps: Cap[];
  level: GrantLevel;
  location: LocationMode;
  ingests?: string[];
  ttl_ms: number;
  issued: string;
  renewal: number;
  state: "active" | "revoked" | "expired";
}

export interface RevokeMsg extends Base<"revoke"> {
  session: SessionId;
  grant: GrantId;
  by: MemberId;
  reason: "removed" | "left" | "expired";
}

export interface LeaveMsg extends Base<"leave"> {
  session: SessionId;
  member: MemberId;
}

export interface HelloMsg extends Base<"hello"> {
  session: SessionId;
  member: MemberId;
  known: { scope: Scope; epoch: number }[];
}

export interface UnknownMemberMsg extends Base<"unknown_member"> {
  session: SessionId;
  member: MemberId;
}

export interface TransferMsg extends Base<"transfer"> {
  session: SessionId;
  scope: Scope;
  epoch: number;
  from: MemberId;
  to: MemberId;
  timeout_ms?: number;
}

export interface ReadyMsg extends Base<"ready"> {
  session: SessionId;
  scope: Scope;
  epoch: number;
  member: MemberId;
}

export interface HandedMsg extends Base<"handed"> {
  session: SessionId;
  scope: Scope;
  epoch: number;
  from: MemberId;
  to: MemberId;
}

export interface MovedMsg extends Base<"moved"> {
  session: SessionId;
  scope: Scope;
  epoch: number;
  holder: MemberId;
}

export interface ClaimMsg extends Base<"claim"> {
  lookup: string;
  scope: Scope;
  epoch: number;
  member: MemberId;
  proof: string;
  /** Witness amendment (A1): `transfer` when the current holder asks the witness to move the lease to `member`. */
  via?: "witness" | "transfer";
  /** With `via: "transfer"`: the holder handing over (the sender). */
  from?: MemberId;
}

/** Witness amendment (A3): why a witness answered a claim the way it did. */
export type ClaimReason = "granted" | "lease_live" | "behind" | "skipped" | "not_holder" | "bad_proof" | "unregistered";

export interface ClaimResultMsg extends Base<"claim_result"> {
  lookup: string;
  scope: Scope;
  epoch: number;
  holder: MemberId;
  result: "granted" | "refused";
  retry_after_ms?: number;
  reason?: ClaimReason;
}

export type OrderAction =
  | "brb_on" | "brb_off" | "off_air" | "on_air" | "privacy_on" | "privacy_off"
  | "cancel_countdown" | "go_live" | "move_feed" | "end_feed" | "end";

export interface OrderMsg extends Base<"order"> {
  session: SessionId;
  scope: Scope;
  epoch: number;
  against: number;
  action: OrderAction;
  feed?: FeedId;
  to?: MemberId;
  by: MemberId;
  /** Witness amendment (A4): identity of the hide action (brb_on, off_air); re-sends keep it. */
  hide_id?: HideId;
}

export interface StatusSnapshot {
  format: "stream-status";
  v: 0;
  source: { id: MemberId; boot?: string; seq?: number };
  generated?: string;
  valid_for_ms?: number;
  live?: { state: string; since?: string };
  findings: StatusFinding[];
  checked: StatusChecked[];
  session_id?: SessionId;
}

export interface StatusFinding {
  code: string;
  subject: { kind: string; id: string; label?: string };
  status: string;
  severity: "info" | "warning" | "critical";
  confidence?: string;
  since?: string;
  still_live?: boolean;
  evidence?: { key: string; value: number | string; unit?: string; window_ms?: number }[];
}

export interface StatusChecked {
  subject: { kind: string; id: string; label?: string };
  state: string;
  as_of: string;
}

export type Worst = "none" | "info" | "warning" | "critical" | "unknown";

export interface ProjectedFeed {
  feed: FeedId;
  state: "up" | "down" | "unknown";
  picture: "camera" | "covered" | "unknown";
  worst: Worst;
  status?: StatusSnapshot[];
  carrier_kind?: DeviceKind;
  handover?: { state: "none" | "pending" | "gap"; expected_gap_ms?: number };
  ingest?: string;
  media?: { codec?: "h264" | "hevc" | "av1" | "other"; width?: number; height?: number; fps?: number; bitrate_bps?: number };
}

export interface ProjectedLocation {
  mode: "area" | "live";
  area?: string;
  lat?: number;
  lon?: number;
  accuracy_m?: number;
  as_of: string;
}

export interface ProjectionMsg extends Base<"projection"> {
  session: SessionId;
  from: OwnerId;
  to: OwnerId;
  grant: GrantId;
  level: Level;
  shares_location: LocationMode;
  seq: number;
  valid_for_ms: number;
  feeds: ProjectedFeed[];
  location?: ProjectedLocation;
}

export interface SealedMsg {
  format: "stream-session";
  v: 0;
  type: "sealed";
  lookup: string;
  scope: Scope;
  epoch: number;
  key_gen: number;
  to: "all" | GrantId;
  alg: "chacha20-poly1305";
  nonce: string;
  ct: string;
}

export type Message =
  | RecordMsg | OwnerStateMsg | InviteMsg | JoinMsg | GrantMsg | RevokeMsg | LeaveMsg
  | HelloMsg | UnknownMemberMsg | TransferMsg | ReadyMsg | HandedMsg | MovedMsg
  | ClaimMsg | ClaimResultMsg | OrderMsg | ProjectionMsg | SealedMsg;

export type MessageType = Message["type"];
export type MessageOf<T extends MessageType> = Extract<Message, { type: T }>;

export const HIDE_ACTIONS: ReadonlySet<OrderAction> = new Set(["brb_on", "off_air", "privacy_on", "cancel_countdown"]);
export const SHOW_ACTIONS: ReadonlySet<OrderAction> = new Set(["brb_on", "brb_off", "off_air", "on_air", "cancel_countdown", "go_live", "end"]);
export const OWNER_ACTIONS: ReadonlySet<OrderAction> = new Set(["privacy_on", "privacy_off", "move_feed", "end_feed"]);
/** Show-more action -> the hide kind it releases. */
export const RELEASES: Readonly<Partial<Record<OrderAction, HideKind>>> = { brb_off: "brb", on_air: "off_air", privacy_off: "privacy" };
/** Hide action -> the hide kind it sets. `cancel_countdown` hides but leaves no hide entry. */
export const HIDE_KIND: Readonly<Partial<Record<OrderAction, HideKind>>> = { brb_on: "brb", off_air: "off_air", privacy_on: "privacy" };

export function base<T extends string>(type: T): { format: "stream-session"; v: 0; type: T } {
  return { format: "stream-session", v: 0, type };
}

export function levelRank(level: GrantLevel): number {
  return LEVELS.indexOf(level);
}

export function locationRank(mode: LocationMode): number {
  return LOCATION_MODES.indexOf(mode);
}

export function scopeOwner(scope: Scope): OwnerId | null {
  return scope === "show" ? null : scope.slice("owner:".length);
}

export function ownerScope(owner: OwnerId): Scope {
  return `owner:${owner}`;
}

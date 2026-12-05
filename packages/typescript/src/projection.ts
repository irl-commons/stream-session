/**
 * Projections (spec 11): what one owner lets another owner see, cut down on the owner's side.
 *
 * The builder works as a whitelist. It starts from nothing and copies in exactly the
 * fields the grant's level allows, so a field it doesn't know about (a Wi-Fi name, an
 * install id, coordinates) can never leak by being forgotten.
 */
import type {
  DeviceKind, FeedId, GrantMsg, LocationMode, MemberId, OwnerId, ProjectedFeed, ProjectedLocation, ProjectionMsg,
  SessionId, StatusFinding, StatusSnapshot, Worst, Level,
} from "./types.ts";
import { base, levelRank, locationRank } from "./types.ts";

/** Everything a carrier knows about its own feed. Private: it never leaves the owner as is. */
export interface CarrierStatus {
  state: "up" | "down" | "unknown";
  /** The carrier's own picture: the camera, or the owner's cover (privacy, BRB card). */
  picture: "camera" | "covered" | "unknown";
  /** The carrier's install id (stream-status source.id on its own network). Never crosses owners. */
  installId: string;
  boot?: string;
  statusSeq?: number;
  kind: DeviceKind;
  findings: StatusFinding[];
  checked: { subject: { kind: string; id: string; label?: string }; state: string; as_of: string }[];
  live?: { state: string; since?: string };
  generated?: string;
  ingest?: string;
  media?: ProjectedFeed["media"];
  expectedGapMs?: number;
  /** Where the carrier is. Coordinates and the place name are private until location is granted. */
  location?: { area?: string; lat?: number; lon?: number; accuracy_m?: number; as_of: string };
}

export interface ProjectionFeedInput {
  feed: FeedId;
  state: "open" | "closed";
  privacy: "on" | "off";
  carrier: MemberId | null;
  status: CarrierStatus | null;
}

export interface ProjectionInput {
  session: SessionId;
  from: OwnerId;
  to: OwnerId;
  grant: GrantMsg;
  seq: number;
  now: string;
  feeds: ProjectionFeedInput[];
  handover: "none" | "pending" | "gap";
  validForMs?: number;
  /** Share less than the grant allows (the owner's own choice for this show). */
  level?: Level;
  location?: LocationMode;
}

const SEVERITY: Record<string, number> = { info: 1, warning: 2, critical: 3 };

function worstOf(findings: StatusFinding[], state: CarrierStatus["state"] | null): Worst {
  if (state === null || state === "unknown") return "unknown";
  let w = 0;
  for (const f of findings) if (f.status === "active") w = Math.max(w, SEVERITY[f.severity] ?? 0);
  return w === 3 ? "critical" : w === 2 ? "warning" : w === 1 ? "info" : "none";
}

/** A stream-status snapshot fit to cross owners: member id as source, this session, no labels. */
function crossOwnerSnapshot(session: SessionId, carrier: MemberId, s: CarrierStatus, withChecked: boolean): StatusSnapshot {
  const snap: StatusSnapshot = {
    format: "stream-status",
    v: 0,
    source: { id: carrier, ...(s.boot ? { boot: s.boot } : {}), ...(s.statusSeq !== undefined ? { seq: s.statusSeq } : {}) },
    ...(s.generated ? { generated: s.generated } : {}),
    valid_for_ms: 12000,
    ...(s.live ? { live: { state: s.live.state, ...(s.live.since ? { since: s.live.since } : {}) } } : {}),
    findings: s.findings.map((f) => ({
      code: f.code,
      subject: { kind: f.subject.kind, id: f.subject.id },
      status: f.status,
      severity: f.severity,
      ...(f.confidence ? { confidence: f.confidence } : {}),
      ...(f.since ? { since: f.since } : {}),
      ...(f.still_live !== undefined ? { still_live: f.still_live } : {}),
      ...(f.evidence ? { evidence: f.evidence.map((e) => ({ key: e.key, value: e.value, ...(e.unit ? { unit: e.unit } : {}), ...(e.window_ms !== undefined ? { window_ms: e.window_ms } : {}) })) } : {}),
    })),
    checked: withChecked ? s.checked.map((c) => ({ subject: { kind: c.subject.kind, id: c.subject.id }, state: c.state, as_of: c.as_of })) : [],
    session_id: session,
  };
  return snap;
}

function minLevel(a: Level, b: Level): Level {
  return levelRank(a) <= levelRank(b) ? a : b;
}

function minLocation(a: LocationMode, b: LocationMode): LocationMode {
  return locationRank(a) <= locationRank(b) ? a : b;
}

/** Build the projection for one recipient owner at its grant's level (or lower). */
export function buildProjection(p: ProjectionInput): ProjectionMsg {
  if (p.grant.level === "none") throw new Error("a grant at level none gets no projection");
  const level: Level = minLevel(p.level ?? (p.grant.level as Level), p.grant.level as Level);
  const share: LocationMode = minLocation(p.location ?? p.grant.location, p.grant.location);
  const rank = levelRank(level);
  const feeds: ProjectedFeed[] = [];
  let located: CarrierStatus["location"] | undefined;
  for (const f of p.feeds) {
    const s = f.status;
    const covered = f.privacy === "on";
    const state: ProjectedFeed["state"] = f.state === "closed" ? "down" : s ? s.state : "unknown";
    const picture: ProjectedFeed["picture"] = covered ? "covered" : s ? s.picture : "unknown";
    const out: ProjectedFeed = { feed: f.feed, state, picture, worst: worstOf(s?.findings ?? [], s ? state : null) };
    if (s && f.carrier && rank >= levelRank("crew")) out.status = [crossOwnerSnapshot(p.session, f.carrier, s, rank >= levelRank("production"))];
    if (s && rank >= levelRank("production")) {
      out.carrier_kind = s.kind;
      out.handover = p.handover === "none" ? { state: "none" } : { state: p.handover, ...(s.expectedGapMs !== undefined ? { expected_gap_ms: s.expectedGapMs } : {}) };
      if (s.ingest) out.ingest = s.ingest;
      if (s.media) out.media = { ...s.media };
    }
    if (s?.location && !located) located = s.location;
    feeds.push(out);
  }
  const msg: ProjectionMsg = {
    ...base("projection"), session: p.session, from: p.from, to: p.to, grant: p.grant.grant, level,
    shares_location: share, seq: p.seq, valid_for_ms: p.validForMs ?? 12000, feeds,
  };
  if (share !== "off" && located) {
    const loc: ProjectedLocation | null = share === "area"
      ? (located.area ? { mode: "area", area: located.area, as_of: located.as_of } : null)
      : (located.lat !== undefined && located.lon !== undefined
        ? { mode: "live", lat: located.lat, lon: located.lon, ...(located.accuracy_m !== undefined ? { accuracy_m: located.accuracy_m } : {}), as_of: located.as_of }
        : null);
    if (loc) msg.location = loc;
  }
  return msg;
}

/** Field names that must never appear in a projection at the given level and location mode. */
export function forbiddenPaths(msg: ProjectionMsg): string[] {
  const bad: string[] = [];
  const rank = levelRank(msg.level);
  msg.feeds.forEach((f, i) => {
    if (rank < levelRank("crew") && f.status) bad.push(`feeds/${i}/status`);
    if (rank < levelRank("production")) {
      for (const k of ["carrier_kind", "handover", "ingest", "media"] as const) if (f[k] !== undefined) bad.push(`feeds/${i}/${k}`);
      for (const [j, s] of (f.status ?? []).entries()) if (s.checked.length) bad.push(`feeds/${i}/status/${j}/checked`);
    }
  });
  if (msg.shares_location === "off" && msg.location) bad.push("location");
  if (msg.location && msg.location.mode === "area" && (msg.location.lat !== undefined || msg.location.lon !== undefined)) bad.push("location/lat");
  return bad;
}

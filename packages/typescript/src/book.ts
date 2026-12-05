/**
 * Grants, invites and the per-owner book.
 *
 * Within one owner, devices trust each other through their own pairing (spec 10.1).
 * The OwnerBook models what an owner's app keeps in sync over that pairing: the
 * invites it issued (with their tokens), the grants it issued, its devices'
 * stream-status source ids, its scope secrets, and the session keys it was handed.
 * Nothing in the book ever travels in a stream-session message.
 */
import type { Cap, GrantId, GrantMsg, InviteMsg, MemberId, OwnerId, DeviceKind, Scope } from "./types.ts";
import { levelRank, locationRank } from "./types.ts";

export interface GrantRecord {
  msg: GrantMsg;
  /** Local monotonic time the latest copy was sent or received. */
  renewedT: number;
  revokedT: number | null;
}

export interface InviteRecord {
  msg: InviteMsg;
  token: string;
  t: number;
  used: number;
  owners: OwnerId[];
}

export interface OwnedDevice {
  member: MemberId;
  kind: DeviceKind;
  source: string;
  /** Show rights the host gave this device when pairing (host devices only). */
  caps?: ("show.view" | "show.hide" | "show.mix")[];
  label?: string;
}

/** A set of grants as one party knows them, with the liveness rules of spec 10.4/10.5. */
export class GrantSet {
  readonly grants = new Map<GrantId, GrantRecord>();

  put(msg: GrantMsg, t: number): void {
    const old = this.grants.get(msg.grant);
    if (old && old.msg.renewal > msg.renewal) return;
    this.grants.set(msg.grant, { msg, renewedT: t, revokedT: old?.revokedT ?? null });
  }

  get(id: GrantId): GrantRecord | undefined {
    return this.grants.get(id);
  }

  /** Revoke a grant and, transitively, every child we know of. Returns the revoked ids. */
  revoke(id: GrantId, t: number): GrantId[] {
    const out: GrantId[] = [];
    const todo = [id];
    while (todo.length) {
      const gid = todo.pop()!;
      const g = this.grants.get(gid);
      if (!g || g.revokedT !== null) continue;
      g.revokedT = t;
      out.push(gid);
      for (const [k, v] of this.grants) if (v.msg.parent === gid) todo.push(k);
    }
    return out;
  }

  /**
   * Live: not revoked, renewed within its ttl, and so is every parent we know.
   * `marginMs` makes a grant count as expired that much early (clock-rate slack).
   * An unknown parent counts as live when `trustUnknownParents`, else as dead.
   */
  live(g: GrantRecord, t: number, marginMs = 0, trustUnknownParents = false): boolean {
    let cur: GrantRecord | undefined = g;
    while (cur) {
      if (cur.revokedT !== null || t - cur.renewedT > cur.msg.ttl_ms - marginMs) return false;
      if (!cur.msg.parent) return true;
      const parent: GrantRecord | undefined = this.grants.get(cur.msg.parent);
      if (!parent) return trustUnknownParents;
      cur = parent;
    }
    return true;
  }

  rootIssuer(g: GrantRecord): OwnerId | null {
    let cur: GrantRecord | undefined = g;
    for (let i = 0; cur && i < 32; i++) {
      if (!cur.msg.parent) return cur.msg.issuer;
      cur = this.grants.get(cur.msg.parent);
    }
    return null;
  }

  /** Caps `holder` has over `about`'s things, through direct or passed-on grants. */
  liveCaps(about: OwnerId, holder: OwnerId, t: number, marginMs = 0): Set<Cap> {
    const caps = new Set<Cap>();
    for (const g of this.grants.values()) {
      if (g.msg.holder === holder && this.rootIssuer(g) === about && this.live(g, t, marginMs)) for (const c of g.msg.caps) caps.add(c);
    }
    return caps;
  }

  has(about: OwnerId, holder: OwnerId, cap: Cap, t: number, marginMs = 0): boolean {
    return this.liveCaps(about, holder, t, marginMs).has(cap);
  }

  /** Did `about` ever give `holder` this cap (live or not)? */
  everHad(about: OwnerId, holder: OwnerId, cap: Cap): boolean {
    for (const g of this.grants.values()) if (g.msg.issuer === about && g.msg.holder === holder && g.msg.caps.includes(cap)) return true;
    return false;
  }

  /** Live root grants issued by `issuer`, newest first. */
  issuedBy(issuer: OwnerId, t: number, marginMs = 0): GrantRecord[] {
    return [...this.grants.values()]
      .filter((g) => g.msg.issuer === issuer && this.live(g, t, marginMs))
      .sort((a, b) => b.renewedT - a.renewedT);
  }
}

/** child within parent: caps, level, location, ingests and ttl all at most the parent's (10.4, 10.5). */
export function within(child: { caps: Cap[]; level: GrantMsg["level"]; location: GrantMsg["location"]; ingests?: string[]; ttl_ms: number },
  parent: { caps: Cap[]; level: GrantMsg["level"]; location: GrantMsg["location"]; ingests?: string[]; ttl_ms: number }): boolean {
  const pc = new Set(parent.caps);
  const pi = new Set(parent.ingests ?? []);
  return child.caps.every((c) => pc.has(c))
    && levelRank(child.level) <= levelRank(parent.level)
    && locationRank(child.location) <= locationRank(parent.location)
    && (child.ingests ?? []).every((i) => pi.has(i))
    && child.ttl_ms <= parent.ttl_ms;
}

export interface JoinedMember {
  member: MemberId;
  owner: OwnerId;
  kind: DeviceKind;
  invite: string;
  label?: string;
}

export interface FeedInfo {
  feed: string;
  owner: OwnerId;
  ingest?: string;
  label?: string;
}

export class OwnerBook {
  readonly owner: OwnerId;
  readonly devices = new Map<MemberId, OwnedDevice>();
  readonly invites = new Map<string, InviteRecord>();
  /** Every grant this owner's devices know: issued by the owner or received (shared over pairing). */
  readonly grants = new GrantSet();
  /** Membership the host's devices keep in sync (host book only). */
  readonly joined = new Map<MemberId, JoinedMember>();
  readonly left = new Set<MemberId>();
  readonly removedOwners = new Set<OwnerId>();
  readonly ownerRoles = new Map<OwnerId, "co_streamer" | "guest" | "helper">();
  readonly ownerLabels = new Map<OwnerId, string>();
  /** Feeds this owner contributes, or (host book) every feed the show's ingests carry. */
  readonly feeds = new Map<string, FeedInfo>();
  /** Session keys by generation (handed out over paired channels, 14.1). */
  readonly sessionKeys = new Map<number, Uint8Array>();
  keyGen = 0;
  /** Set when someone left or was removed: the next record must use a newer key generation. */
  rotationNeededAbove: number | null = null;
  /** Highest renewal counter already put on the wire, per grant. */
  readonly transmittedRenewal = new Map<GrantId, number>();
  /** Scope secrets for claim keys (14.1): "show" (host, show.mix devices only) and owner:<id>. */
  readonly scopeSecrets = new Map<Scope, Uint8Array>();
  /** Grant keys (14.3), for grants this owner issued or holds. */
  readonly grantKeys = new Map<GrantId, Uint8Array>();
  autoFailover = false;
  label: string | undefined;
  /** Joins already counted against their invite (a join reaches several devices of the issuer). */
  readonly seenJoins = new Set<string>();

  constructor(owner: OwnerId, label?: string) {
    this.owner = owner;
    this.label = label;
  }

  addDevice(d: OwnedDevice): void {
    this.devices.set(d.member, d);
  }
}

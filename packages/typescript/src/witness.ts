/**
 * The witness of a coordination server (spec 8.3, 13): lease state per scope, and a
 * compare-and-set that grants the next epoch to exactly one claimant.
 *
 * It knows lookup keys, scopes, epochs, timings, member ids and claim keys. It never
 * sees a session id, a record or anything in the clear. Both the HTTP server and the
 * in-process server member of the simulations use this same core.
 *
 * Two protocol levels:
 *
 * - `v0` (draft 1): the witness learns epochs from renewals and grants claimed epochs.
 *   A planned handover never reaches it, so it can fall behind (finding 1) and grant an
 *   epoch a transfer already took (finding 2).
 * - `v0.1` (witness amendment): the witness is the one place every epoch after `start`
 *   is decided. A registration starts the lease at epoch 1; a planned handover asks it to
 *   move the lease (`claim` with `via: "transfer"`) before `handed`; a claim gets a typed
 *   answer (`reason`), and a repeated claim from the member already granted is granted
 *   again, so a lost answer can be asked for again.
 */
import { verifyClaimProof } from "./keys.ts";
import type { ClaimReason, MemberId, Scope } from "./types.ts";

export type WitnessProtocol = "v0" | "v0.1";

export interface Registration {
  claimKey: Uint8Array;
  validForMs: number;
  lockDelayMs: number;
}

export interface WitnessLease {
  epoch: number;
  holder: MemberId;
  renewedT: number;
}

/**
 * What `claim_result` reports: the lease as the witness holds it after the compare-and-set.
 * Granted: the claimed epoch and the claimant. Refused: the witness's current epoch and
 * holder (the claimed epoch and claimant when it holds no lease yet), so a claimant can tell
 * a witness that is behind it from one that already knows a newer epoch.
 */
export interface ClaimDecision {
  result: "granted" | "refused";
  holder: MemberId;
  epoch: number;
  retryAfterMs?: number;
  /** The typed reason on the wire (witness amendment A3). */
  reason: ClaimReason;
  /** The witness's own, finer account (logs and tests). */
  detail: "granted" | "granted_again" | "transfer" | "bad_proof" | "unregistered" | "already_granted" | "not_next_epoch" | "lease_still_valid" | "not_holder";
  /** A transfer grant (the current holder moved the lease), not a takeover. */
  transfer?: boolean;
}

export interface ClaimRequest {
  lookup: string;
  scope: Scope;
  epoch: number;
  member: MemberId;
  proof: string | undefined;
  /** Witness amendment: the current holder asks to move the lease to `member`. */
  via?: "witness" | "transfer";
  from?: MemberId;
}

const key = (lookup: string, scope: Scope) => `${lookup}|${scope}`;

export class Witness {
  readonly registrations = new Map<string, Registration>();
  readonly leases = new Map<string, WitnessLease>();
  /** The one holder granted per (lookup, scope, epoch). */
  readonly granted = new Map<string, MemberId>();
  /** Accept unproven claims and renewals (re-enacting recorded traces only). */
  trustProofs = false;
  defaults = { validForMs: 15000, lockDelayMs: 10000 };
  protocol: WitnessProtocol = "v0.1";

  constructor(protocol: WitnessProtocol = "v0.1") {
    this.protocol = protocol;
  }

  get amended(): boolean {
    return this.protocol !== "v0";
  }

  /**
   * The first holder registers a scope: its claim key and lease timings. Same key again is fine.
   * Witness amendment: with `holder`, the registration is the first renewal of `epoch` (1 by
   * default), so the witness never holds a registered scope without a lease to time out.
   */
  register(lookup: string, scope: Scope, reg: Registration, start?: { holder: MemberId; epoch?: number; now: number }): "registered" | "unchanged" | "conflict" {
    const k = key(lookup, scope);
    const old = this.registrations.get(k);
    if (old) {
      if (old.claimKey.length !== reg.claimKey.length || old.claimKey.some((b, i) => b !== reg.claimKey[i])) return "conflict";
      this.registrations.set(k, reg);
      return "unchanged";
    }
    this.registrations.set(k, reg);
    if (start && this.amended && !this.leases.has(k)) {
      const epoch = start.epoch ?? 1;
      this.leases.set(k, { epoch, holder: start.holder, renewedT: start.now });
      this.granted.set(`${k}|${epoch}`, start.holder);
    }
    return "registered";
  }

  timings(lookup: string, scope: Scope): { validForMs: number; lockDelayMs: number } {
    return this.registrations.get(key(lookup, scope)) ?? this.defaults;
  }

  lease(lookup: string, scope: Scope): WitnessLease | undefined {
    return this.leases.get(key(lookup, scope));
  }

  private proofOk(lookup: string, scope: Scope, epoch: number, member: MemberId, proof: string | undefined): boolean {
    if (this.trustProofs) return true;
    const reg = this.registrations.get(key(lookup, scope));
    return !!reg && !!proof && verifyClaimProof(reg.claimKey, lookup, scope, epoch, member, proof);
  }

  /**
   * A coordinator's send reached us (sealed, with its claim proof): a renewal. A higher epoch
   * than ours means the scope moved without us (a v0 handover): we catch up. The same epoch from
   * the same holder renews; anything else is old news and changes nothing.
   */
  renew(lookup: string, scope: Scope, epoch: number, member: MemberId, proof: string | undefined, now: number): boolean {
    if (!this.proofOk(lookup, scope, epoch, member, proof)) return false;
    const k = key(lookup, scope);
    const w = this.leases.get(k);
    if (!w || w.epoch < epoch) {
      this.leases.set(k, { epoch, holder: member, renewedT: now });
      return true;
    }
    if (w.epoch === epoch && w.holder === member) {
      w.renewedT = now;
      return true;
    }
    return false;
  }

  /** Compare and set: the first valid claim for epoch n+1 after the lease and lock-delay ran out wins. */
  claim(lookup: string, scope: Scope, epoch: number, member: MemberId, proof: string | undefined, now: number, opts: { via?: "witness" | "transfer"; from?: MemberId } = {}): ClaimDecision {
    const d = this.decide(lookup, scope, epoch, member, proof, now, opts);
    if (d.result === "granted") this.commitGrant(lookup, scope, epoch, member, now);
    return d;
  }

  /** The decision `claim` would make, without making it. */
  decide(lookup: string, scope: Scope, epoch: number, member: MemberId, proof: string | undefined, now: number, opts: { via?: "witness" | "transfer"; from?: MemberId } = {}): ClaimDecision {
    return this.amended ? this.decideAmended(lookup, scope, epoch, member, proof, now, opts) : this.decideV0(lookup, scope, epoch, member, proof, now);
  }

  private decideV0(lookup: string, scope: Scope, epoch: number, member: MemberId, proof: string | undefined, now: number): ClaimDecision {
    const k = key(lookup, scope);
    const w = this.leases.get(k);
    const held = { holder: w?.holder ?? member, epoch: w?.epoch ?? epoch };
    if (!this.trustProofs && !this.registrations.has(k)) return { result: "refused", ...held, reason: "unregistered", detail: "unregistered" };
    if (!this.proofOk(lookup, scope, epoch, member, proof)) return { result: "refused", ...held, reason: "bad_proof", detail: "bad_proof" };
    if (this.granted.has(`${k}|${epoch}`)) return { result: "refused", ...held, reason: "behind", detail: "already_granted" };
    if (w) {
      if (epoch !== w.epoch + 1) return { result: "refused", ...held, reason: epoch <= w.epoch ? "behind" : "skipped", detail: "not_next_epoch" };
      const { validForMs, lockDelayMs } = this.timings(lookup, scope);
      const wait = validForMs + lockDelayMs;
      if (now - w.renewedT < wait) return { result: "refused", ...held, retryAfterMs: wait - (now - w.renewedT), reason: "lease_live", detail: "lease_still_valid" };
    }
    return { result: "granted", holder: member, epoch, reason: "granted", detail: "granted" };
  }

  /**
   * Witness amendment (A1, A3). Checks in order, each with its typed reason:
   * registered, proof, a repeat of our own grant (granted again), an epoch we already hold or
   * passed (`behind`), an epoch past the next one (`skipped`), then for a transfer: the sender
   * must hold our lease (`not_holder`), no wait; for a takeover: the lease and lock-delay must
   * have run out here (`lease_live` with `retry_after_ms`).
   */
  private decideAmended(lookup: string, scope: Scope, epoch: number, member: MemberId, proof: string | undefined, now: number, opts: { via?: "witness" | "transfer"; from?: MemberId }): ClaimDecision {
    const k = key(lookup, scope);
    const w = this.leases.get(k);
    const held = { holder: w?.holder ?? member, epoch: w?.epoch ?? epoch };
    const transfer = opts.via === "transfer";
    if (!this.trustProofs && !this.registrations.has(k)) return { result: "refused", ...held, reason: "unregistered", detail: "unregistered" };
    if (!this.proofOk(lookup, scope, epoch, member, proof)) return { result: "refused", ...held, reason: "bad_proof", detail: "bad_proof" };
    const prior = this.granted.get(`${k}|${epoch}`);
    if (prior === member && (!w || w.epoch === epoch)) {
      // our own answer got lost: say it again (idempotent), the lease is unchanged
      return { result: "granted", holder: member, epoch, reason: "granted", detail: "granted_again", ...(transfer ? { transfer } : {}) };
    }
    const { validForMs, lockDelayMs } = this.timings(lookup, scope);
    const wait = validForMs + lockDelayMs;
    const left = w ? wait - (now - w.renewedT) : 0;
    if (prior !== undefined || (w && epoch <= w.epoch)) {
      // the scope already moved on: name the lease we hold, and when it runs out here
      return { result: "refused", ...held, ...(left > 0 ? { retryAfterMs: left } : {}), reason: "behind", detail: "already_granted" };
    }
    if (w && epoch > w.epoch + 1) return { result: "refused", ...held, reason: "skipped", detail: "not_next_epoch" };
    if (transfer) {
      if (w && w.holder !== opts.from) return { result: "refused", ...held, reason: "not_holder", detail: "not_holder" };
      return { result: "granted", holder: member, epoch, reason: "granted", detail: "transfer", transfer: true };
    }
    if (w && left > 0) return { result: "refused", ...held, retryAfterMs: left, reason: "lease_live", detail: "lease_still_valid" };
    return { result: "granted", holder: member, epoch, reason: "granted", detail: "granted" };
  }

  /** Record a grant: the claimant holds the next epoch from now on. A repeat of a grant changes nothing. */
  commitGrant(lookup: string, scope: Scope, epoch: number, member: MemberId, now: number): void {
    const k = key(lookup, scope);
    if (this.amended && this.granted.get(`${k}|${epoch}`) === member && this.leases.get(k)?.epoch === epoch) return;
    this.granted.set(`${k}|${epoch}`, member);
    this.leases.set(k, { epoch, holder: member, renewedT: now });
  }

  /** What a server stores: the current lease per scope, nothing else. */
  snapshot(): { lookup: string; scope: Scope; epoch: number; holder: MemberId; renewed_t: number }[] {
    return [...this.leases].map(([k, w]) => {
      const [lookup, scope] = k.split("|") as [string, Scope];
      return { lookup, scope, epoch: w.epoch, holder: w.holder, renewed_t: w.renewedT };
    });
  }
}

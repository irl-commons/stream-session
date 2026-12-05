/**
 * stream-session v0 reference member and protocol package.
 *
 * - `Member`: one device's state machine (lease, epochs, handover, takeover, orders, grants,
 *   projections, sealed envelopes) with sender guards that refuse to break a rule.
 * - `validate`: the message validator, output identical to tools/stream_session.py.
 * - `replayFixture`: re-enact a sequence fixture through members and get the checker's verdict.
 * - `Witness`: the compare-and-set lease core a coordination server runs.
 * - keys, sealing and proofs; projections cut down to a grant.
 *
 * No runtime dependencies: plain TypeScript, runnable with node (>= 23.6) or bun.
 */
export * from "./types.ts";
export { Member, RuleViolation, hideKey, parseHideKey, classOf } from "./member.ts";
export type { MemberOptions, Transport, SendMeta, MediaView, Clock, LeaseObserver, ScopeState, TakeoverOffer, WitnessConfig, Note } from "./member.ts";
export {
  DEFAULT_VALID_FOR_MS, DEFAULT_LOCK_DELAY_MS, PUBLISH_INTERVAL_MS, TRANSFER_TIMEOUT_MS, MOVED_WINDOW_MS, CLAIM_RETRY_MS,
} from "./member.ts";
export { OwnerBook, GrantSet, within } from "./book.ts";
export { Witness } from "./witness.ts";
export type { ClaimDecision, Registration, WitnessLease } from "./witness.ts";
export { validate, schemaErrors, privacyErrors, semanticErrors } from "./validate.ts";
export { buildProjection, forbiddenPaths } from "./projection.ts";
export type { CarrierStatus, ProjectionInput, ProjectionFeedInput } from "./projection.ts";
export { replayFixture, verdictLine, HolderLedger } from "./replay.ts";
export type { SequenceFixture, FixtureStep, ReplayResult } from "./replay.ts";
export {
  newSessionId, newShortId, newKey, newInviteToken, lookupFor, sealKey, claimKey, claimProof, verifyClaimProof,
  joinProof, verifyJoinProof, inviteLink, parseInviteLink, seal, open,
} from "./keys.ts";
export { SeededRand, cryptoRand } from "./rng.ts";
export type { Rand } from "./rng.ts";

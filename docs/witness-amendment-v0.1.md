# stream-session witness amendment v0.1 (draft)

Status: draft, implemented in the TypeScript reference member, the coordination server and both
checkers (`packages/typescript/src/validate.ts`, `tools/stream_session.py`). Not yet folded into
`spec/v0.md`. All new fields are optional, so v0 messages stay valid; a v0 peer simply never
sends them.

The amendment closes four gaps that showed up once server links were allowed to lose,
reorder and delay messages.

## A1. The witness moves the lease first (no dual holders)

Problem: with a witness, a handover (`transfer` → `ready` → `handed`) and a tapped manual
takeover both created epochs the witness never saw. Under server-link loss the witness could
stay at epoch `n−1` and later grant `n` to a second device while the handover target also
held `n`.

Rule:

1. In a scope with a witness, every new epoch goes through the witness. Manual (tap-only)
   takeovers are not allowed there; a tap lets a device *claim through the witness*.
2. A handover becomes: `transfer` → `ready` → `claim {via: "transfer", from: <holder>,
   member: <target>, epoch: n}` → `claim_result granted` → `handed`. The holder must not send
   `handed` before the witness granted the transfer claim.
3. The witness grants a transfer claim without waiting for the lock-delay, but only if
   `from` holds its current lease and `epoch` is the next one (`not_holder` otherwise).
4. The holder re-sends the transfer claim every `TRANSFER_CLAIM_RETRY_MS` until it gets an
   answer. A target that never receives `handed` drops the pending transfer after
   `TRANSFER_IN_WAIT_MS` and follows whatever the witness says.

Invariant (checked on every `claim_result`): for each `(scope, epoch)` the witness grants at
most one holder, and every epoch held by any member was granted by the witness.

## A2. Bounded witness catch-up

Problem: a member (or the witness's own view) could stay at `n−1` forever when the renewals
of epoch `n` were lost.

Rule: the registration should be the first renewal of epoch 1, so the witness always holds a
lease for every registered scope (supported by the witness core's `register(…, start)`; not yet
wired into the server's `/v0/register` or the chaos world). A refused claim always names the lease the witness holds
(`epoch`, `holder`). A member whose epoch is lower than the named one adopts it at once
(steps down if it coordinated an older epoch) and treats the lease as last renewed
`valid_for_ms + lock_delay_ms − retry_after_ms` ago. Catch-up therefore takes one claim
round-trip that gets through, independent of how many renewals were lost.

## A3. Typed `claim_result`

`claim_result.reason` is one of:

| reason | result | meaning | what the claimant does |
| --- | --- | --- | --- |
| `granted` | granted | you hold `epoch` | coordinate (or, for a transfer, send `handed`) |
| `lease_live` | refused | the lease runs for `retry_after_ms` more (required) | do not ask again before then |
| `behind` | refused | `epoch` is already granted (to `holder`) | adopt `epoch`/`holder` (A2) |
| `skipped` | refused | you asked past the next epoch | keep following; claim the epoch after the named one |
| `not_holder` | refused | transfer from a member that doesn't hold the lease | drop the transfer |
| `bad_proof` | refused | proof doesn't verify | nothing; never fall back to manual |
| `unregistered` | refused | scope unknown | register first |

`reason` must agree with `result`. A repeated claim by the member that already won the epoch
gets the same grant again (idempotent, in case its first answer was lost). That is the
only case a granted epoch is answered `granted` twice, and the holder is the same. No
refusal ever permits a serverless takeover (v0's "give up on the witness" fallback is gone).

## A4. Released hides never come back

Problem: a coordinator kept a hide (BRB / off-air) it had accepted (9.2) and re-imposed it
after a show-more had already released it, e.g. when a delayed re-send of the hide order or
a stale record arrived. BRB came back on.

Rule:

1. Every hide action (`brb_on`, `off_air`) gets a `hide_id` (16 hex chars) when it is pressed;
   every re-send keeps it. Records carry `hides[].hide_ids`.
2. A show-more releases every `hide_id` behind the hide it ends. The record lists them in
   `released` (most recent 64).
3. A member that learns a released id drops it from kept, sticky and pending hides; a hide
   all of whose ids are released is over and is never re-imposed. An order or stale record
   carrying only released ids is refused (`released`).
4. Hides without ids (v0 senders) keep v0 behaviour.

Checker rule: a record whose hide consists only of ids in its own `released` list is invalid.

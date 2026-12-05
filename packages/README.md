# Reference implementation

TypeScript, no runtime dependencies. Runs with node 23.6 or newer (type stripping) or bun.
`npm install` only fetches the TypeScript compiler and Node types for `npm run typecheck`.

```
npm test                                   # unit, parity, scenario, server and simulator tests
node packages/typescript/src/cli.ts parity # every sequence fixture against tools/stream_session.py
node packages/chaos/src/cli.ts --seeds 200 # chaos runner, both network modes, judged by the reference checker
node packages/server/src/main.ts --port 8080 --static simulator   # server + simulator on http://127.0.0.1:8080/
node scripts/verify.ts                     # all of the above, plus the browser smoke test
```

## Member (`packages/typescript`)

`Member` is one device in one show. It keeps what that device knows (epochs, holders,
leases, hides, grants, the record or owner state it coordinates) and acts on it:

- **Lease and epochs**: the coordinator publishes every 4 s; followers time it out after
  `valid_for_ms` + `lock_delay_ms` on their own clock. A higher epoch makes an old
  coordinator stand down.
- **Handover** (8.1): `moveTo` offers the scope, the target says `ready` once its own feed
  is up, the holder sends `handed`, the target coordinates the next epoch (`transfer`).
- **Takeover** (8.2, 8.3): `takeoverOffer` appears after 25 s of silence; `tap` claims the
  next epoch (`manual`), or through the coordination server's witness (`witness`), on its
  own only when the owner turned on automatic failover.
- **Orders** (9): hides apply in any epoch from anyone permitted and are kept by every
  coordinator that accepted them; showing more needs the current epoch and version. Hides a
  device gave or saw while it couldn't reach the coordinator are re-sent until they hold.
- **Owners and grants** (10): invites with a token that never enters a message, joins with
  a proof, grants attenuated from the invite, renewals, revokes, leaving, session key rotation.
- **Projections** (11): what another owner sees is built from a whitelist per level
  (minimal, crew, production) and location mode (off, area, live). Install ids, network
  names and anything the grant doesn't cover never leave the owner.
- **Sealed envelopes** (14): ChaCha20-Poly1305 with HKDF-SHA256 keys, written from RFC 8439
  and RFC 5869 and tested against their vectors and `node:crypto`.

Every send goes through a guard that refuses to break a rule, with the same wording as the
reference checker. `validate` is a port of `tools/stream_session.py validate` with
identical output; `replayFixture` re-enacts a sequence fixture through members and reaches
the checker's verdict on all 29 fixtures. `Witness` is the compare-and-set core a
coordination server runs.

## Coordination server

`packages/server` (about 270 lines): witness and relay, nothing else. It never sees a
session id or anything in the clear.

| Endpoint | |
| --- | --- |
| `PUT /v0/register` | a scope's claim key and lease timings (first holder) |
| `POST /v0/send` | a sealed envelope: relayed to the other members; with a claim proof it also renews the lease |
| `POST /v0/claim` | a claim; answers with `claim_result` (compare and set: one winner per epoch) |
| `GET /v0/events?lookup=…&member=…` | server-sent events: the envelopes for this member |
| `GET /v0/lease?lookup=…&scope=…`, `GET /v0/health` | the lease the witness holds; liveness |

The lease table survives a restart (`--state FILE`). `client.ts` is a transport that
connects a `Member` to a server. A refused `claim_result` names the lease the witness holds
(its epoch and holder), so a claimant can tell a witness that is behind it from one that
already knows a newer epoch.

## Chaos runner

`packages/chaos` runs a whole show in one process: Kim's PC, phone, backpack box and
companion, Ari (co-streamer) with a phone and a box, a guest, a moderator, and in two of
three seeds a coordination server. A seeded virtual network applies partitions, cut links,
asymmetric loss, jitter, duplicates and power pulls while the user hands over, hides,
shows more, taps "take over" and turns privacy on and off. After every step: never two
coordinators in one epoch (two manual claims excepted, which the spec allows and flags),
no secret or ungranted field reaches another owner. After healing: one coordinator, every
member agrees, every hide still in force.

Two network modes:

- **linearizable**: each delivery is checked against what the sender would send at that
  moment, so traces can be judged by the reference checker, whose model is synchronous.
  Every trace goes through `stream_session.py sequence` and through the engine's own
  re-enactment, which must reach the same verdict.
- **raw**: messages arrive late, twice and crossed, as queued. Judged by the TypeScript
  invariants only.

## Simulator

`simulator/index.html` with `simulator/sim.js`, built from `simulator/src` with
`npm run build:sim` (bun). Open the file directly or serve it with the coordination server.
Every device in the page is a real `Member`; "Export trace" saves a sequence fixture.

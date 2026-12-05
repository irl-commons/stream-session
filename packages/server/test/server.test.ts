/**
 * Loopback tests of the coordination server: the witness over HTTP, persistence, and a real
 * failover between real members talking through the relay, judged by the reference checker.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { OwnerBook } from "../../typescript/src/book.ts";
import { toHex } from "../../typescript/src/crypto.ts";
import { claimKey, claimProof, lookupFor, newKey, newSessionId, newShortId, seal } from "../../typescript/src/keys.ts";
import { Member } from "../../typescript/src/member.ts";
import type { FixtureStep, SequenceFixture } from "../../typescript/src/replay.ts";
import { SeededRand } from "../../typescript/src/rng.ts";
import type { ClaimResultMsg, Message } from "../../typescript/src/types.ts";
import { HttpTransport } from "../src/client.ts";
import { startServer } from "../src/server.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const rand = new SeededRand("server-test");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function post(url: string, path: string, body: unknown, method = "POST"): Promise<{ status: number; json: any }> {
  const r = await fetch(url + path, { method, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json() };
}

test("witness over HTTP: registration, renewals, one winner per epoch, persistence", async () => {
  let now = 0;
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "ssr-server-"));
  const statePath = join(dir, "leases.json");
  const srv = await startServer({ port: 0, now: () => now, statePath });
  try {
    const lookup = lookupFor(newKey(rand));
    const ck = claimKey(newKey(rand), "show");
    const reg = { lookup, scope: "show", claim_key: toHex(ck), valid_for_ms: 5000, lock_delay_ms: 5000 };
    assert.equal((await post(srv.url, "/v0/register", reg, "PUT")).status, 201);
    assert.equal((await post(srv.url, "/v0/register", reg, "PUT")).status, 200);
    assert.equal((await post(srv.url, "/v0/register", { ...reg, claim_key: toHex(newKey(rand)) }, "PUT")).status, 409);

    const pc = newShortId(rand), phone = newShortId(rand), box = newShortId(rand);
    const env = seal({ format: "stream-session", v: 0, type: "hello", session: newSessionId(rand), member: pc, known: [] }, { lookup, scope: "show", epoch: 1, keyGen: 0, to: "all", key: newKey(rand) }, rand);
    // a renewal needs the claim proof; without it the envelope is only relayed
    assert.deepEqual((await post(srv.url, "/v0/send", { from: pc, to: [], envelope: env })).json, { renewed: false, relayed: 0 });
    const renew = await post(srv.url, "/v0/send", { from: pc, to: [], proof: claimProof(ck, lookup, "show", 1, pc), envelope: env });
    assert.equal(renew.json.renewed, true);
    // plaintext never passes
    assert.equal((await post(srv.url, "/v0/send", { from: pc, envelope: { type: "record" } })).status, 400);

    let base = srv.url;
    const claim = (member: string, epoch = 2, proof = claimProof(ck, lookup, "show", epoch, member)) =>
      post(base, "/v0/claim", { format: "stream-session", v: 0, type: "claim", lookup, scope: "show", epoch, member, proof });
    now = 6000;
    const early = (await claim(phone)).json as ClaimResultMsg;
    assert.equal(early.result, "refused");
    assert.equal(early.retry_after_ms, 4000);
    assert.deepEqual([early.epoch, early.holder], [1, pc], "a refusal names the lease the witness holds");
    now = 10000;
    assert.equal(((await claim(phone, 2, "0".repeat(64))).json as ClaimResultMsg).result, "refused", "a bad proof never wins");
    const skip = (await claim(phone, 3)).json as ClaimResultMsg;
    assert.deepEqual([skip.result, skip.epoch, skip.retry_after_ms], ["refused", 1, undefined], "only the next epoch can be granted");
    const racers = [phone, box, newShortId(rand), newShortId(rand), newShortId(rand)];
    const results = (await Promise.all(racers.map((m) => claim(m)))).map((r) => r.json as ClaimResultMsg);
    const winners = results.filter((r) => r.result === "granted");
    assert.equal(winners.length, 1, "exactly one claimant wins the epoch");
    for (const r of results) assert.deepEqual([r.epoch, r.holder], [2, winners[0]!.holder], "the losers are told who won");
    // witness amendment (A3): the winner asking again gets the same grant (its answer may have been lost);
    // anybody else is refused with reason "behind" and the lease the witness holds
    const again1 = (await claim(winners[0]!.holder)).json as ClaimResultMsg;
    assert.deepEqual([again1.result, again1.epoch, again1.holder], ["granted", 2, winners[0]!.holder], "a repeat of a grant names the same holder");
    const loser = racers.find((m) => m !== winners[0]!.holder)!;
    const late = (await claim(loser)).json as ClaimResultMsg;
    assert.deepEqual([late.result, late.reason, late.holder], ["refused", "behind", winners[0]!.holder], "a granted epoch is never granted to anybody else");
    const lease = (await fetch(`${srv.url}/v0/lease?lookup=${lookup}&scope=show`).then((r) => r.json())) as { epoch: number; holder: string };
    assert.deepEqual([lease.epoch, lease.holder], [2, winners[0]!.holder]);
    await srv.close();

    // the lease table survives a restart; nothing else is stored
    const again = await startServer({ port: 0, now: () => now, statePath });
    base = again.url;
    try {
      const l2 = (await fetch(`${again.url}/v0/lease?lookup=${lookup}&scope=show`).then((r) => r.json())) as { epoch: number; holder: string };
      assert.deepEqual([l2.epoch, l2.holder], [2, winners[0]!.holder]);
      assert.equal((await claim(box)).json.result, "refused");
    } finally {
      await again.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failover through a real server: PC dies, the streamer taps the phone, the witness picks one", { timeout: 60000 }, async () => {
  const srv = await startServer({ port: 0 });
  const t0 = Date.now();
  const steps: FixtureStep[] = [];
  const timings = { valid_for_ms: 5000, lock_delay_ms: 5000 };
  const session = newSessionId(rand);
  const owner = newShortId(rand);
  const book = new OwnerBook(owner, "Kim");
  const key0 = newKey(rand);
  book.sessionKeys.set(0, key0);
  const secret = newKey(rand);
  book.scopeSecrets.set("show", secret);
  const feed = newShortId(rand);
  book.feeds.set(feed, { feed, owner, ingest: "kim-main", label: "Kim cam" });
  const lookup = lookupFor(key0);
  const serverId = newShortId(rand);
  const alias = new Map<string, string>([[serverId, "relay"]]);
  const members = new Map<string, Member>();
  const transport = new HttpTransport({
    url: srv.url, lookup, server: serverId, rand,
    onSend: (from, msg, to, meta) => {
      const t = Date.now() - t0;
      const a = alias.get(from.id)!;
      if (msg.type === "record" || msg.type === "owner_state") steps.push({ t, from: a, to: [], msg: structuredClone(msg) });
      if (msg.type === "claim" || (msg.type === "sealed" && meta.proof)) steps.push({ t, from: a, to: ["relay"], msg: structuredClone(msg) });
      void to;
    },
    onReceive: (to, from, msg) => {
      const t = Date.now() - t0;
      if (from !== serverId) {
        // only what its sender still stands by is on the wire (see packages/chaos/src/net.ts)
        const sender = [...members.values()].find((m) => m.id === from);
        if (!sender || !sender.stillValid(msg, to.id)) return false;
        sender.onTransmitted(msg);
      }
      steps.push({ t, from: alias.get(from)!, to: [alias.get(to.id)!], msg: structuredClone(msg) as Message });
      return true;
    },
  });
  const devices = [
    { a: "pc", kind: "pc" as const, caps: ["show.view", "show.hide", "show.mix"] as const },
    { a: "phone", kind: "phone" as const, caps: ["show.view", "show.hide", "show.mix"] as const },
    { a: "box", kind: "box" as const, caps: ["show.view", "show.hide", "show.mix"] as const },
    { a: "companion", kind: "companion" as const, caps: ["show.view", "show.hide"] as const },
  ];
  for (const d of devices) {
    const id = newShortId(rand);
    alias.set(id, d.a);
    book.addDevice({ member: id, kind: d.kind, source: `inst-${d.a}-0001`, caps: [...d.caps] });
    const m = new Member({
      session, member: id, owner, kind: d.kind, host: owner, book, transport,
      clock: { now: () => Date.now() - t0, wall: () => new Date().toISOString() },
      rand: rand.fork(d.a), validForMs: timings.valid_for_ms, lockDelayMs: timings.lock_delay_ms,
      witness: { server: serverId, lookup },
    });
    members.set(d.a, m);
  }
  const m = (a: string) => members.get(a)!;
  const tap = (a: string) => {
    steps.push({ t: Date.now() - t0, at: a, tap: "take_over", scope: "show" });
    m(a).tap("show");
  };
  const ticker = setInterval(() => { for (const x of members.values()) if (x.powered) x.tick(); }, 100);
  try {
    // the first holder registers the scope with the server
    const reg = await post(srv.url, "/v0/register", { lookup, scope: "show", claim_key: toHex(claimKey(secret, "show")), ...timings }, "PUT");
    assert.equal(reg.status, 201);
    for (const x of members.values()) await transport.connect(x);
    m("pc").start("show");
    await sleep(2500);
    for (const a of ["phone", "box", "companion"]) {
      const v = m(a).view("show");
      assert.deepEqual([v.epoch, v.holder], [1, m("pc").id], `${a} follows the PC`);
    }
    // the PC loses power
    m("pc").powerOff();
    transport.disconnect(m("pc"));
    await sleep(timings.valid_for_ms + timings.lock_delay_ms + 600);
    assert.ok(m("phone").takeoverOffer("show"), "the phone offers to take over");
    // the streamer taps on two devices at once; the witness grants one of them
    tap("phone");
    tap("box");
    await sleep(3000);
    const leaders = ["phone", "box"].filter((a) => m(a).leads("show"));
    assert.equal(leaders.length, 1, "one new coordinator");
    const winner = m(leaders[0]!);
    assert.equal(winner.scopes.get("show")!.claimed, "witness");
    for (const a of ["phone", "box", "companion"]) {
      const v = m(a).view("show");
      assert.deepEqual([v.epoch, v.holder, v.conflict], [2, winner.id, false], `${a} follows the winner`);
    }
    // the companion hides the show; the new coordinator shows it
    m("companion").order("brb_on");
    await sleep(1500);
    assert.ok(winner.record!.hides?.some((h) => h.kind === "brb"), "BRB is in the record");
    assert.notEqual(winner.record!.output.showing, "program");
    // the PC comes back, learns the new epoch and stands by, the BRB still on
    m("pc").wake();
    await transport.connect(m("pc"));
    await sleep(5000);
    const pcView = m("pc").view("show");
    assert.deepEqual([pcView.epoch, pcView.holder, pcView.leads, pcView.standby], [2, winner.id, false, true]);
    assert.ok(m("pc").hides.has("brb|"));
    const lease = (await fetch(`${srv.url}/v0/lease?lookup=${lookup}&scope=show`).then((r) => r.json())) as { epoch: number; holder: string };
    assert.deepEqual([lease.epoch, lease.holder], [2, winner.id], "the witness renews the winner");
    assert.deepEqual(transport.errors, []);
  } finally {
    clearInterval(ticker);
    transport.close();
    await transport.settle();
    await srv.close();
  }
  // the whole exchange, as the reference checker sees it
  const fixture: SequenceFixture = {
    description: "loopback failover through the coordination server",
    session, lookup, witness: timings,
    owners: { kim: { id: owner, role: "host" } },
    members: {
      ...Object.fromEntries(devices.map((d) => [d.a, { id: m(d.a).id, owner: "kim", kind: d.kind }])),
      relay: { id: serverId, kind: "server", serves: ["witness", "relay"] },
    },
    feeds: { kim_cam: feed },
    steps,
    expect: "ok",
  };
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "ssr-trace-"));
  try {
    const file = join(dir, "loopback-failover.json");
    writeFileSync(file, JSON.stringify(fixture, null, 1));
    const out = execFileSync("python3", [join(ROOT, "tools/stream_session.py"), "sequence", file], { encoding: "utf8" }).trim();
    assert.match(out, /follows the rules$/, out);
    assert.ok(steps.some((s) => "msg" in s && s.msg.type === "claim_result" && s.msg.result === "granted"));
    assert.ok(steps.some((s) => "msg" in s && s.msg.type === "record" && s.msg.lease.claimed === "witness"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

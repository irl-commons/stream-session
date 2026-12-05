/**
 * The engine's safety properties in whole shows: planned handovers, takeovers, fencing,
 * "hide always wins", manual conflicts, and a batch of chaos seeds, each trace judged by
 * the reference checker.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RuleViolation } from "../../typescript/src/member.ts";
import { ownerScope } from "../../typescript/src/types.ts";
import { chaos, handoverStory, healAndSettle, setUpShow } from "../src/scenarios.ts";
import { World } from "../src/world.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const OUT = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "ssr-chaos-test-"));
process.on("exit", () => rmSync(OUT, { recursive: true, force: true }));

function judge(w: World, name: string): string {
  const file = join(OUT, `${name}.json`);
  writeFileSync(file, JSON.stringify(w.fixture(name)));
  try {
    return execFileSync("python3", [join(ROOT, "tools/stream_session.py"), "sequence", file], { encoding: "utf8" }).trim().slice(file.length + 2);
  } catch (e) {
    return (e as { stdout: string }).stdout.trim().slice(file.length + 2);
  }
}

test("PC -> phone -> backpack box: two-step handovers, a moderator's BRB survives them", () => {
  const w = new World({ seed: "story" });
  handoverStory(w);
  healAndSettle(w);
  w.checkSettled();
  w.addExpectations();
  assert.deepEqual(w.failures, []);
  assert.equal(w.leaderOf("show"), "box");
  assert.equal(w.m("box").scopes.get("show")!.claimed, "transfer");
  assert.equal(judge(w, "story"), "follows the rules");
});

test("a handover waits for the new device to be ready; without ready nothing changes", () => {
  const w = new World({ seed: "not-ready" });
  setUpShow(w);
  w.uplink.set("phone", false); // the phone's own feed isn't up: it won't say ready
  w.move("phone");
  w.run(10000);
  assert.ok(w.transferInProgress("show"), "the transfer waits for ready");
  w.run(8000); // the PC gives up after its timeout, the phone forgets the offer a little later
  assert.equal(w.leaderOf("show"), "pc", "the PC keeps the show");
  assert.equal(w.maxEpoch("show"), 1);
  assert.equal(w.transferInProgress("show"), false);
  w.uplink.set("phone", true);
  w.move("phone");
  w.run(3000);
  assert.equal(w.leaderOf("show"), "phone");
  assert.equal(judge(w, "not-ready"), "follows the rules");
});

test("takeover needs the streamer's tap after lease + lock-delay (25 s) on the device's own clock", () => {
  const w = new World({ seed: "tap" });
  setUpShow(w);
  w.powerOff("pc");
  w.run(20000); // the last record arrived up to one publish interval (4 s) before the power cut
  assert.equal(w.m("phone").takeoverOffer("show"), null, "no offer before 25 s of silence");
  assert.equal(w.tap("phone"), false);
  w.run(6000);
  const offer = w.m("phone").takeoverOffer("show");
  assert.ok(offer && offer.silentMs >= 25000);
  assert.equal(w.leaderOf("show"), null, "nobody takes over without the tap");
  w.tap("phone");
  w.run(2000);
  assert.equal(w.leaderOf("show"), "phone");
  assert.equal(w.m("phone").scopes.get("show")!.claimed, "manual");
  // the PC comes back: it is fenced by the epoch and stands by
  w.powerOn("pc");
  w.run(5000);
  const v = w.m("pc").view("show");
  assert.deepEqual([v.epoch, v.leads, v.standby], [2, false, true]);
  assert.deepEqual(w.failures, []);
  assert.equal(judge(w, "tap"), "follows the rules");
});

test("with a witness and automatic failover the next epoch goes to exactly one device", () => {
  const w = new World({ seed: "af", witness: true, autoFailover: true });
  setUpShow(w);
  w.powerOff("pc");
  w.run(32000);
  const leaders = ["phone", "box"].filter((a) => w.m(a).leads("show"));
  assert.equal(leaders.length, 1);
  assert.equal(w.m(leaders[0]!).scopes.get("show")!.claimed, "witness");
  assert.deepEqual(w.failures, []);
  assert.equal(judge(w, "af"), "follows the rules");
});

test("hide always wins: hides apply in any epoch, only show.mix shows more, privacy only by its owner", () => {
  const w = new World({ seed: "hides" });
  setUpShow(w);
  const gus = w.m("gus_phone");
  assert.equal(gus.mayOrder("brb_on", null, "show"), false, "a guest with show.view can't hide the show");
  w.hide("mo_pc", "brb_on");
  w.run(1500);
  const pc = w.m("pc");
  assert.ok(pc.record!.hides!.some((h) => h.kind === "brb"));
  assert.notEqual(pc.record!.output.showing, "program");
  // the moderator (show.hide) can't show more; the order is refused and the BRB stays
  w.m("mo_pc").order("brb_off");
  w.run(1500);
  assert.ok(pc.refused.includes("brb_off:not_permitted"));
  assert.ok(pc.record!.hides!.some((h) => h.kind === "brb"));
  // a show-more against an old version is refused as stale, the BRB stays
  const phone = w.m("phone");
  phone.send({ format: "stream-session", v: 0, type: "order", session: phone.session, scope: "show", epoch: pc.record!.lease.epoch,
    against: pc.record!.version - 1, action: "brb_off", by: phone.id }, [pc.id]);
  w.run(1500);
  assert.ok(pc.refused.includes("brb_off:stale"));
  assert.ok(pc.record!.hides!.some((h) => h.kind === "brb"));
  // the streamer shows more on the coordinator: now it's gone
  assert.equal(w.showMore("brb_off"), true);
  w.run(1500);
  assert.equal(pc.record!.hides, undefined);
  // only Ari can take Ari's privacy off; the host can't
  const ariScope = ownerScope(w.owner("ari"));
  w.privacy("ari_phone", true);
  w.run(1500);
  const ari = w.m(w.leaderOf(ariScope)!);
  assert.equal(ari.ownerStates.get(ariScope)!.feeds[0]!.privacy, "on");
  assert.equal(pc.mayOrder("privacy_off", w.feeds.get("ari_cam")!, ariScope), false);
  pc.send({ format: "stream-session", v: 0, type: "order", session: pc.session, scope: ariScope, epoch: ari.scopes.get(ariScope)!.epoch,
    against: ari.scopes.get(ariScope)!.version, action: "privacy_off", feed: w.feeds.get("ari_cam")!, by: pc.id }, [ari.id]);
  w.run(1500);
  assert.equal(ari.ownerStates.get(ariScope)!.feeds[0]!.privacy, "on");
  assert.ok(ari.refused.includes(`privacy_off:${w.feeds.get("ari_cam")}:not_permitted`), ari.refused.join());
  assert.deepEqual(w.failures, []);
  assert.equal(judge(w, "hides"), "follows the rules");
});

test("a hide given to a stale coordinator during a split reaches the new one after healing", () => {
  const w = new World({ seed: "split" });
  setUpShow(w);
  const host = ["pc", "phone", "box", "companion"];
  const others = w.aliases().filter((a) => !host.includes(a) && w.m(a).kind !== "server");
  // the PC is cut off with the moderator; the phone takes over on the other side
  w.partition([["pc", "mo_pc"], ["phone", "box", "companion", ...others.filter((a) => a !== "mo_pc")]]);
  w.run(26000);
  w.tap("phone");
  w.run(2000);
  assert.equal(w.leaderOf("show"), "phone");
  assert.ok(w.m("pc").leads("show"), "the PC still coordinates its side at the old epoch");
  w.hide("mo_pc", "brb_on"); // the moderator only reaches the stale PC
  w.run(2000);
  healAndSettle(w);
  w.checkSettled();
  assert.deepEqual(w.failures, []);
  assert.ok(w.m("phone").record!.hides!.some((h) => h.kind === "brb"), "the union of hides holds");
  assert.equal(w.m("pc").view("show").standby, true);
  w.addExpectations();
  assert.equal(judge(w, "split"), "follows the rules");
});

test("two manual taps for one epoch: the conflict is shown, members follow the higher id, a handover settles it", () => {
  const w = new World({ seed: "double" });
  setUpShow(w);
  w.powerOff("pc");
  w.run(26000);
  w.tap("phone");
  w.tap("box");
  w.run(2000);
  assert.ok(w.m("phone").leads("show") && w.m("box").leads("show"));
  const follower = w.m("companion").view("show");
  assert.equal(follower.conflict, true, "members show the conflict");
  const higher = [w.id("phone"), w.id("box")].sort().at(-1)!;
  assert.equal(follower.holder, higher, "and follow the higher member id");
  assert.deepEqual(w.failures, [], "manual-manual is allowed by the spec, never silent");
  // the streamer picks the phone: the box hands over at the next epoch
  w.m("box").moveTo("show", w.id("phone"));
  w.run(3000);
  const v = w.m("companion").view("show");
  assert.deepEqual([v.epoch, v.holder, v.conflict], [3, w.id("phone"), false]);
  assert.equal(judge(w, "double"), "follows the rules");
});

test("the engine refuses to break a rule, whatever the caller asks", () => {
  const w = new World({ seed: "guards" });
  setUpShow(w);
  assert.throws(() => w.m("phone").moveTo("show", w.id("box")), RuleViolation, "only the holder can hand over");
  const pc = w.m("pc");
  const rec = structuredClone(pc.record!);
  rec.lease = { ...rec.lease, epoch: 7, claimed: "manual" };
  assert.match(pc.guardSend(rec, [])!, /skipped an epoch|without the streamer's tap/);
  w.hide("mo_pc", "brb_on");
  w.run(1000);
  const dropped = structuredClone(pc.record!);
  delete dropped.hides;
  dropped.output = { ...dropped.output, showing: "program" };
  dropped.version += 1;
  dropped.seq += 1;
  assert.equal(pc.guardSend(dropped, []), "dropped a hide (brb) without a show-more order");
});

test("12 chaos seeds (no server, witness, automatic failover): invariants hold, the reference checker agrees", () => {
  for (let i = 1; i <= 12; i++) {
    const k = i % 3;
    const { world } = chaos({ seed: `test${i}`, witness: k !== 0, autoFailover: k === 2, durationS: 90 });
    assert.deepEqual(world.failures, [], `seed test${i}`);
    assert.equal(judge(world, `test${i}`), "follows the rules", `seed test${i}`);
  }
});

test("raw network (late, duplicated, crossing messages): TypeScript invariants hold", () => {
  for (let i = 1; i <= 6; i++) {
    const { world } = chaos({ seed: `raw${i}`, mode: "raw", witness: i % 2 === 0, durationS: 90 });
    assert.deepEqual(world.failures, [], `seed raw${i}`);
  }
});

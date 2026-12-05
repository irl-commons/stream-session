/**
 * Every checked-in sequence fixture, re-enacted through the engine, reaches the reference
 * checker's verdict word for word; and every member's picture after every step matches the
 * reference model's.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { viewParity } from "../src/parity.ts";
import { replayFixture, verdictLine } from "../src/replay.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DIR = join(ROOT, "fixtures", "sequences");
const FILES = readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();

test(`all ${FILES.length} sequence fixtures: same verdict as tools/stream_session.py`, () => {
  let out: string;
  try {
    out = execFileSync("python3", [join(ROOT, "tools/stream_session.py"), "sequence", ...FILES.map((f) => join(DIR, f))], { encoding: "utf8" });
  } catch (e) {
    out = (e as { stdout: string }).stdout;
  }
  const lines = out.trim().split("\n");
  assert.equal(lines.length, FILES.length);
  for (const [i, f] of FILES.entries()) {
    const fx = JSON.parse(readFileSync(join(DIR, f), "utf8"));
    const ts = verdictLine(replayFixture(fx).verdict);
    const py = lines[i]!.slice(lines[i]!.indexOf(": ") + 2);
    assert.equal(ts, py, f);
    if (fx.expect === "ok") assert.equal(ts, "follows the rules");
    else assert.ok(ts.includes(fx.expect.error), `${f}: wanted ${fx.expect.error}`);
  }
});

test("member pictures match the reference model after every step of every fixture", () => {
  const { compared, differences, allowed } = viewParity(FILES.map((f) => join(DIR, f)));
  assert.ok(compared > 70000, `compared ${compared} fields`);
  assert.deepEqual(differences, []);
  // the one documented difference (see allowedViewDifference): at most the phone's flag in fixture 12
  assert.ok(allowed.length <= 2);
});

/**
 * Full verification run for the validator, reference implementation, chaos runner and simulator:
 *
 *   node scripts/verify.ts [--seeds N] [--quick]
 *
 * 1. no uncommitted edits in tools, fixtures, schema or spec (git)
 * 2. tools/stream_session.py test (the repository's own checks)
 * 3. typecheck
 * 4. unit, parity, scenario and server tests (node --test)
 * 5. parity CLI: 29 fixture verdicts and every member picture against the reference model
 * 6. chaos: N seeds (default 200) in both network modes, every trace through the reference
 *    checker and through the engine's own re-enactment
 * 7. the simulator bundle is up to date (bun), and the loopback smoke test (server + browser)
 *
 * --quick runs 20 chaos seeds. At most three worker processes run at once.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const seeds = argv.includes("--quick") ? 20 : Number(argv[argv.indexOf("--seeds") + 1] ?? 200) || 200;
const results: { step: string; ok: boolean | null; seconds: number; note?: string }[] = [];

function run(step: string, cmd: string, args: string[], opts: { optional?: boolean } = {}): boolean {
  console.log(`\n=== ${step}\n$ ${[cmd, ...args].join(" ")}`);
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", env: process.env });
  const seconds = Math.round((Date.now() - t0) / 1000);
  if (r.error && opts.optional) {
    results.push({ step, ok: null, seconds, note: `skipped: ${r.error.message}` });
    return true;
  }
  const ok = r.status === 0;
  results.push({ step, ok, seconds });
  return ok;
}

function has(cmd: string): boolean {
  return spawnSync(cmd, ["--version"], { stdio: "ignore" }).status === 0;
}

run("no uncommitted edits in tools, fixtures, schema or spec", "git", ["diff", "--quiet", "HEAD", "--", "tools", "fixtures", "schema", "spec"]);
run("tools/stream_session.py test", "python3", ["tools/stream_session.py", "test"]);
run("typecheck", "npx", ["tsc", "-p", "tsconfig.json"]);
run("tests", process.execPath, ["--test", "--test-concurrency=3", "packages/*/test/*.test.ts", "simulator/test/*.test.ts"]);
run("fixture parity", process.execPath, ["packages/typescript/src/cli.ts", "parity"]);
run(`chaos: ${seeds} seeds, both network modes`, process.execPath, ["packages/chaos/src/cli.ts", "--seeds", String(seeds), "--mode", "both", "--out", join(ROOT, "chaos-out"), "--jobs", "3"]);
if (has("bun")) {
  const tmp = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "ssr-verify-"));
  const out = join(tmp, "sim.js");
  const built = spawnSync("bun", ["build", "simulator/src/main.ts", "--outfile", out, "--format", "iife", "--target", "browser"], { cwd: ROOT, stdio: "inherit" }).status === 0;
  const same = built && readFileSync(out, "utf8") === readFileSync(join(ROOT, "simulator", "sim.js"), "utf8");
  results.push({ step: "simulator/sim.js matches its source (bun build)", ok: same, seconds: 0 });
  rmSync(tmp, { recursive: true, force: true });
} else results.push({ step: "simulator/sim.js matches its source (bun build)", ok: null, seconds: 0, note: "skipped: bun not found" });
run("loopback smoke test: server + simulator in a browser", process.execPath, ["scripts/smoke.ts"]);

console.log("\n=== summary");
for (const r of results) console.log(`${r.ok === null ? "SKIP" : r.ok ? "ok  " : "FAIL"}  ${r.step}${r.seconds ? ` (${r.seconds} s)` : ""}${r.note ? `: ${r.note}` : ""}`);
process.exitCode = results.some((r) => r.ok === false) ? 1 : 0;

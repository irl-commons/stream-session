/**
 * stream-session chaos runner.
 *
 *   node packages/chaos/src/cli.ts [--seeds N] [--from K] [--mode linearizable|raw|both]
 *                                  [--out DIR] [--no-python] [--no-replay] [--jobs J] [--python PY]
 *
 * Runs N seeded shows (PC, phone, backpack box, companion, co-streamer, guest, moderator,
 * and in two of three seeds a coordination server) through partitions, asymmetric loss,
 * delay, duplicates, power pulls and user actions. Every step is checked by the TypeScript
 * invariants; in linearizable mode every trace is also judged by the repository's reference
 * checker (`tools/stream_session.py sequence`) and re-enacted by the engine itself (whose
 * verdict must agree), and a sample of every message kind of every seed is checked by
 * `tools/stream_session.py validate`.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pythonOver, runSeed, type SeedResult } from "./runner.ts";
import type { NetMode } from "./net.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

async function main(): Promise<number> {
  const seeds = Number(arg("seeds", "200"));
  const from = Number(arg("from", "1"));
  const modeArg = arg("mode", "both");
  const out = resolve(arg("out", join(ROOT, "chaos-out")));
  const python = arg("python", "python3");
  const jobs = Math.min(3, Number(arg("jobs", "3")));
  const usePython = !process.argv.includes("--no-python");
  const useReplay = !process.argv.includes("--no-replay");
  const modes: NetMode[] = modeArg === "both" ? ["linearizable", "raw"] : [modeArg as NetMode];
  const script = join(ROOT, "tools", "stream_session.py");
  let bad = 0;
  const summary: Record<string, unknown> = { seeds, from, modes, started: new Date().toISOString() };
  for (const mode of modes) {
    const dir = join(out, mode);
    mkdirSync(dir, { recursive: true });
    const results: SeedResult[] = [];
    const t0 = Date.now();
    for (let i = from; i < from + seeds; i++) {
      const r = runSeed(i, mode, dir, {}, useReplay);
      results.push(r);
      if (r.failures.length) {
        bad++;
        console.log(`FAIL ${r.seed}: ${r.failures.slice(0, 3).map((f) => `${f.rule} @${f.t}: ${f.detail}`).join(" | ")}`);
      }
      if ((i - from + 1) % 25 === 0) console.log(`  ${mode}: ${i - from + 1}/${seeds} seeds (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    }
    const msgFiles: string[] = [];
    const msgRoot = join(dir, "messages");
    if (existsSync(msgRoot)) for (const s of readdirSync(msgRoot)) for (const f of readdirSync(join(msgRoot, s))) msgFiles.push(join(msgRoot, s, f));
    let pyValidate = { files: 0, ok: 0 };
    let pySequence = { traces: 0, ok: 0 };
    if (usePython) {
      const v = await pythonOver(python, script, "validate", msgFiles, jobs, 200);
      pyValidate = { files: msgFiles.length, ok: [...v.values()].filter((x) => x === "ok").length };
      for (const [f, verdict] of v) if (verdict !== "ok") { bad++; console.log(`VALIDATE ${f}: ${verdict}`); }
      if (mode === "linearizable") {
        const traces = results.map((r) => r.trace!);
        const s = await pythonOver(python, script, "sequence", traces, jobs, 10);
        for (const r of results) r.python = s.get(r.trace!) ?? "missing";
        pySequence = { traces: traces.length, ok: results.filter((r) => r.python === "follows the rules").length };
        for (const r of results) if (r.python !== "follows the rules") { bad++; console.log(`SEQUENCE ${r.seed}: ${r.python}`); }
        if (useReplay) for (const r of results) if (r.replay !== r.python) { bad++; console.log(`REPLAY ${r.seed}: engine says "${r.replay}", reference says "${r.python}"`); }
      }
    }
    const replayed = results.filter((r) => r.replay !== undefined);
    const sum = (f: (r: SeedResult) => number) => results.reduce((a, r) => a + f(r), 0);
    const claimed: Record<string, number> = {};
    const events: Record<string, number> = {};
    for (const r of results) {
      for (const [k, v] of Object.entries(r.stats.claimed)) claimed[k] = (claimed[k] ?? 0) + v;
      for (const [k, v] of Object.entries(r.stats.events)) events[k] = (events[k] ?? 0) + v;
    }
    const block = {
      seeds: results.length,
      failed: results.filter((r) => r.failures.length).length,
      configs: { no_server: results.filter((r) => !r.config.witness).length, witness: results.filter((r) => r.config.witness && !r.config.autoFailover).length, auto_failover: results.filter((r) => r.config.autoFailover).length },
      steps: sum((r) => r.steps),
      epochs_by_claim: claimed,
      max_epoch: Math.max(...results.map((r) => r.stats.maxEpoch)),
      taps: sum((r) => r.stats.taps),
      witness_claims: sum((r) => r.stats.claims),
      records_with_hides: sum((r) => r.stats.hides),
      projections_checked: sum((r) => r.stats.projections),
      sealed_renewals: sum((r) => r.stats.sealed),
      chaos_events: events,
      network: {
        delivered: sum((r) => r.stats.net.delivered ?? 0), dropped: sum((r) => r.stats.net.dropped ?? 0), cut: sum((r) => r.stats.net.cut ?? 0),
        duplicated: sum((r) => r.stats.net.duplicated ?? 0), stale_withdrawn: sum((r) => r.stats.net.stale ?? 0), to_powered_off: sum((r) => r.stats.net.deadRecipient ?? 0),
      },
      python_validate: pyValidate,
      python_sequence: mode === "linearizable" ? pySequence : "n/a (raw mode: messages cross in flight)",
      engine_replay: mode === "linearizable" && useReplay
        ? { traces: replayed.length, follows: replayed.filter((r) => r.replay === "follows the rules").length, same_verdict_as_python: usePython ? replayed.filter((r) => r.replay === r.python).length : "n/a" }
        : "n/a",
      seconds: Math.round((Date.now() - t0) / 1000),
    };
    summary[mode] = block;
    console.log(`${mode}: ${JSON.stringify(block, null, 2)}`);
  }
  writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(bad ? `${bad} problem(s)` : "all seeds passed");
  return bad ? 1 : 0;
}

process.exitCode = await main();

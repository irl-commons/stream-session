/**
 * Run many seeded chaos shows, keep their traces, and have the reference checker judge them.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { replayFixture, verdictLine } from "../../typescript/src/replay.ts";
import { chaos, type ChaosOptions } from "./scenarios.ts";
import type { NetMode } from "./net.ts";

export interface SeedResult {
  seed: string;
  config: { mode: NetMode; witness: boolean; autoFailover: boolean };
  steps: number;
  failures: { t: number; rule: string; detail: string }[];
  stats: {
    maxEpoch: number;
    claimed: Record<string, number>;
    taps: number;
    claims: number;
    hides: number;
    projections: number;
    sealed: number;
    events: Record<string, number>;
    net: Record<string, number>;
  };
  trace?: string;
  python?: string;
  /** The engine's own re-enactment of the trace (linearizable mode): its verdict line. */
  replay?: string;
}

/** The configuration a seed runs with: rotate through no server, server, server with automatic failover. */
export function configFor(i: number, mode: NetMode): { mode: NetMode; witness: boolean; autoFailover: boolean } {
  const k = i % 3;
  return { mode, witness: k !== 0, autoFailover: k === 2 };
}

const EVENT_KINDS: [RegExp, string][] = [
  [/^move to/, "move"], [/^cut /, "cut"], [/^partition /, "partition"], [/^asymmetric/, "asymmetric_loss"], [/^jitter/, "jitter_dup"],
  [/^pull power/, "power_pull"], [/^uplink lost/, "uplink_loss"], [/ hides /, "hide"], [/shows more/, "show_more"], [/^tap /, "tap"],
  [/^ari moves/, "owner_move"], [/privacy/, "privacy"],
];

export function runSeed(i: number, mode: NetMode, outDir: string | null, extra: Partial<ChaosOptions> = {}, replay = true): SeedResult {
  const seed = `${mode === "raw" ? "r" : "s"}${i}`;
  const config = configFor(i, mode);
  const { world, events } = chaos({ seed, ...config, durationS: 150, ...extra });
  const claimed: Record<string, number> = {};
  let maxEpoch = 0, claims = 0, hides = 0, projections = 0, sealed = 0;
  const seenEpochs = new Set<string>();
  for (const s of world.steps) {
    if (!("msg" in s)) continue;
    const m = s.msg;
    if (m.type === "record") {
      maxEpoch = Math.max(maxEpoch, m.lease.epoch);
      if (!seenEpochs.has(`${m.lease.epoch}`)) {
        seenEpochs.add(`${m.lease.epoch}`);
        claimed[m.lease.claimed] = (claimed[m.lease.claimed] ?? 0) + 1;
      }
      if (m.hides?.length) hides++;
    }
    if (m.type === "claim") claims++;
    if (m.type === "projection") projections++;
    if (m.type === "sealed") sealed++;
  }
  const ev: Record<string, number> = {};
  for (const e of events) {
    const text = e.slice(e.indexOf(" ") + 1);
    for (const [re, k] of EVENT_KINDS) if (re.test(text)) { ev[k] = (ev[k] ?? 0) + 1; break; }
  }
  const result: SeedResult = {
    seed, config, steps: world.steps.length, failures: world.failures,
    stats: { maxEpoch, claimed, taps: world.taps.length, claims, hides, projections, sealed, events: ev, net: { ...world.net.stats } },
  };
  const fx = world.fixture(`chaos seed ${seed} (${mode}${config.witness ? ", witness" : ""}${config.autoFailover ? ", automatic failover" : ""})`);
  if (mode === "linearizable" && replay) result.replay = verdictLine(replayFixture(structuredClone(fx)).verdict);
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    const file = join(outDir, `${seed}.json`);
    writeFileSync(file, JSON.stringify(fx));
    writeFileSync(join(outDir, `${seed}.events.txt`), events.join("\n") + "\n");
    result.trace = file;
    // a sample of every kind of message, for `stream_session.py validate`
    const msgDir = join(outDir, "messages", seed);
    mkdirSync(msgDir, { recursive: true });
    const kinds = new Set<string>();
    for (const s of world.steps) {
      if (!("msg" in s)) continue;
      const m = s.msg;
      const kind = m.type === "projection" ? `projection-${m.level}-${m.shares_location}` : m.type === "record" ? `record-${m.lease.claimed}` : m.type;
      if (kinds.has(kind)) continue;
      kinds.add(kind);
      writeFileSync(join(msgDir, `${kind}.json`), JSON.stringify(m));
    }
  }
  return result;
}

/** Run a Python command over many files, at most `jobs` processes at once, `batch` files each. */
export async function pythonOver(python: string, script: string, command: "sequence" | "validate", files: string[], jobs = 3, batch = 20): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const chunks: string[][] = [];
  for (let i = 0; i < files.length; i += batch) chunks.push(files.slice(i, i + batch));
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const chunk = chunks[next++]!;
      const text = await new Promise<string>((resolve, reject) => {
        const p = spawn(python, [script, command, ...chunk], { stdio: ["ignore", "pipe", "pipe"] });
        let buf = "";
        let err = "";
        p.stdout.on("data", (d) => (buf += d));
        p.stderr.on("data", (d) => (err += d));
        p.on("error", reject);
        p.on("close", (code) => (code === 0 || code === 1 ? resolve(buf) : reject(new Error(`${command} exited ${code}: ${err}`))));
      });
      let current: string | null = null;
      for (const line of text.split("\n")) {
        const hit = chunk.find((f) => line.startsWith(f + ": "));
        if (hit) {
          current = hit;
          out.set(hit, line.slice(hit.length + 2));
        } else if (current && line.trim()) out.set(current, out.get(current) + "\n" + line);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, 3)) }, worker));
  return out;
}

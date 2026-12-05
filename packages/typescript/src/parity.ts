/**
 * Parity with the reference checker (tools/stream_session.py, run unmodified): the same
 * verdict on every sequence fixture, and the same member pictures after every step.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { replayFixture, verdictLine, type SequenceFixture } from "./replay.ts";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const SEQUENCES = join(ROOT, "fixtures", "sequences");

export function sequenceFiles(dir = SEQUENCES): string[] {
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => join(dir, f));
}

/** Run the reference checker; it exits 1 when a file breaks a rule, which is a result, not a failure. */
export function python(args: string[], py = "python3"): string {
  try {
    return execFileSync(py, args, { encoding: "utf8", maxBuffer: 1 << 28 });
  } catch (e) {
    const out = (e as { stdout?: string }).stdout;
    if (typeof out === "string" && out.length) return out;
    throw e;
  }
}

export interface VerdictRow {
  file: string;
  expect: string;
  ts: string;
  py: string;
}

export function verdictParity(files = sequenceFiles(), py = "python3"): VerdictRow[] {
  const lines = python([join(ROOT, "tools/stream_session.py"), "sequence", ...files], py).trim().split("\n");
  if (lines.length !== files.length) throw new Error(`reference checker printed ${lines.length} lines for ${files.length} files`);
  return files.map((file, i) => {
    const fx = JSON.parse(readFileSync(file, "utf8")) as SequenceFixture & { expect: "ok" | { error: string } };
    return {
      file,
      expect: fx.expect === "ok" ? "ok" : `error: ${fx.expect.error}`,
      ts: verdictLine(replayFixture(fx).verdict),
      py: lines[i]!.slice(lines[i]!.indexOf(": ") + 2),
    };
  });
}

/**
 * The one deliberate difference: the reference model keeps a member's `conflict` flag from an
 * old epoch after that member itself claims a newer one; the engine clears it, since a
 * coordinator that alone holds a fresh epoch is not in conflict.
 */
export function allowedViewDifference(d: string): boolean {
  return d.startsWith("12-two-taps-then-handover.json") && d.includes(" phone show conflict: py=true ts=false");
}

export interface ViewParity {
  compared: number;
  differences: string[];
  allowed: string[];
}

export function viewParity(files = sequenceFiles(), py = "python3"): ViewParity {
  const out = python([join(ROOT, "scripts/py_views.py"), ...files], py).trim().split("\n")
    .map((l) => JSON.parse(l) as { file: string; views: Record<string, Record<string, Record<string, unknown>>>[] });
  let compared = 0;
  const all: string[] = [];
  for (const [i, file] of files.entries()) {
    const name = file.slice(file.lastIndexOf("/") + 1);
    const ts = replayFixture(JSON.parse(readFileSync(file, "utf8")), { recordViews: true });
    const ref = out[i]!;
    if (ts.views.length !== ref.views.length) all.push(`${name}: ran ${ts.views.length} steps, the reference ran ${ref.views.length}`);
    for (let s = 0; s < Math.min(ts.views.length, ref.views.length); s++) {
      for (const [alias, scopes] of Object.entries(ref.views[s]!)) {
        for (const [scope, want] of Object.entries(scopes)) {
          const got = ts.views[s]![alias]![scope] as Record<string, unknown>;
          for (const [k, v] of Object.entries(want)) {
            compared++;
            if (JSON.stringify(v) !== JSON.stringify(got[k])) all.push(`${name} step ${s} ${alias} ${scope} ${k}: py=${JSON.stringify(v)} ts=${JSON.stringify(got[k])}`);
          }
        }
      }
    }
  }
  const allowed = all.filter(allowedViewDifference);
  return { compared, differences: all.filter((d) => !allowedViewDifference(d)), allowed };
}

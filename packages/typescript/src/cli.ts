#!/usr/bin/env node
/**
 * stream-session reference CLI.
 *
 *   node packages/typescript/src/cli.ts validate FILE...   validate messages (same output as the Python tool)
 *   node packages/typescript/src/cli.ts sequence FILE...   re-enact sequence fixtures through the engine
 *   node packages/typescript/src/cli.ts parity [--python PY]
 *       every fixture in fixtures/sequences: the engine's verdict next to the reference
 *       checker's, then every member's picture after every step compared field by field
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { sequenceFiles, verdictParity, viewParity } from "./parity.ts";
import { replayFixture, verdictLine } from "./replay.ts";
import { validate } from "./validate.ts";

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  if (cmd === "validate" || cmd === "sequence") {
    let status = 0;
    for (const name of rest) {
      let data: unknown;
      try {
        data = JSON.parse(readFileSync(name, "utf8"));
      } catch (e) {
        console.log(`${name}: can't read: ${(e as Error).message}`);
        status = 1;
        continue;
      }
      if (cmd === "validate") {
        const message = data && typeof data === "object" && !Array.isArray(data) && "message" in data ? (data as { message: unknown }).message : data;
        const errors = validate(message);
        console.log(`${name}: ` + (errors.length ? ["invalid", ...errors].join("\n  ") : "ok"));
        if (errors.length) status = 1;
      } else {
        const { verdict } = replayFixture(data as Parameters<typeof replayFixture>[0]);
        console.log(`${name}: ${verdictLine(verdict)}`);
        if (verdict) status = 1;
      }
    }
    return status;
  }
  if (cmd === "parity") {
    const i = rest.indexOf("--python");
    const py = i >= 0 ? rest[i + 1]! : "python3";
    const files = sequenceFiles();
    const rows = verdictParity(files, py);
    let mismatches = 0;
    for (const r of rows) {
      const same = r.ts === r.py;
      if (!same) mismatches++;
      console.log(`${same ? "same" : "DIFF"}  ${basename(r.file).padEnd(44)} ${r.ts}${same ? "" : `  (reference: ${r.py})`}`);
    }
    const views = viewParity(files, py);
    console.log(`\nverdicts: ${rows.length - mismatches}/${rows.length} fixtures identical to tools/stream_session.py`);
    console.log(`member pictures: ${views.compared} fields compared after every step, ${views.differences.length} unexpected differences, ${views.allowed.length} documented`);
    for (const d of views.allowed) console.log(`  documented: ${d}`);
    for (const d of views.differences.slice(0, 20)) console.log(`  DIFF ${d}`);
    return mismatches || views.differences.length ? 1 : 0;
  }
  console.log(readFileSync(new URL(import.meta.url), "utf8").split("*/")[0]!.replace(/^#!.*\n\/\*\*\n?/, "").replace(/^ \* ?/gm, ""));
  return 2;
}

process.exitCode = main(process.argv.slice(2));

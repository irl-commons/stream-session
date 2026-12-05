/** The TypeScript validator gives exactly the reference validator's answers on every fixture. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validate } from "../src/validate.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function pythonValidate(files: string[]): Map<string, string> {
  let out: string;
  try {
    out = execFileSync("python3", [join(ROOT, "tools/stream_session.py"), "validate", ...files], { encoding: "utf8" });
  } catch (e) {
    out = (e as { stdout: string }).stdout;
  }
  // "<file>: ok" or "<file>: invalid\n  error\n  error"
  const res = new Map<string, string>();
  let cur = "";
  for (const line of out.split("\n")) {
    const f = files.find((x) => line.startsWith(x + ": "));
    if (f) {
      cur = f;
      res.set(f, line.slice(f.length + 2));
    } else if (line.trim() && cur) res.set(cur, res.get(cur) + "\n" + line);
  }
  return res;
}

for (const kind of ["valid", "invalid"]) {
  test(`validate matches tools/stream_session.py on fixtures/${kind}`, () => {
    const dir = join(ROOT, "fixtures", kind);
    const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => join(dir, f));
    const py = pythonValidate(files);
    assert.ok(files.length >= 12);
    for (const f of files) {
      const fx = JSON.parse(readFileSync(f, "utf8"));
      const errors = validate(fx.message);
      const ts = errors.length ? ["invalid", ...errors].join("\n  ") : "ok";
      assert.equal(ts, py.get(f), `${f}`);
      if (kind === "invalid") assert.ok(errors.some((e) => e.includes(fx.error)), `${f}: wanted ${fx.error}`);
    }
  });
}

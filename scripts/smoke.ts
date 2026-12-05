/**
 * Loopback smoke test: the coordination server serves the simulator on 127.0.0.1, a headless
 * Chrome loads it and clicks through the story (PC -> phone -> box, a moderator's hide, a
 * guest invited by QR, a cut network and a tapped takeover, automatic failover through the
 * witness), then exports the trace, which the reference checker must accept.
 *
 *   node scripts/smoke.ts [--chrome PATH] [--screenshot FILE]
 *
 * Chrome is found through --chrome, $CHROME_BIN, or chrome-headless-shell / chromium /
 * google-chrome on PATH. Without one, only the HTTP part runs and the browser part is skipped.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "../packages/server/src/server.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);

function findChrome(): string | null {
  const given = opt("--chrome") ?? process.env.CHROME_BIN;
  if (given) return given;
  for (const c of ["chrome-headless-shell", "chromium", "chromium-browser", "google-chrome", "google-chrome-stable"]) {
    try {
      return execFileSync("which", [c], { encoding: "utf8" }).trim() || null;
    } catch {
      // not this one
    }
  }
  return null;
}

class Cdp {
  private id = 0;
  private readonly waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
  readonly errors: string[] = [];
  private readonly ws: WebSocket;
  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id !== undefined) {
        const w = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (m.error) w?.fail(new Error(m.error.message));
        else w?.ok(m.result);
      } else if (m.method === "Runtime.exceptionThrown") this.errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") this.errors.push(m.params.args.map((a: { value?: unknown; description?: string }) => a.value ?? a.description).join(" "));
    });
  }
  send(method: string, params: object = {}): Promise<any> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, fail) => this.waiting.set(id, { ok, fail }));
  }
  async eval<T>(expr: string): Promise<T> {
    const r = await this.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`${expr}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value as T;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const work = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "ssr-smoke-"));
  const srv = await startServer({ host: "127.0.0.1", port: 0, staticDir: join(ROOT, "simulator"), statePath: join(work, "state.json"), log: () => {} });
  let chrome: ReturnType<typeof spawn> | null = null;
  try {
    const page = await fetch(`${srv.url}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /handoff simulator/);
    const js = await fetch(`${srv.url}/sim.js`);
    assert.equal(js.status, 200);
    const health = (await (await fetch(`${srv.url}/v0/health`)).json()) as { ok: boolean };
    assert.equal(health.ok, true);
    console.log(`server: ${srv.url} serves the simulator and the v0 API`);

    const bin = findChrome();
    if (!bin) {
      console.log("browser: skipped (no Chrome found; pass --chrome PATH)");
      return;
    }
    chrome = spawn(bin, ["--headless", "--disable-gpu", "--no-first-run", "--disable-breakpad", "--disable-dev-shm-usage", "--remote-debugging-port=0",
      `--user-data-dir=${join(work, "profile")}`, "--window-size=1400,1800", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
    const port = await new Promise<number>((ok, fail) => {
      let buf = "";
      chrome!.stderr!.on("data", (d) => {
        buf += String(d);
        const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (m) ok(Number(m[1]));
      });
      chrome!.on("exit", (c) => fail(new Error(`chrome exited (${c}): ${buf.slice(-400)}`)));
      setTimeout(() => fail(new Error("chrome didn't start")), 20000);
    });
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
    const ws = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
    await new Promise((ok) => ws.addEventListener("open", ok));
    const cdp = new Cdp(ws);
    await cdp.send("Runtime.enable");
    await cdp.send("Page.enable");
    await cdp.send("Page.navigate", { url: `${srv.url}/` });
    for (let i = 0; i < 100 && !(await cdp.eval<boolean>("typeof window.sim === 'object'").catch(() => false)); i++) await sleep(100);
    const click = async (act: string, arg = "") => {
      const ok = await cdp.eval<boolean>(`(() => { const b = document.querySelector('button[data-act="${act}"][data-arg="${arg}"]'); if (!b || b.disabled) return false; b.click(); return true; })()`);
      assert.ok(ok, `button ${act} ${arg} is there and enabled`);
    };
    const step = (ms: number) => cdp.eval(`sim.step(${ms})`);
    const leader = () => cdp.eval<string | null>(`sim.world().leaderOf("show")`);
    const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)}).innerText`);

    await cdp.eval("sim.pause(true)");
    assert.equal(await leader(), "pc");
    assert.match(await text("#d-pc"), /coordinator/);
    // PC -> phone -> box, with a moderator's hide in between
    await click("move", "phone");
    await step(6000);
    assert.equal(await leader(), "phone");
    assert.match(await text("#d-pc"), /standby|following/);
    await click("modHide");
    await step(2000);
    assert.match(await text("#d-phone"), /cover \(BRB\)/);
    await click("move", "box");
    await step(6000);
    assert.equal(await leader(), "box");
    assert.match(await text("#d-box"), /cover \(BRB\)/, "the moderator's BRB survived both handovers");
    await click("brbOff");
    await step(2000);
    assert.match(await text("#d-box"), /output: program/);
    // invite a guest by QR; the guest's view is minimal, without location
    await click("invite");
    assert.ok(await cdp.eval<boolean>("!!document.querySelector('#invite svg')"), "the QR code is drawn");
    await click("scan");
    await step(9000);
    const proj = await cdp.eval<Record<string, { level: string; location: string; lines: string[] }>>("sim.projections()");
    assert.equal(proj.gus_phone?.level, "minimal");
    assert.equal(proj.gus_phone?.location, "off");
    assert.ok(!proj.gus_phone!.lines.some((l) => /lat|lon|area|status|checked/.test(l)), "minimal: nothing beyond up/down, picture, worst");
    assert.equal(proj.kim?.location, "live", "Kim sees Ari's location: Ari consented to live");
    assert.ok(proj.kim!.lines.some((l) => l.startsWith("location.lat")));
    // the box is cut off: after lease + lock-delay the phone offers a takeover; the streamer taps it
    await click("cut", "box");
    await step(27000);
    assert.match(await text("#d-phone"), /hasn't answered/);
    await click("tap", "phone");
    await step(3000);
    assert.equal(await leader(), "phone");
    await click("cut", "box");
    await step(6000);
    assert.match(await text("#d-box"), /standby/, "the old coordinator stood down when it saw the new epoch");
    const invariants = await text("#invariants");
    assert.doesNotMatch(invariants, /✗/, invariants);
    // export: every message valid, and the reference checker accepts the trace
    await click("export");
    const fx = await cdp.eval<object>("sim.lastFixture()");
    const note = await text("#export-note");
    assert.match(note, /all valid/);
    assert.match(note, /follows the rules/);
    const file = join(work, "sim-trace.json");
    writeFileSync(file, JSON.stringify(fx));
    const verdict = execFileSync("python3", [join(ROOT, "tools/stream_session.py"), "sequence", file], { encoding: "utf8" }).trim();
    assert.match(verdict, /follows the rules$/);
    console.log(`browser: story clicked through; exported ${(fx as { steps: unknown[] }).steps.length} steps; reference checker: follows the rules`);
    const shot = opt("--screenshot");
    if (shot) {
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      writeFileSync(shot, Buffer.from(data, "base64"));
    }

    // with a coordination server and automatic failover: pull power on the coordinator
    await click("setup", "af");
    await cdp.eval("sim.pause(true)");
    assert.equal(await leader(), "pc");
    await click("power", "pc");
    await step(32000);
    const l = await leader();
    assert.ok(l === "phone" || l === "box", `a new coordinator: ${l}`);
    assert.match(await text(`#d-${l}`), /witness/);
    await click("power", "pc");
    await step(6000);
    assert.match(await text("#d-pc"), /standby/);
    await click("export");
    const fx2 = await cdp.eval<object>("sim.lastFixture()");
    writeFileSync(file, JSON.stringify(fx2));
    assert.match(execFileSync("python3", [join(ROOT, "tools/stream_session.py"), "sequence", file], { encoding: "utf8" }).trim(), /follows the rules$/);
    console.log(`browser: automatic failover through the witness to the ${l}; reference checker: follows the rules`);
    assert.deepEqual(cdp.errors, [], "no errors in the page");
    // the page keeps running in real time on its own
    await cdp.eval("sim.pause(false)");
    const t0 = await cdp.eval<number>("sim.world().t");
    await sleep(1200);
    assert.ok((await cdp.eval<number>("sim.world().t")) > t0, "the clock runs");
    ws.close();
  } finally {
    if (chrome && chrome.exitCode === null) {
      // wait until Chrome is gone: it keeps writing its profile for a moment after the signal
      const exited = new Promise((ok) => chrome!.once("exit", ok));
      chrome.kill();
      await Promise.race([exited, sleep(5000)]);
    }
    await srv.close();
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().then(() => console.log("smoke test passed"), (e) => {
  console.error(e);
  process.exitCode = 1;
});

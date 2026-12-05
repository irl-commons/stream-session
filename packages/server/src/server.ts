/**
 * A minimal stream-session coordination server (spec 8.3, 13, 14): witness and relay.
 *
 * It sees lookup keys, scopes, epochs, timings, member ids and ciphertext sizes. It never
 * sees a session id, a record or a projection in the clear: it accepts only `claim`
 * messages and `sealed` envelopes, and it stores nothing but the current lease per scope
 * (optionally in a JSON file) and the sealed messages in flight.
 *
 *   GET  /v0/health                         liveness and counts
 *   PUT  /v0/register                       {lookup, scope, claim_key, valid_for_ms, lock_delay_ms}
 *   POST /v0/claim                          a claim message -> the claim_result message
 *   POST /v0/send                           {from, to?: member ids, proof?, envelope: sealed}
 *   GET  /v0/events?lookup=..&member=..     server-sent events: {from, envelope} relayed to this member
 *   GET  /v0/lease?lookup=..&scope=..       what the witness holds for a scope
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fromHex, toHex } from "../../typescript/src/crypto.ts";
import type { ClaimMsg, ClaimResultMsg, MemberId, Scope, SealedMsg } from "../../typescript/src/types.ts";
import { validate } from "../../typescript/src/validate.ts";
import { Witness } from "../../typescript/src/witness.ts";

export interface ServerOptions {
  host?: string;
  port?: number;
  /** Keep the lease table (and registrations) in this JSON file across restarts. */
  statePath?: string;
  /** Serve the simulator (index.html, sim.js) from this directory at `/`. */
  staticDir?: string;
  now?: () => number;
  log?: (line: string) => void;
}

export interface RunningServer {
  url: string;
  witness: Witness;
  server: Server;
  close(): Promise<void>;
}

interface Subscriber {
  res: ServerResponse;
  member: MemberId;
}

interface Queued {
  from: MemberId;
  envelope: SealedMsg;
  t: number;
}

const MAX_BODY = 600 * 1024;
const QUEUE_MAX = 256;
const QUEUE_TTL_MS = 60000;
const ID = /^[0-9a-f]{16}$/;
const LOOKUP = /^[0-9a-f]{32}$/;
const SCOPE = /^(show|owner:[0-9a-f]{16})$/;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, "body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "body is not JSON"));
      }
    });
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(text);
}

export function startServer(o: ServerOptions = {}): Promise<RunningServer> {
  const now = o.now ?? (() => Date.now());
  const log = o.log ?? (() => {});
  const witness = new Witness();
  const subscribers = new Map<string, Set<Subscriber>>(); // lookup -> live SSE streams
  const queues = new Map<string, Queued[]>(); // lookup|member -> envelopes waiting for that member

  // --- persistence: registrations and the current lease per scope, nothing else
  if (o.statePath && existsSync(o.statePath)) {
    const saved = JSON.parse(readFileSync(o.statePath, "utf8")) as {
      registrations: { lookup: string; scope: Scope; claim_key: string; valid_for_ms: number; lock_delay_ms: number }[];
      leases: { lookup: string; scope: Scope; epoch: number; holder: MemberId; renewed_t: number }[];
      granted: [string, MemberId][];
    };
    for (const r of saved.registrations) witness.register(r.lookup, r.scope, { claimKey: fromHex(r.claim_key), validForMs: r.valid_for_ms, lockDelayMs: r.lock_delay_ms });
    for (const l of saved.leases) witness.leases.set(`${l.lookup}|${l.scope}`, { epoch: l.epoch, holder: l.holder, renewedT: l.renewed_t });
    for (const [k, v] of saved.granted ?? []) witness.granted.set(k, v);
  }
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (!o.statePath) return;
    const registrations = [...witness.registrations].map(([k, r]) => {
      const [lookup, scope] = k.split("|");
      return { lookup, scope, claim_key: toHex(r.claimKey), valid_for_ms: r.validForMs, lock_delay_ms: r.lockDelayMs };
    });
    const tmp = o.statePath + ".tmp";
    writeFileSync(tmp, JSON.stringify({ registrations, leases: witness.snapshot(), granted: [...witness.granted] }));
    renameSync(tmp, o.statePath);
  };
  const persist = () => {
    if (!o.statePath || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      flush();
    }, 200);
  };

  // --- relay
  const relay = (lookup: string, from: MemberId, to: MemberId[] | null, envelope: SealedMsg): number => {
    const live = subscribers.get(lookup) ?? new Set();
    const targets = new Set<MemberId>(to ?? [...live].map((s) => s.member));
    targets.delete(from);
    let n = 0;
    for (const member of targets) {
      const streams = [...live].filter((s) => s.member === member);
      if (streams.length) {
        for (const s of streams) s.res.write(`event: sealed\ndata: ${JSON.stringify({ from, envelope })}\n\n`);
        n++;
      } else if (to) {
        // a named recipient that isn't connected right now: keep it in flight for a while
        const k = `${lookup}|${member}`;
        const q = (queues.get(k) ?? []).filter((x) => now() - x.t < QUEUE_TTL_MS);
        q.push({ from, envelope, t: now() });
        queues.set(k, q.slice(-QUEUE_MAX));
      }
    }
    return n;
  };

  const handlers: Record<string, (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void> | void> = {
    "GET /v0/health": (_req, res) => {
      const streams = [...subscribers.values()].reduce((a, s) => a + s.size, 0);
      send(res, 200, { ok: true, protocol: "stream-session/0", scopes: witness.registrations.size, leases: witness.leases.size, streams });
    },
    "PUT /v0/register": async (req, res) => {
      const b = (await readBody(req)) as Record<string, unknown>;
      const lookup = String(b.lookup ?? ""), scope = String(b.scope ?? "") as Scope, key = String(b.claim_key ?? "");
      const valid = Number(b.valid_for_ms ?? 15000), lock = Number(b.lock_delay_ms ?? 10000);
      if (!LOOKUP.test(lookup) || !SCOPE.test(scope) || !/^[0-9a-f]{64}$/.test(key)) throw new HttpError(400, "lookup, scope or claim_key malformed");
      if (!(valid >= 5000 && valid <= 60000 && lock >= 5000 && lock <= 60000)) throw new HttpError(400, "timings out of range");
      const r = witness.register(lookup, scope, { claimKey: fromHex(key), validForMs: valid, lockDelayMs: lock });
      if (r === "conflict") throw new HttpError(409, "scope already registered with another claim key");
      persist();
      send(res, r === "registered" ? 201 : 200, { result: r });
    },
    "POST /v0/claim": async (req, res) => {
      const m = (await readBody(req)) as ClaimMsg;
      const errors = validate(m);
      if (errors.length || m.type !== "claim") throw new HttpError(400, errors[0] ?? "not a claim");
      // witness amendment (A1): a transfer claim comes from the holder handing over (`from`)
      const d = witness.claim(m.lookup, m.scope, m.epoch, m.member, m.proof, now(), { ...(m.via ? { via: m.via } : {}), ...(m.from ? { from: m.from } : {}) });
      if (d.result === "granted") persist();
      log(`claim ${m.scope} epoch ${m.epoch} by ${m.member}: ${d.result} (${d.reason})`);
      const out: ClaimResultMsg = {
        format: "stream-session", v: 0, type: "claim_result", lookup: m.lookup, scope: m.scope, epoch: d.epoch, holder: d.holder, result: d.result,
        ...(d.retryAfterMs !== undefined ? { retry_after_ms: Math.ceil(d.retryAfterMs) } : {}),
        ...(witness.amended ? { reason: d.reason } : {}),
      };
      send(res, 200, out);
    },
    "POST /v0/send": async (req, res) => {
      const b = (await readBody(req)) as { from?: string; to?: string[]; proof?: string; envelope?: SealedMsg };
      const env = b.envelope;
      if (!b.from || !ID.test(b.from)) throw new HttpError(400, "from must be a member id");
      if (!env || env.type !== "sealed") throw new HttpError(400, "only sealed envelopes travel through this server");
      const errors = validate(env);
      if (errors.length) throw new HttpError(400, errors[0]!);
      if (b.to !== undefined && (!Array.isArray(b.to) || b.to.length > 128 || !b.to.every((x) => ID.test(x)))) throw new HttpError(400, "to must list member ids");
      const renewed = b.proof !== undefined && witness.renew(env.lookup, env.scope, env.epoch, b.from, b.proof, now());
      if (renewed) persist();
      const relayed = b.to && b.to.length === 0 ? 0 : relay(env.lookup, b.from, b.to ?? null, env);
      send(res, 202, { renewed, relayed });
    },
    "GET /v0/events": (req, res, url) => {
      const lookup = url.searchParams.get("lookup") ?? "", member = url.searchParams.get("member") ?? "";
      if (!LOOKUP.test(lookup) || !ID.test(member)) throw new HttpError(400, "lookup and member required");
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": stream-session relay\n\n");
      const sub: Subscriber = { res, member };
      let set = subscribers.get(lookup);
      if (!set) subscribers.set(lookup, (set = new Set()));
      set.add(sub);
      const k = `${lookup}|${member}`;
      for (const q of (queues.get(k) ?? []).filter((x) => now() - x.t < QUEUE_TTL_MS)) {
        res.write(`event: sealed\ndata: ${JSON.stringify({ from: q.from, envelope: q.envelope })}\n\n`);
      }
      queues.delete(k);
      const ping = setInterval(() => res.write(": ping\n\n"), 15000);
      req.on("close", () => {
        clearInterval(ping);
        set!.delete(sub);
      });
    },
    "GET /v0/lease": (_req, res, url) => {
      const w = witness.lease(url.searchParams.get("lookup") ?? "", (url.searchParams.get("scope") ?? "") as Scope);
      if (!w) throw new HttpError(404, "no lease for that scope");
      send(res, 200, { epoch: w.epoch, holder: w.holder, renewed_ms_ago: now() - w.renewedT });
    },
  };

  const statics: Record<string, string> = { "/": "index.html", "/index.html": "index.html", "/sim.js": "sim.js" };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const h = handlers[`${req.method} ${url.pathname}`];
    if (!h) {
      const file = o.staticDir && req.method === "GET" ? statics[url.pathname] : undefined;
      if (file && existsSync(join(o.staticDir!, file))) {
        res.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8" });
        res.end(readFileSync(join(o.staticDir!, file)));
        return;
      }
      send(res, 404, { error: "not found" });
      return;
    }
    Promise.resolve(h(req, res, url)).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) log(`error: ${(e as Error).message}`);
      if (!res.headersSent) send(res, status, { error: e instanceof Error ? e.message : "error" });
    });
  });
  return new Promise((resolve) => {
    server.listen(o.port ?? 8787, o.host ?? "127.0.0.1", () => {
      const a = server.address();
      const port = typeof a === "object" && a ? a.port : o.port ?? 8787;
      const url = `http://${o.host ?? "127.0.0.1"}:${port}`;
      log(`stream-session coordination server on ${url}`);
      resolve({
        url, witness, server,
        close: () => new Promise<void>((done) => {
          for (const set of subscribers.values()) for (const s of set) s.res.end();
          if (saveTimer) {
            clearTimeout(saveTimer);
            saveTimer = null;
            flush();
          }
          server.closeAllConnections?.();
          server.close(() => done());
        }),
      });
    });
  });
}

/**
 * Message validator: a line-for-line port of tools/stream_session.py `validate`
 * (the JSON Schema 2020-12 subset evaluator, the privacy scan of spec section 12,
 * and the checks the schema can't express). Error strings match the Python tool,
 * so the two can be compared fixture by fixture.
 */
import schemaJson from "../../../schema/stream-session.v0.schema.json" with { type: "json" };
import { LEVELS, LOCATION_MODES } from "./types.ts";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Node = boolean | { [k: string]: any };

const SCHEMA = schemaJson as unknown as { [k: string]: any };

/** Python's json.dumps with default separators, enough for error messages. */
export function pyDumps(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : pyFloat(value);
  if (typeof value === "string") {
    let out = '"';
    for (const ch of value) {
      const c = ch.codePointAt(0)!;
      if (ch === '"') out += '\\"';
      else if (ch === "\\") out += "\\\\";
      else if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else if (c < 0x20 || c > 0x7e) {
        if (c > 0xffff) {
          const v = c - 0x10000;
          out += "\\u" + (0xd800 + (v >> 10)).toString(16).padStart(4, "0") + "\\u" + (0xdc00 + (v & 0x3ff)).toString(16).padStart(4, "0");
        } else out += "\\u" + c.toString(16).padStart(4, "0");
      } else out += ch;
    }
    return out + '"';
  }
  if (Array.isArray(value)) return "[" + value.map(pyDumps).join(", ") + "]";
  return "{" + Object.entries(value as object).map(([k, v]) => pyDumps(k) + ": " + pyDumps(v)).join(", ") + "}";
}

function pyFloat(x: number): string {
  if (!Number.isFinite(x)) return x > 0 ? "Infinity" : x < 0 ? "-Infinity" : "NaN";
  return String(x);
}

/** Python repr of a list of strings, for "is not one of [...]" messages. */
function pyList(items: unknown[]): string {
  return "[" + items.map((x) => (typeof x === "string" ? "'" + x + "'" : pyDumps(x))).join(", ") + "]";
}

function typeOk(value: unknown, name: string): boolean {
  switch (name) {
    case "object": return value !== null && typeof value === "object" && !Array.isArray(value);
    case "array": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "boolean": return typeof value === "boolean";
    case "null": return value === null;
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "number": return typeof value === "number";
    default: throw new Error(`unsupported type ${name}`);
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (typeof a === "boolean" || typeof b === "boolean") return a === b;
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in (b as object) && deepEqual((a as any)[k], (b as any)[k]));
  }
  return false;
}

function resolve(ref: string): Node {
  if (!ref.startsWith("#/")) throw new Error(`only local $ref supported: ${ref}`);
  let node: any = SCHEMA;
  for (const part of ref.slice(2).split("/")) node = node[part];
  return node;
}

const SUPPORTED = new Set([
  "$schema", "$id", "$ref", "title", "description", "$defs", "type", "const",
  "enum", "required", "properties", "patternProperties", "additionalProperties",
  "items", "minItems", "maxItems", "uniqueItems", "minLength", "maxLength",
  "pattern", "minimum", "maximum", "exclusiveMinimum", "allOf", "anyOf",
  "oneOf", "not", "if", "then", "else",
]);

const regexCache = new Map<string, RegExp>();
function re(pattern: string): RegExp {
  let r = regexCache.get(pattern);
  if (!r) {
    r = new RegExp(pattern, "u");
    regexCache.set(pattern, r);
  }
  return r;
}

/** Python len() counts code points. */
function pyLen(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

function* schemaIter(value: unknown, node: Node, path = ""): Generator<string> {
  if (node === true) return;
  if (node === false) {
    yield `${path || "(root)"}: not allowed`;
    return;
  }
  for (const key of Object.keys(node)) if (!SUPPORTED.has(key)) throw new Error(`unsupported schema keywords ['${key}']`);
  const where = path || "(root)";
  if ("$ref" in node) yield* schemaIter(value, resolve(node.$ref), path);
  if ("type" in node) {
    const names: string[] = Array.isArray(node.type) ? node.type : [node.type];
    if (!names.some((n) => typeOk(value, n))) {
      yield `${where}: ${pyDumps(value).slice(0, 60)} is not of type ${names.join("/")}`;
      return;
    }
  }
  if ("const" in node && !deepEqual(value, node.const)) yield `${where}: ${pyDumps(value).slice(0, 60)} is not ${pyDumps(node.const)}`;
  if ("enum" in node && !(node.enum as unknown[]).some((e) => deepEqual(value, e))) {
    yield `${where}: ${pyDumps(value).slice(0, 60)} is not one of ${pyList(node.enum)}`;
  }
  if (typeof value === "string") {
    if ("minLength" in node && pyLen(value) < node.minLength) yield `${where}: shorter than ${node.minLength}`;
    if ("maxLength" in node && pyLen(value) > node.maxLength) yield `${where}: longer than ${node.maxLength}`;
    if ("pattern" in node && !re(node.pattern).test(value)) yield `${where}: ${pyDumps(value).slice(0, 60)} does not match ${node.pattern}`;
  }
  if (typeof value === "number") {
    if ("minimum" in node && value < node.minimum) yield `${where}: ${value} is less than ${node.minimum}`;
    if ("maximum" in node && value > node.maximum) yield `${where}: ${value} is more than ${node.maximum}`;
    if ("exclusiveMinimum" in node && value <= node.exclusiveMinimum) yield `${where}: ${value} is not more than ${node.exclusiveMinimum}`;
  }
  if (Array.isArray(value)) {
    if ("minItems" in node && value.length < node.minItems) yield `${where}: fewer than ${node.minItems} items`;
    if ("maxItems" in node && value.length > node.maxItems) yield `${where}: more than ${node.maxItems} items`;
    if (node.uniqueItems) {
      const seen: unknown[] = [];
      for (const item of value) {
        if (seen.some((s) => deepEqual(item, s))) {
          yield `${where}: has non-unique items`;
          break;
        }
        seen.push(item);
      }
    }
    if ("items" in node) for (let i = 0; i < value.length; i++) yield* schemaIter(value[i], node.items, `${path}/${i}`);
  }
  if (typeOk(value, "object")) {
    const obj = value as Record<string, unknown>;
    for (const name of (node.required ?? []) as string[]) if (!(name in obj)) yield `${where}: '${name}' is a required property`;
    const props = (node.properties ?? {}) as Record<string, Node>;
    const patterns = (node.patternProperties ?? {}) as Record<string, Node>;
    for (const [key, item] of Object.entries(obj)) {
      let matched = false;
      if (key in props) {
        matched = true;
        yield* schemaIter(item, props[key]!, `${path}/${key}`);
      }
      for (const [pattern, sub] of Object.entries(patterns)) {
        if (re(pattern).test(key)) {
          matched = true;
          yield* schemaIter(item, sub, `${path}/${key}`);
        }
      }
      if (!matched && "additionalProperties" in node) {
        if (node.additionalProperties === false) yield `${where}: additional property '${key}' is not allowed`;
        else yield* schemaIter(item, node.additionalProperties, `${path}/${key}`);
      }
    }
  }
  for (const sub of (node.allOf ?? []) as Node[]) yield* schemaIter(value, sub, path);
  if ("anyOf" in node) {
    if (!(node.anyOf as Node[]).some((sub) => schemaIter(value, sub, path).next().done)) yield `${where}: matches none of the allowed shapes`;
  }
  if ("oneOf" in node) {
    const passing = (node.oneOf as Node[]).filter((sub) => schemaIter(value, sub, path).next().done).length;
    if (passing !== 1) yield `${where}: must match exactly one allowed shape (${passing} matched)`;
  }
  if ("not" in node && schemaIter(value, node.not, path).next().done) yield `${where}: matches a shape that is not allowed`;
  if ("if" in node) {
    if (schemaIter(value, node.if, path).next().done) {
      if ("then" in node) yield* schemaIter(value, node.then, path);
    } else if ("else" in node) yield* schemaIter(value, node.else, path);
  }
}

export function schemaErrors(message: unknown): string[] {
  return [...schemaIter(message, SCHEMA)].map((e) => `schema: ${e}`);
}

// ---------------------------------------------------------------------------
// Privacy scan (spec section 12)

const SECRET_KEY = /(^|_)(stream_?key|passphrase|passwd|password|secret|token|access_token|refresh_token|api_?key|pin|puk|credentials?|cookie|authorization|bearer)$/i;
const SECRET_VALUE: [RegExp, string][] = [
  [/\brtmps?:\/\//i, "an RTMP URL"],
  [/\bsrt:\/\//i, "an SRT URL"],
  [/(passphrase|streamid|stream_key|key)=/i, "a credential parameter"],
  [/\blive_[0-9]{3,}_[A-Za-z0-9]{10,}/, "a platform stream key"],
  [/\bsst0_[A-Za-z0-9_-]{16,}/, "an invite token"],
  [/\boauth:[a-z0-9]{16,}/i, "an OAuth token"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ/, "a JSON Web Token"],
  [/(?<![0-9.])(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?![0-9.])/, "an IPv4 address"],
  [/(?<![0-9a-z:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![0-9a-z:])/i, "an IPv6 address"],
  [/(?<![0-9a-z:])[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?(?![0-9a-z:])/i, "an IPv6 address"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, "an email address"],
];
const LOCATION_KEY = /(^|_)(lat|lng|lon|latitude|longitude|gps|geo|coords?|location|position|cell_?id)$/i;
const LOCATION_SETTING_KEYS = new Set(["location", "shares_location"]);
const OPAQUE_FIELDS = new Set(["ct", "nonce", "proof"]);

export function privacyErrors(node: unknown, path = "", kind: string | null = null, inside = false): string[] {
  const errors: string[] = [];
  if (node !== null && typeof node === "object" && !Array.isArray(node)) {
    const obj = node as Record<string, unknown>;
    if (kind === null && typeof obj.type === "string") kind = obj.type;
    for (const [key, value] of Object.entries(obj)) {
      const here = `${path}/${key}`;
      if (SECRET_KEY.test(key)) errors.push(`privacy: ${here}: a field named like a secret ('${key}') is never allowed`);
      const located = inside || (here === "/location" && kind === "projection");
      const setting = LOCATION_SETTING_KEYS.has(key) && typeof value === "string" && (LOCATION_MODES as readonly string[]).includes(value);
      if (LOCATION_KEY.test(key) && !located && !setting) errors.push(`privacy: ${here}: location outside a projection's location field`);
      if (OPAQUE_FIELDS.has(key)) continue;
      errors.push(...privacyErrors(value, here, kind, located));
    }
  } else if (Array.isArray(node)) {
    node.forEach((item, i) => errors.push(...privacyErrors(item, `${path}/${i}`, kind, inside)));
  } else if (typeof node === "string") {
    for (const [pattern, what] of SECRET_VALUE) if (pattern.test(node)) errors.push(`privacy: ${path}: looks like ${what}`);
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Checks the schema can't express

function dupes(items: any[], key: string): string[] {
  const seen = new Set<unknown>();
  const out: string[] = [];
  for (const item of items) {
    if (seen.has(item[key])) out.push(item[key]);
    seen.add(item[key]);
  }
  return out;
}

function checkRecord(m: any): string[] {
  const errors: string[] = [];
  for (const [field, key] of [["owners", "owner"], ["members", "member"], ["feeds", "feed"], ["ingests", "ingest"]] as const) {
    for (const d of dupes(m[field] ?? [], key)) errors.push(`record: duplicate ${key} ${d}`);
  }
  const owners = new Map<string, any>(m.owners.map((o: any) => [o.owner, o]));
  const members = new Map<string, any>(m.members.map((x: any) => [x.member, x]));
  const ingests = new Map<string, any>((m.ingests ?? []).map((i: any) => [i.ingest, i]));
  const feeds = new Map<string, any>(m.feeds.map((f: any) => [f.feed, f]));
  const hosts = m.owners.filter((o: any) => o.role === "host");
  if (hosts.length !== 1) errors.push(`record: a show has exactly one host owner, found ${hosts.length}`);
  const host = hosts.length ? hosts[0].owner : null;
  for (const x of m.members) {
    if (x.owner === null) {
      if (x.kind !== "server") errors.push(`record: member ${x.member} has no owner but isn't a server`);
      if (x.caps.length) errors.push(`record: server ${x.member} run by nobody in the show can't hold show rights`);
    } else if (!owners.has(x.owner)) {
      errors.push(`record: member ${x.member} names unknown owner ${x.owner}`);
    } else if (owners.get(x.owner).state !== "joined" && x.state === "joined") {
      errors.push(`record: member ${x.member} is joined but its owner has ${owners.get(x.owner).state}`);
    }
    if ("serves" in x && x.kind !== "server") errors.push(`record: only a server member serves as witness or relay (${x.member})`);
    if (x.owner !== null && x.owner !== host && (x.grant ?? null) === null && x.state === "joined") {
      errors.push(`record: member ${x.member} of another owner joined without a grant`);
    }
  }
  const holder = members.get(m.lease.holder);
  if (holder === undefined) errors.push("record: lease holder is not a member");
  else {
    if (holder.state !== "joined") errors.push("record: lease holder is not joined");
    if (!holder.caps.includes("show.mix")) errors.push("record: lease holder lacks show.mix");
  }
  for (const f of m.feeds) {
    if (!owners.has(f.owner)) {
      errors.push(`record: feed ${f.feed} names unknown owner`);
      continue;
    }
    if (f.state === "closed") {
      if (f.on_air) errors.push(`record: closed feed ${f.feed} is on air`);
      if (f.carrier !== null) errors.push(`record: closed feed ${f.feed} still names a carrier`);
    }
    if (owners.get(f.owner).state !== "joined" && f.state === "open") errors.push(`record: feed ${f.feed} is open but its owner has ${owners.get(f.owner).state}`);
    if (f.carrier !== null) {
      const carrier = members.get(f.carrier);
      if (carrier === undefined) errors.push(`record: feed ${f.feed} carrier is not a member`);
      else if (carrier.owner !== f.owner) errors.push(`record: feed ${f.feed} is carried by another owner's device`);
      else if (carrier.state !== "joined") errors.push(`record: feed ${f.feed} carrier has left`);
    }
    if ("ingest" in f && !ingests.has(f.ingest)) errors.push(`record: feed ${f.feed} names an ingest the record doesn't list`);
    if (f.on_air && m.output.state === "not_live") errors.push(`record: feed ${f.feed} is on air while the show is not live`);
  }
  for (const i of m.ingests ?? []) {
    if (!owners.has(i.owner)) errors.push(`record: ingest ${i.ingest} names unknown owner`);
    for (const fid of i.feeds ?? []) {
      if (!feeds.has(fid)) errors.push(`record: ingest ${i.ingest} lists unknown feed ${fid}`);
      else if (!i.shared && feeds.get(fid).owner !== i.owner) errors.push(`record: ingest ${i.ingest} is not shared but carries another owner's feed`);
    }
  }
  (m.hides ?? []).forEach((h: any, index: number) => {
    if (!members.has(h.by)) errors.push(`record: hides/${index} by unknown member`);
    if ("feed" in h && !feeds.has(h.feed)) errors.push(`record: hides/${index} names unknown feed`);
    if (h.kind === "off_air" && feeds.has(h.feed) && feeds.get(h.feed).on_air) errors.push(`record: feed ${h.feed} is taken off air and on air at once`);
    if (h.kind === "brb" && m.output.showing === "program") errors.push("record: BRB is on but the output says it shows the program");
    if (h.hide_ids?.length && h.hide_ids.every((x: string) => (m.released ?? []).includes(x))) errors.push(`record: hides/${index} was released and can't be in force again`);
  });
  return errors;
}

function checkOwnerState(m: any): string[] {
  const errors: string[] = [];
  if (m.lease.scope !== `owner:${m.owner}`) errors.push("owner_state: lease scope must be this owner's scope");
  const devices = new Set(m.devices.map((d: any) => d.member));
  for (const d of dupes(m.devices, "member")) errors.push(`owner_state: duplicate device ${d}`);
  for (const d of dupes(m.feeds, "feed")) errors.push(`owner_state: duplicate feed ${d}`);
  if (!devices.has(m.lease.holder)) errors.push("owner_state: lease holder is not one of the owner's devices");
  for (const f of m.feeds) {
    if (f.carrier !== null && !devices.has(f.carrier)) errors.push(`owner_state: feed ${f.feed} carrier is not the owner's device`);
    if (f.state === "closed" && f.carrier !== null) errors.push(`owner_state: closed feed ${f.feed} still names a carrier`);
  }
  return errors;
}

function checkOffer(where: string, o: any): string[] {
  const errors: string[] = [];
  if (o.level === "none" && o.location !== "off") errors.push(`${where}: level none can't share location`);
  if (o.ingests?.length && !o.caps.includes("ingest.use")) errors.push(`${where}: names ingests without ingest.use`);
  return errors;
}

function checkProjection(m: any): string[] {
  const errors: string[] = [];
  if (m.from === m.to) errors.push("projection: an owner doesn't project to itself");
  for (const d of dupes(m.feeds, "feed")) errors.push(`projection: duplicate feed ${d}`);
  if ("location" in m) {
    const mode = m.location.mode;
    if (m.shares_location === "off") errors.push("projection: carries a location while shares_location is off");
    else if (LOCATION_MODES.indexOf(mode) > LOCATION_MODES.indexOf(m.shares_location)) {
      errors.push(`projection: location mode ${mode} is more than shares_location allows`);
    }
  }
  m.feeds.forEach((feed: any, fi: number) => {
    (feed.status ?? []).forEach((snap: any, si: number) => {
      const where = `projection: feeds/${fi}/status/${si}`;
      if (snap.session_id !== m.session) errors.push(`${where}: session_id must be this session`);
      if (m.level === "crew" && snap.checked?.length) errors.push(`${where}: crew level carries findings only, checked must be empty`);
      for (const find of [...(snap.findings ?? []), ...(snap.checked ?? [])]) {
        if (find && typeof find === "object" && "label" in (find.subject ?? {})) {
          errors.push(`${where}: subject labels never cross owners`);
          break;
        }
      }
    });
  });
  return errors;
}

const SHOW_ACTIONS = new Set(["brb_on", "brb_off", "off_air", "on_air", "cancel_countdown", "go_live", "end"]);
const OWNER_ACTIONS = new Set(["privacy_on", "privacy_off", "move_feed", "end_feed"]);

function checkOrder(m: any): string[] {
  const errors: string[] = [];
  if (SHOW_ACTIONS.has(m.action) && m.scope !== "show") errors.push(`order: ${m.action} is decided by the show, scope must be show`);
  if (OWNER_ACTIONS.has(m.action) && !m.scope.startsWith("owner:")) errors.push(`order: ${m.action} is decided by the feed's owner, scope must be owner:<id>`);
  return errors;
}

function checkClaim(m: any): string[] {
  return m.via === "transfer" && m.from === m.member ? ["claim: a transfer moves the lease to another member"] : [];
}

function checkClaimResult(m: any): string[] {
  const errors: string[] = [];
  const reason = m.reason;
  if (reason !== undefined && (reason === "granted") !== (m.result === "granted")) errors.push(`claim_result: reason ${reason} doesn't match result ${m.result}`);
  if (reason === "lease_live" && !("retry_after_ms" in m)) errors.push("claim_result: lease_live needs retry_after_ms");
  return errors;
}

export function semanticErrors(m: any): string[] {
  switch (m.type) {
    case "record": return checkRecord(m);
    case "owner_state": return checkOwnerState(m);
    case "invite": return checkOffer("invite", m.offers);
    case "grant": {
      const errors = checkOffer("grant", m);
      if (m.issuer === m.holder) errors.push("grant: issuer and holder are the same owner");
      return errors;
    }
    case "projection": return checkProjection(m);
    case "order": return checkOrder(m);
    case "claim": return checkClaim(m);
    case "claim_result": return checkClaimResult(m);
    case "transfer":
    case "handed":
      return m.from === m.to ? [`${m.type}: from and to are the same member`] : [];
    default:
      return [];
  }
}

/** Every problem with one message; empty when it conforms. */
export function validate(message: unknown): string[] {
  const errors = schemaErrors(message);
  if (errors.length) return errors;
  return [...privacyErrors(message), ...semanticErrors(message)];
}

export { LEVELS };
export type { Json };

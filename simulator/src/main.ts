/**
 * The handoff simulator: a whole show running in the page. Every device is a real
 * reference `Member`; messages travel over the seeded virtual network; the trace the page
 * records is a sequence fixture the reference checker can judge.
 *
 * Built into one file (sim.js) with no dependencies: `bun build simulator/src/main.ts`.
 */
import { DEVICES, World } from "../../packages/chaos/src/world.ts";
import { parseHideKey } from "../../packages/typescript/src/member.ts";
import { replayFixture, verdictLine, type SequenceFixture } from "../../packages/typescript/src/replay.ts";
import { ownerScope, type Message, type MemberId, type ProjectionMsg, type Scope } from "../../packages/typescript/src/types.ts";
import { validate } from "../../packages/typescript/src/validate.ts";
import { encodeQr, qrSvg } from "./qr.ts";

type Setup = "none" | "witness" | "af";

interface LogEntry {
  t: number;
  from: string;
  to: string[];
  type: string;
  text: string;
  key: boolean;
}

interface LeaseEvent {
  t: number;
  scope: string;
  epoch: number;
  holder: string;
  claimed: string;
}

interface ProjectionView {
  t: number;
  flat: Map<string, string>;
  changed: Set<string>;
  removed: string[];
  level: string;
  location: string;
  count: number;
}

const LABEL = new Map(DEVICES.map((d) => [d.alias, d.label]));
const HOST = ["pc", "phone", "box"];
const NOISE = /(^|\.)(seq|generated|as_of|since|issued|status_seq|boot)$/;

// ---------------------------------------------------------------- state

let world: World;
let setup: Setup = "none";
let seed = "demo";
let paused = false;
let speed = 1;
let log: LogEntry[] = [];
let leaseEvents: LeaseEvent[] = [];
const leaseSeen = new Set<string>();
const lastVersion = new Map<string, string>();
let projections = new Map<string, ProjectionView>();
let checked = 0;
let invalid: string[] = [];
let cut = new Set<string>();
let invite: { link: string; svg: string; scanned: boolean } | null = null;
let exportNote = "";
let lastFixture: SequenceFixture | null = null;
const changedAt = new Map<string, number>();
const prevValue = new Map<string, string>();
let showAll = false;
let netQuality: "good" | "flaky" | "bad" = "good";

const $ = (sel: string) => document.querySelector(sel) as HTMLElement;
const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const name = (id: MemberId | null | undefined) => (id ? LABEL.get(world.alias.get(id) ?? "") ?? world.alias.get(id) ?? id.slice(0, 6) : "nobody");
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function scopeLabel(scope: string): string {
  if (scope === "show") return "Show";
  for (const [alias, id] of world.ownerId) if (scope === ownerScope(id)) return `${alias === "kim" ? "Kim" : alias === "ari" ? "Ari" : alias}'s devices`;
  return scope;
}

/** A value shown in the page; when it changes it flashes for a moment. */
function tracked(key: string, value: string): string {
  const before = prevValue.get(key);
  if (before !== undefined && before !== value) changedAt.set(key, performance.now());
  prevValue.set(key, value);
  const at = changedAt.get(key);
  const hot = at !== undefined && performance.now() - at < 2500;
  return `<span class="v${hot ? " changed" : ""}">${esc(value)}</span>`;
}

// ---------------------------------------------------------------- world

function newWorld(): void {
  world = new World({ seed: `sim:${seed}`, witness: setup !== "none", autoFailover: setup === "af" });
  log = [];
  leaseEvents = [];
  leaseSeen.clear();
  lastVersion.clear();
  projections = new Map();
  checked = 0;
  invalid = [];
  cut = new Set();
  invite = null;
  exportNote = "";
  lastFixture = null;
  changedAt.clear();
  prevValue.clear();
  const inner = world.net.onDeliver!;
  world.net.onDeliver = (e) => {
    inner(e);
    observe(e.t, e.from, e.to, e.msg);
  };
  applyNetwork();
  // the show starts on the PC; Ari (co-streamer) and Mo (moderator) are in, Ari is on air
  world.start("pc");
  world.run(1500);
  world.invite("ari", "co_streamer", { caps: ["show.view", "show.hide", "ingest.use"], level: "crew", location: "off", ingests: ["kim-guest-1"] });
  world.run(1500);
  world.consent("ari", ["feed.on_air", "feed.hide"], "production", "live");
  world.run(1500);
  world.showMore("on_air", "ari_cam");
  world.run(1000);
  world.invite("mo", "helper", { caps: ["show.view", "show.hide"], level: "crew", location: "off" });
  world.run(3000);
}

function observe(t: number, from: MemberId, to: MemberId[], msg: Message): void {
  const f = world.alias.get(from) ?? from;
  const toA = to.map((x) => world.alias.get(x) ?? x);
  checked++;
  const errors = validate(msg);
  if (errors.length) invalid.push(`${msg.type} from ${f}: ${errors[0]}`);
  let text = "";
  let key = true;
  switch (msg.type) {
    case "record":
    case "owner_state": {
      const l = msg.lease;
      text = `${scopeLabel(l.scope)} epoch ${l.epoch} v${msg.version} (${l.claimed})`;
      const k = `${l.scope}|${l.epoch}|${l.holder}`;
      if (!leaseSeen.has(k)) {
        leaseSeen.add(k);
        leaseEvents.push({ t, scope: l.scope, epoch: l.epoch, holder: f, claimed: l.claimed });
      }
      const vk = `${f}|${l.scope}`;
      const v = `${l.epoch}.${msg.version}`;
      key = lastVersion.get(vk) !== v;
      lastVersion.set(vk, v);
      if (msg.type === "record" && msg.hides?.length) text += ` hides: ${msg.hides.map((h) => h.kind + (h.feed ? ` ${feedName(h.feed)}` : "")).join(", ")}`;
      break;
    }
    case "order":
      text = `${msg.action}${msg.feed ? ` ${feedName(msg.feed)}` : ""} (epoch ${msg.epoch}, against v${msg.against})`;
      break;
    case "transfer":
    case "ready":
    case "handed":
      text = `${scopeLabel(msg.scope)} epoch ${msg.epoch}`;
      break;
    case "claim":
      text = `${scopeLabel(msg.scope)} epoch ${msg.epoch}`;
      break;
    case "claim_result":
      text = `${msg.result} ${scopeLabel(msg.scope)} epoch ${msg.epoch} → ${name(msg.holder)}`;
      break;
    case "projection":
      text = `${msg.level}, location ${msg.shares_location}`;
      key = false;
      for (const r of toA) noteProjection(r, msg, t);
      break;
    case "sealed":
      text = `${scopeLabel(msg.scope)} epoch ${msg.epoch} (sealed, to the server)`;
      key = false;
      break;
    default:
      text = "";
  }
  log.push({ t, from: f, to: toA, type: msg.type, text, key });
  if (log.length > 600) log.splice(0, log.length - 600);
}

function feedName(feed: string): string {
  for (const [alias, id] of world.feeds) if (id === feed) return alias === "kim_cam" ? "Kim's cam" : alias === "ari_cam" ? "Ari's cam" : alias;
  return feed.slice(0, 6);
}

function flatten(v: unknown, prefix: string, out: Map<string, string>): void {
  if (v && typeof v === "object") {
    const entries = Array.isArray(v) ? v.map((x, i) => [String(i), x] as const) : Object.entries(v);
    if (!entries.length) out.set(prefix, Array.isArray(v) ? "[]" : "{}");
    for (const [k, x] of entries) flatten(x, prefix ? `${prefix}.${k}` : k, out);
  } else out.set(prefix, JSON.stringify(v));
}

function noteProjection(alias: string, p: ProjectionMsg, t: number): void {
  const owner = world.specs.get(alias)?.owner;
  if (!owner) return;
  const key = owner === "kim" ? "kim" : alias;
  const flat = new Map<string, string>();
  const shown = { level: p.level, shares_location: p.shares_location, feeds: p.feeds.map((f) => ({ ...f, feed: feedName(f.feed) })), ...(p.location ? { location: p.location } : {}) };
  flatten(shown, "", flat);
  const prev = projections.get(key);
  const changed = new Set<string>();
  const removed: string[] = [];
  if (prev) {
    for (const [k, v] of flat) if (!NOISE.test(k) && prev.flat.get(k) !== v) changed.add(k);
    for (const k of prev.flat.keys()) if (!flat.has(k) && !NOISE.test(k)) removed.push(k);
    if (!changed.size && !removed.length) {
      prev.flat = flat;
      prev.count++;
      return;
    }
  }
  projections.set(key, { t, flat, changed, removed, level: p.level, location: p.shares_location, count: (prev?.count ?? 0) + 1 });
}

function applyNetwork(): void {
  const q = { good: { drop: 0, maxDelay: 120 }, flaky: { drop: 0.05, maxDelay: 400 }, bad: { drop: 0.15, maxDelay: 900 } }[netQuality];
  world.net.defaults = { up: true, drop: q.drop, minDelay: 20, maxDelay: q.maxDelay, dup: 0 };
  world.net.healAll();
  const aliases = world.aliases();
  for (const a of aliases) for (const b of aliases) {
    if (a === b) continue;
    if (cut.has(a) || cut.has(b)) world.net.setLink(world.id(a), world.id(b), { up: false });
  }
}

// ---------------------------------------------------------------- actions

const ACTIONS: Record<string, (arg: string) => void> = {
  move: (target) => {
    if (!world.move(target)) flash(`Can't move to ${LABEL.get(target)} now (no coordinator reachable, or a handover is already running).`);
  },
  tap: (alias) => {
    if (!world.tap(alias)) flash(`${LABEL.get(alias)} has nothing to take over.`);
  },
  power: (alias) => {
    if (world.m(alias).powered) world.powerOff(alias);
    else world.powerOn(alias);
  },
  cut: (alias) => {
    if (cut.has(alias)) cut.delete(alias);
    else cut.add(alias);
    applyNetwork();
  },
  modHide: () => world.hide("mo_pc", "brb_on"),
  modHideAri: () => world.hide("mo_pc", "off_air", "ari_cam"),
  brbOff: () => {
    if (!world.showMore("brb_off")) flash("No coordinator took the show-more order (or nothing to show).");
  },
  ariOnAir: () => {
    if (!world.showMore("on_air", "ari_cam")) flash("No coordinator took the order.");
  },
  privacy: (on) => {
    const by = ["ari_phone", "ari_box"].find((a) => world.m(a).powered);
    if (by) world.privacy(by, on === "on");
  },
  ariMove: () => {
    const scope = ownerScope(world.owner("ari"));
    const leader = world.leaderOf(scope);
    world.moveOwner("ari", leader === "ari_phone" ? "ari_box" : "ari_phone");
  },
  invite: () => {
    const link = world.createInvite("gus", "guest", { caps: ["show.view"], level: "minimal", location: "off" });
    if (!link) return flash("Nobody coordinates the show right now: no invite.");
    invite = { link, svg: qrSvg(encodeQr(link), 3), scanned: false };
  },
  scan: () => {
    if (!invite) return;
    invite.scanned = world.scanInvite("gus", invite.link);
    if (!invite.scanned) flash("The guest phone couldn't join (powered off, cut off, or already in).");
  },
  closeInvite: () => {
    invite = null;
  },
  pause: () => {
    paused = !paused;
  },
  speed: (s) => {
    speed = Number(s);
  },
  setup: (s) => {
    setup = s as Setup;
    newWorld();
  },
  net: (q) => {
    netQuality = q as typeof netQuality;
    applyNetwork();
  },
  reset: () => newWorld(),
  export: () => {
    const fx = exportFixture();
    const blob = new Blob([JSON.stringify(fx, null, 2) + "\n"], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `stream-session-sim-${setup}-${Math.round(world.t / 1000)}s.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  showAll: () => {
    showAll = !showAll;
  },
};

let flashText = "";
let flashUntil = 0;
function flash(text: string): void {
  flashText = text;
  flashUntil = performance.now() + 5000;
}

/** The trace so far as a sequence fixture, with every member's picture as expectations. */
export function exportFixture(): SequenceFixture {
  const desc = `Recorded in the stream-session handoff simulator (${setup === "none" ? "no server" : setup === "witness" ? "coordination server" : "coordination server, automatic failover"}), ${Math.round(world.t / 1000)} s.`;
  const n = world.steps.length;
  world.addExpectations();
  const withExpect = structuredClone(world.fixture(desc));
  world.steps.length = n;
  const plain = structuredClone(world.fixture(desc));
  let fx = withExpect;
  let verdict = verdictLine(replayFixture(withExpect).verdict);
  let note = "with every member's picture as expectations";
  if (verdict !== "follows the rules") {
    const v2 = verdictLine(replayFixture(plain).verdict);
    if (v2 === "follows the rules") {
      fx = plain;
      verdict = v2;
      note = "without expectations (a member's picture differs from the reference model's)";
    }
  }
  const bad = fx.steps.filter((s) => "msg" in s).map((s) => validate((s as { msg: unknown }).msg)).filter((e) => e.length).length;
  const msgs = fx.steps.filter((s) => "msg" in s).length;
  exportNote = `${fx.steps.length} steps, ${msgs} messages (${bad ? `${bad} invalid` : "all valid"}), ${note}. Re-enacted here: ${verdict}. `
    + "Check it with: python3 tools/stream_session.py sequence FILE";
  lastFixture = fx;
  return fx;
}

// ---------------------------------------------------------------- views

function deviceStatus(alias: string): string {
  const m = world.m(alias);
  const parts: string[] = [];
  const net = cut.has(alias) ? "cut off" : "connected";
  parts.push(`<div class="row"><span class="dot ${m.powered ? "on" : "off"}"></span>${m.powered ? "powered" : "power pulled"} · network ${tracked(`${alias}.net`, net)}</div>`);
  if (!m.powered) return parts.join("");
  const scopes: Scope[] = world.specs.get(alias)!.owner === "kim" ? world.hostScopes() : alias.startsWith("ari") ? ["show", ownerScope(world.owner("ari"))] : ["show"];
  for (const scope of scopes) {
    const s = m.scopes.get(scope);
    const v = m.view(scope);
    if (!s || v.epoch === null) {
      parts.push(`<div class="row dim">${scopeLabel(scope)}: not in the show yet</div>`);
      continue;
    }
    const role = m.leads(scope) ? "coordinating" : v.standby ? "standby" : s.leads !== null && s.suspended ? "woke up: lease expired" : "following";
    const lease = s.lease!;
    let timer = "";
    if (m.leads(scope)) timer = `renews every 4 s · lease ${secs(lease.valid_for_ms)} + lock-delay ${secs(lease.lock_delay_ms)}`;
    else if (s.rxT !== null) {
      const silent = world.t - s.rxT;
      const wait = lease.valid_for_ms + lease.lock_delay_ms;
      const pct = Math.min(100, (silent / wait) * 100);
      timer = `<span class="bar" title="silence vs. lease + lock-delay"><i style="width:${pct.toFixed(0)}%" class="${pct >= 100 ? "full" : pct > 60 ? "warn" : ""}"></i></span> last heard ${secs(silent)} ago`;
    }
    parts.push(`<div class="scope"><div class="row"><b>${scopeLabel(scope)}</b> ${role === "coordinating" ? '<span class="badge coord">coordinator</span>' : `<span class="badge">${role}</span>`}${v.conflict ? ' <span class="badge bad">two holders: conflict</span>' : ""}</div>`
      + `<div class="row mono">epoch ${tracked(`${alias}.${scope}.epoch`, String(v.epoch))} · holder ${tracked(`${alias}.${scope}.holder`, name(v.holder))} · ${tracked(`${alias}.${scope}.claimed`, lease.claimed)} · v${tracked(`${alias}.${scope}.version`, String(m.leads(scope) ? s.version : scope === "show" ? m.record?.version ?? 0 : m.ownerStates.get(scope)?.version ?? 0))}</div>`
      + `<div class="row small">${timer}</div>`);
    if (s.transferOut && !s.transferOut.handedSent) parts.push(`<div class="row small warn">handing over to ${name(s.transferOut.to)}: ${s.transferOut.ready ? "ready, handing" : "waiting for ready"}…</div>`);
    if (s.transferIn && !s.transferIn.handed) parts.push(`<div class="row small warn">taking over from ${name(s.transferIn.from)}: getting ready…</div>`);
    if (s.claim && !s.claim.granted) parts.push(`<div class="row small warn">claimed epoch ${s.claim.epoch} at the server, waiting…</div>`);
    const offer = m.takeoverOffer(scope);
    if (offer && scope === "show") parts.push(`<div class="prompt">${esc(offer.prompt.replace("The coordinator", name(offer.holder)))}</div>`);
    parts.push("</div>");
  }
  if (m.leads("show") && m.record) {
    const r = m.record;
    const hides = (r.hides ?? []).map((h) => `<span class="chip hide">${h.kind === "brb" ? "BRB" : h.kind === "off_air" ? `off air: ${feedName(h.feed!)}` : `privacy: ${feedName(h.feed!)}`}</span>`).join("");
    const feeds = r.feeds.map((f) => `<span class="chip ${f.on_air ? "air" : ""}">${feedName(f.feed)} ${f.on_air ? "on air" : "off air"} · ${f.arriving}</span>`).join("");
    parts.push(`<div class="row">output: ${tracked(`${alias}.showing`, r.output.showing === "program" ? "program" : "cover (BRB)")} ${hides}</div><div class="row">${feeds}</div>`);
  } else if (m.hides.size) {
    parts.push(`<div class="row small">knows hides: ${[...m.hides].map((k) => { const h = parseHideKey(k); return h.feed ? `${h.kind} ${feedName(h.feed)}` : h.kind; }).join(", ")}${m.sticky.size ? " (keeps them sticky)" : ""}</div>`);
  }
  const notes = m.notes.filter((n) => !/projection|^publish/.test(n.text)).slice(-2);
  if (notes.length) parts.push(`<div class="notes">${notes.map((n) => `${secs(n.t)} ${esc(n.text.replace(/owner:[0-9a-f]{16}/g, (sc) => scopeLabel(sc)).replace(/\b[0-9a-f]{16}\b/g, (id) => name(id)))}`).join("<br>")}</div>`);
  return parts.join("");
}

function deviceButtons(alias: string): string {
  const m = world.m(alias);
  const b: string[] = [];
  if (HOST.includes(alias) && m.powered && world.hostScopes().some((s) => m.takeoverOffer(s))) b.push(btn("tap", alias, "Take over here", "primary"));
  b.push(btn("power", alias, m.powered ? "Pull power" : "Power on", m.powered ? "" : "primary"));
  b.push(btn("cut", alias, cut.has(alias) ? "Restore network" : "Cut network link", cut.has(alias) ? "primary" : ""));
  return b.join("");
}

function btn(act: string, arg: string, label: string, cls = "", disabled = false): string {
  return `<button data-act="${act}" data-arg="${esc(arg)}" class="${cls}"${disabled ? " disabled" : ""}>${esc(label)}</button>`;
}

function projectionView(key: string, title: string): string {
  const p = projections.get(key);
  if (!p) return `<div class="proj"><div class="row small"><b>${esc(title)}</b></div><div class="row dim small">nothing received yet</div></div>`;
  const hot = performance.now() - (changedAt.get(`proj.${key}.${p.t}`) ?? (changedAt.set(`proj.${key}.${p.t}`, performance.now()), performance.now())) < 4000;
  const lines = [...p.flat].filter(([k]) => !NOISE.test(k)).map(([k, v]) => `<div class="${p.changed.has(k) && hot ? "add" : ""}">${esc(k)}: ${esc(v)}</div>`);
  for (const k of p.removed) if (hot) lines.push(`<div class="del">${esc(k)}</div>`);
  return `<div class="proj"><div class="row small"><b>${esc(title)}</b> <span class="badge">${esc(p.level)}</span> <span class="badge">location ${esc(p.location)}</span> <span class="dim">#${p.count} at ${secs(p.t)}</span></div><div class="json">${lines.join("")}</div></div>`;
}

function invariants(): string {
  const f = world.failures;
  const by = (r: string) => f.filter((x) => x.rule === r);
  const two = [...by("two-holders"), ...by("two-coordinators")];
  const leak = by("leak");
  const items = [
    [two.length === 0, two.length ? `two coordinators: ${two[0]!.detail}` : "one coordinator per scope and epoch"],
    [leak.length === 0, leak.length ? `leak: ${leak[0]!.detail}` : "nothing secret or ungranted reaches another owner"],
    [invalid.length === 0, invalid.length ? `invalid message: ${invalid[0]}` : `all ${checked} messages valid`],
    [by("peer").length === 0, by("peer").length ? by("peer")[0]!.detail : "no device saw a peer break a rule"],
  ] as const;
  const inForce = [...world.inForce].map((k) => { const h = parseHideKey(k); return h.feed ? `${h.kind} ${feedName(h.feed)}` : h.kind; });
  return items.map(([ok, text]) => `<span class="inv ${ok ? "ok" : "bad"}">${ok ? "✓" : "✗"} ${esc(text)}</span>`).join("")
    + `<span class="inv">hides in force: ${inForce.length ? esc(inForce.join(", ")) : "none"}</span>`;
}

function leaseTimeline(): string {
  return leaseEvents.slice(-14).reverse().map((e) => `<div class="${world.t - e.t < 4000 ? "add" : ""}"><span class="mono">${secs(e.t).padStart(7)}</span> ${esc(scopeLabel(e.scope))} <b>epoch ${e.epoch}</b> → ${esc(LABEL.get(e.holder) ?? e.holder)} <span class="dim">(${e.claimed})</span></div>`).join("");
}

function messageLog(): string {
  const rows = log.filter((e) => showAll || e.key).slice(-40).reverse();
  return rows.map((e) => `<div><span class="mono">${secs(e.t).padStart(7)}</span> ${esc(LABEL.get(e.from) ?? e.from)} → ${esc(e.to.length ? e.to.map((x) => LABEL.get(x) ?? x).join(", ") : "(sent)")} <b>${esc(e.type)}</b> <span class="dim">${esc(e.text)}</span></div>`).join("");
}

const html = new Map<string, string>();
function put(sel: string, content: string): void {
  if (html.get(sel) === content) return;
  html.set(sel, content);
  $(sel).innerHTML = content;
}

function render(): void {
  put("#clock", `t = ${secs(world.t)}${paused ? " · paused" : ""}`);
  put("#controls", [
    btn("pause", "", paused ? "Resume" : "Pause"),
    ...[1, 4, 10].map((s) => btn("speed", String(s), `${s}×`, speed === s ? "on" : "")),
    `<span class="sep"></span>`,
    ...([["none", "No server"], ["witness", "Coordination server"], ["af", "Server + auto failover"]] as const).map(([k, l]) => btn("setup", k, l, setup === k ? "on" : "")),
    `<span class="sep"></span>`,
    ...(["good", "flaky", "bad"] as const).map((q) => btn("net", q, `${q} network`, netQuality === q ? "on" : "")),
    `<span class="sep"></span>`,
    btn("reset", "", "Reset"),
    btn("export", "", "Export trace as fixture JSON", "primary"),
  ].join(""));
  put("#invariants", invariants());
  const leader = world.leaderOf("show");
  put("#streamer", [
    `<span class="lbl">Kim, the streamer:</span>`,
    btn("move", "pc", "Move to PC", "", leader === "pc"),
    btn("move", "phone", "Move to phone", "", leader === "phone"),
    btn("move", "box", "Move to box", "", leader === "box"),
    btn("brbOff", "", "BRB off (show more)"),
    btn("ariOnAir", "", "Ari back on air"),
    btn("invite", "", "Invite guest (QR)", "primary"),
  ].join(""));
  for (const a of ["pc", "phone", "box"]) {
    put(`#d-${a} .dyn`, deviceStatus(a));
    put(`#d-${a} .acts`, deviceButtons(a));
  }
  put("#d-collab .dyn", ["ari_phone", "ari_box", "gus_phone"].map((a) => `<div class="sub"><div class="row"><b>${esc(LABEL.get(a))}</b>${world.joinedAliases.has(a) ? "" : ' <span class="badge">not invited yet</span>'}</div>${deviceStatus(a)}<div class="acts">${deviceButtons(a)}</div></div>`).join("")
    + projectionView("ari_phone", "What Ari's phone sees of Kim's show (crew grant)")
    + projectionView("gus_phone", "What the guest sees (minimal grant)")
    + projectionView("kim", "What Kim's devices see of Ari (production, live location by Ari's consent)"));
  put("#d-collab .acts.top", [btn("privacy", "on", "Ari: privacy on"), btn("privacy", "off", "Ari: privacy off"), btn("ariMove", "", "Ari switches device")].join(""));
  put("#d-mod .dyn", deviceStatus("mo_pc") + projectionView("mo_pc", "What the moderator sees (crew grant)")
    + `<div class="row small">applied: ${esc(world.m("mo_pc").applied.slice(-3).map((x) => x.action).join(", ") || "–")}</div>`);
  put("#d-mod .acts", [btn("modHide", "", "Mod hide on incident (BRB)", "warn"), btn("modHideAri", "", "Hide Ari's cam", "warn"), deviceButtons("mo_pc")].join(""));
  const others = ["companion", ...(world.has("relay") ? ["relay"] : [])];
  put("#others", others.map((a) => `<div class="sub"><div class="row"><b>${esc(LABEL.get(a))}</b>${a === "relay" ? ` <span class="dim">witness: ${esc(world.m(a).witnessCore.snapshot().map((l) => `${scopeLabel(l.scope)} epoch ${l.epoch} → ${name(l.holder)}`).join("; ") || "no lease yet")}</span>` : ""}</div>${a === "relay" ? `<div class="row">${world.m(a).powered ? "running" : "down"} · network ${cut.has(a) ? "cut off" : "connected"}</div>` : deviceStatus(a)}<div class="acts">${deviceButtons(a)}</div></div>`).join(""));
  put("#leases", leaseTimeline());
  put("#log-head", `Messages ${btn("showAll", "", showAll ? "key messages only" : "show renewals, projections, sealed")}`);
  put("#log", messageLog());
  put("#invite", invite ? `<div class="qr">${invite.svg}</div><div><p><b>Invite for a guest</b>: minimal level, no location. The link carries a one-time token; it never goes into a message.</p><p class="mono small break">${esc(invite.link)}</p>${invite.scanned ? '<p class="ok">The guest phone joined.</p>' : btn("scan", "", "Guest phone scans the code", "primary")} ${btn("closeInvite", "", "Close")}</div>` : "");
  $("#invite").hidden = !invite;
  put("#export-note", exportNote ? esc(exportNote) : "");
  put("#flash", performance.now() < flashUntil ? esc(flashText) : "");
}

// ---------------------------------------------------------------- loop

let last = performance.now();
let acc = 0;
function loop(): void {
  const now = performance.now();
  const dt = Math.min(500, now - last);
  last = now;
  if (!paused) {
    acc += dt * speed;
    const whole = Math.floor(acc / 50) * 50;
    if (whole > 0) {
      world.run(whole);
      acc -= whole;
    }
  }
  render();
}

function act(a: string, arg = ""): void {
  const f = ACTIONS[a];
  if (!f) throw new Error(`no action ${a}`);
  f(arg);
  render();
}

declare global {
  interface Window {
    sim: {
      world: () => World;
      act: (a: string, arg?: string) => void;
      step: (ms: number) => void;
      pause: (p?: boolean) => void;
      exportFixture: () => SequenceFixture;
      lastFixture: () => SequenceFixture | null;
      leaseEvents: () => LeaseEvent[];
      projections: () => Record<string, { level: string; location: string; lines: string[] }>;
    };
  }
}

function boot(): void {
  newWorld();
  document.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button[data-act]") as HTMLButtonElement | null;
    if (!b || b.disabled) return;
    act(b.dataset.act!, b.dataset.arg ?? "");
  });
  window.sim = {
    world: () => world,
    act,
    step: (ms) => {
      world.run(ms);
      render();
    },
    pause: (p = true) => {
      paused = p;
      render();
    },
    exportFixture,
    lastFixture: () => lastFixture,
    leaseEvents: () => leaseEvents,
    projections: () => Object.fromEntries([...projections].map(([k, p]) => [k, { level: p.level, location: p.location, lines: [...p.flat].map(([a, b]) => `${a}: ${b}`) }])),
  };
  render();
  setInterval(loop, 100);
}

boot();

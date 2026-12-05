/**
 * Scenarios: the set-up every show goes through, the scripted stories from the spec,
 * and the seeded random chaos schedule.
 */
import { ownerScope, type Scope } from "../../typescript/src/types.ts";
import { World, type WorldOptions } from "./world.ts";

/** Go live on the PC, bring in the co-streamer, the guest and the moderator, put Ari on air. */
export function setUpShow(w: World): void {
  w.start("pc");
  w.run(1500);
  if (w.has("ari_phone")) {
    w.invite("ari", "co_streamer", { caps: ["show.view", "show.hide", "ingest.use"], level: "crew", location: "off", ingests: ["kim-guest-1"] });
    w.run(1500);
    w.consent("ari", ["feed.on_air", "feed.hide"], "production", "live");
    w.run(1500);
    w.showMore("on_air", "ari_cam");
    w.run(1000);
  }
  if (w.has("gus_phone")) {
    w.invite("gus", "guest", { caps: ["show.view"], level: "minimal", location: "off" });
    w.run(1000);
  }
  if (w.has("mo_pc")) {
    w.invite("mo", "helper", { caps: ["show.view", "show.hide"], level: "crew", location: "off" });
    w.run(1000);
  }
  w.run(5000);
}

/** The spec's own story: PC → phone → backpack box, a moderator hides on an incident, the streamer shows more. */
export function handoverStory(w: World): void {
  setUpShow(w);
  w.move("phone");
  w.run(6000);
  if (w.has("mo_pc")) w.hide("mo_pc", "brb_on");
  w.run(3000);
  w.move("box");
  w.run(6000);
  w.showMore("brb_off");
  w.run(5000);
}

/** Heal everything, power everything up, let it settle; tap a device if nobody coordinates. */
export function healAndSettle(w: World, strictTaps = true): void {
  w.net.defaults = { up: true, drop: 0, minDelay: 20, maxDelay: 120, dup: 0 };
  w.net.defaultsFor = undefined;
  w.net.healAll();
  for (const a of w.aliases()) {
    w.uplink.set(a, true);
    w.powerOn(a);
  }
  w.run(30000);
  for (let round = 0; round < 3; round++) {
    const missing = w.hostScopes().filter((s) => !w.leaderOf(s));
    if (!missing.length) break;
    // the streamer takes over on a device that's up to date with the show
    const candidates = ["box", "phone", "pc"].filter((a) => w.has(a) && w.m(a).powered && missing.some((s) => w.m(a).takeoverOffer(s)));
    const pick = candidates.find((a) => missing.every((s) => (w.m(a).scopes.get(s)?.epoch ?? 0) === w.maxEpoch(s))) ?? (strictTaps ? undefined : candidates[0]);
    if (pick) w.tap(pick, missing);
    w.run(30000);
  }
  // owner scopes of other owners heal the same way
  for (const o of ["ari"]) {
    if (!w.has(`${o}_phone`)) continue;
    const scope = ownerScope(w.owner(o));
    if (w.leaderOf(scope)) continue;
    const cand = [`${o}_box`, `${o}_phone`].find((a) => w.m(a).powered && w.m(a).takeoverOffer(scope) && (w.m(a).scopes.get(scope)?.epoch ?? 0) === w.maxEpoch(scope));
    if (cand) w.tap(cand, [scope]);
    w.run(30000);
  }
  w.run(10000);
}

export interface ChaosOptions extends WorldOptions {
  /** Simulated seconds of chaos before healing. */
  durationS?: number;
  /** Allow two taps for one epoch (manual-manual conflicts, allowed by the spec and flagged). */
  doubleTaps?: boolean;
}

export interface ChaosRun {
  world: World;
  events: string[];
}

type Action = { weight: number; run: () => boolean | void };

/** A seeded random show: set-up, then faults and user actions, then heal and settle. */
export function chaos(o: ChaosOptions): ChaosRun {
  const w = new World(o);
  const r = w.rand.fork("schedule");
  const events: string[] = [];
  const say = (s: string) => events.push(`${(w.t / 1000).toFixed(1)}s ${s}`);
  setUpShow(w);
  const host = ["pc", "phone", "box"];
  const everyone = w.aliases().filter((a) => w.m(a).kind !== "server");
  const serverAlias = w.aliases().find((a) => w.m(a).kind === "server");
  const durationMs = (o.durationS ?? 150) * 1000;
  const end = w.t + durationMs;
  const pendingHeals: { at: number; run: () => void }[] = [];
  const later = (ms: number, run: () => void) => pendingHeals.push({ at: w.t + ms, run });
  const af = w.opts.autoFailover;
  const busy = () => w.hostScopes().some((s) => w.transferInProgress(s));
  const linkable = (a: string, b: string) => !(af && (a === serverAlias || b === serverAlias));
  // background weather on every link for this seed: a little loss, jitter and duplication
  const weather = { up: true, drop: r.float() * 0.05, minDelay: 20, maxDelay: r.int(80, 300), dup: r.float() * 0.05 };
  w.net.defaults = weather;
  if (af && serverAlias) {
    const srv = w.id(serverAlias);
    w.net.defaultsFor = (from, to) => (from === srv || to === srv ? { drop: 0 } : {});
  }
  w.net.healAll();

  const actions: Action[] = [
    {
      weight: 4, run: () => {
        if (busy()) return false;
        const leader = w.leaderOf("show");
        const targets = host.filter((a) => a !== leader && w.m(a).powered);
        if (!leader || !targets.length) return false;
        const t = r.pick(targets);
        say(`move to ${t}`);
        return w.move(t);
      },
    },
    {
      weight: 3, run: () => {
        if (af && busy()) return false;
        const a = r.pick(everyone);
        const b = r.pick(everyone.filter((x) => x !== a));
        if (!linkable(a, b)) return false;
        say(`cut ${a} <-> ${b}`);
        w.net.cut(w.id(a), w.id(b));
        later(r.int(3000, 40000), () => { w.net.cut(w.id(a), w.id(b), true); say(`restore ${a} <-> ${b}`); });
      },
    },
    {
      weight: 2, run: () => {
        if (af && busy()) return false;
        const shuffled = [...everyone].sort(() => r.float() - 0.5);
        const k = r.int(1, shuffled.length - 1);
        const groups = [shuffled.slice(0, k), shuffled.slice(k)];
        say(`partition ${groups.map((g) => g.join(",")).join(" | ")}`);
        w.partition(groups);
        later(r.int(5000, 45000), () => { w.net.healAll(); say("partition healed"); });
      },
    },
    {
      weight: 3, run: () => {
        const a = r.pick(everyone);
        const b = r.pick(everyone.filter((x) => x !== a));
        if (!linkable(a, b)) return false;
        const drop = 0.1 + r.float() * 0.5;
        say(`asymmetric loss ${a} -> ${b} ${(drop * 100).toFixed(0)}%`);
        w.net.setLink(w.id(a), w.id(b), { drop });
        later(r.int(5000, 30000), () => w.net.setLink(w.id(a), w.id(b), { drop: 0 }));
      },
    },
    {
      weight: 2, run: () => {
        const a = r.pick(everyone);
        const b = r.pick(everyone.filter((x) => x !== a));
        const maxDelay = r.int(200, 800);
        const dup = r.float() * 0.3;
        say(`jitter ${a} -> ${b} up to ${maxDelay} ms, ${(dup * 100).toFixed(0)}% duplicates`);
        w.net.setLink(w.id(a), w.id(b), { minDelay: 20, maxDelay, dup });
        later(r.int(5000, 30000), () => w.net.setLink(w.id(a), w.id(b), { minDelay: 20, maxDelay: 120, dup: 0 }));
      },
    },
    {
      weight: 2, run: () => {
        if (af && busy()) return false;
        const a = r.pick(everyone);
        if (!w.m(a).powered) return false;
        say(`pull power on ${a}`);
        w.powerOff(a);
        later(r.int(3000, 60000), () => { w.powerOn(a); say(`${a} back on`); });
      },
    },
    {
      weight: 1, run: () => {
        // the coordinator itself dies (battery, cable): someone has to take over
        if (af && busy()) return false;
        const leader = w.leaderOf("show");
        if (!leader) return false;
        say(`pull power on ${leader} (coordinator)`);
        w.powerOff(leader);
        later(r.int(20000, 70000), () => { w.powerOn(leader); say(`${leader} back on`); });
      },
    },
    {
      weight: 1, run: () => {
        const a = r.pick(everyone);
        w.uplink.set(a, false);
        say(`uplink lost on ${a}`);
        later(r.int(3000, 20000), () => w.uplink.set(a, true));
      },
    },
    {
      weight: 2, run: () => {
        const who = ["mo_pc", "companion", "pc", "phone", "box"].filter((a) => w.has(a) && w.m(a).powered);
        if (!who.length) return false;
        const by = r.pick(who);
        const feed = r.chance(0.5) ? undefined : r.pick(["kim_cam", "ari_cam"].filter((f) => f !== "ari_cam" || w.has("ari_phone")));
        say(`${by} hides ${feed ?? "the show"}`);
        w.hide(by, feed ? "off_air" : "brb_on", feed);
      },
    },
    {
      weight: 1, run: () => {
        if (!w.inForce.size) return false;
        const h = r.pick([...w.inForce]);
        const [kind, feed] = h.split("|");
        const feedAlias = feed ? [...w.feeds].find(([, id]) => id === feed)?.[0] : undefined;
        say(`streamer shows more (${kind}${feedAlias ? " " + feedAlias : ""})`);
        return w.showMore(kind === "brb" ? "brb_off" : "on_air", feedAlias);
      },
    },
    {
      weight: 2, run: () => {
        // the streamer answers a takeover prompt
        for (const a of host) {
          if (!w.m(a).powered) continue;
          const offered = w.hostScopes().filter((s) => w.m(a).takeoverOffer(s));
          if (!offered.length) continue;
          const fresh = offered.filter((s) => (w.m(a).scopes.get(s)?.epoch ?? 0) === w.maxEpoch(s) && !w.transferInProgress(s)
            && !w.taps.some((x) => x.scope === s && (w.m(x.alias).scopes.get(s)?.epoch ?? 0) >= w.maxEpoch(s) && x.t > w.t - 60000));
          const scopes = o.doubleTaps ? offered : fresh;
          if (!scopes.length) continue;
          say(`tap take over on ${a}`);
          return w.tap(a, scopes);
        }
        return false;
      },
    },
  ];
  if (w.has("ari_phone")) {
    actions.push({
      weight: 1, run: () => {
        const scope = ownerScope(w.owner("ari")) as Scope;
        if (w.transferInProgress(scope)) return false;
        const leader = w.leaderOf(scope);
        const target = leader === "ari_phone" ? "ari_box" : "ari_phone";
        if (!w.m(target).powered) return false;
        say(`ari moves to ${target}`);
        return w.moveOwner("ari", target);
      },
    });
    actions.push({
      weight: 1, run: () => {
        const on = r.chance(0.6);
        const who = ["ari_phone", "ari_box"].filter((a) => w.m(a).powered);
        if (!who.length) return false;
        const by = r.pick(who);
        say(`${by} privacy ${on ? "on" : "off"}`);
        w.privacy(by, on);
      },
    });
  }
  const total = actions.reduce((s, a) => s + a.weight, 0);
  while (w.t < end) {
    w.run(r.int(1000, 6000));
    for (const h of pendingHeals.filter((x) => x.at <= w.t)) h.run();
    pendingHeals.splice(0, pendingHeals.length, ...pendingHeals.filter((x) => x.at > w.t));
    let pick = r.float() * total;
    for (const a of actions) {
      pick -= a.weight;
      if (pick <= 0) {
        a.run();
        break;
      }
    }
  }
  say("heal all");
  healAndSettle(w, !o.doubleTaps);
  w.checkSettled();
  w.addExpectations();
  return { world: w, events };
}

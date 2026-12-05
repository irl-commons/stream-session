/** Projections are cut down on the owner's side: whitelisted per level, location only as granted. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildProjection, forbiddenPaths, type CarrierStatus } from "../src/projection.ts";
import type { GrantMsg } from "../src/types.ts";
import { validate } from "../src/validate.ts";

const status: CarrierStatus = {
  state: "up", picture: "camera", installId: "inst-secret-0042", boot: "7c1e04a2", statusSeq: 812, kind: "box",
  generated: "2026-12-05T20:03:05.120Z", live: { state: "live", since: "2026-12-05T20:00:00Z" },
  findings: [{ code: "link.idle_connected", subject: { kind: "link", id: "wwan1", label: "HomeWiFi-Secret" }, status: "active", severity: "warning", confidence: "measured", since: "2026-12-05T20:02:41Z", still_live: true, evidence: [{ key: "link.tx_rate", value: 640, unit: "bit/s", window_ms: 20000 }] }],
  checked: [{ subject: { kind: "link", id: "wlan0", label: "HomeWiFi-Secret" }, state: "ok", as_of: "2026-12-05T20:03:05Z" }],
  ingest: "kim-guest-1", media: { codec: "hevc", width: 1920, height: 1080, fps: 30, bitrate_bps: 6000000 }, expectedGapMs: 800,
  location: { area: "Leipzig Südvorstadt", lat: 51.3201, lon: 12.3788, accuracy_m: 25, as_of: "2026-12-05T20:03:00Z" },
};

function grant(level: GrantMsg["level"], location: GrantMsg["location"]): GrantMsg {
  return {
    format: "stream-session", v: 0, type: "grant", session: "4bf92f3577b34da6a3ce929d0e0e4736", grant: "e4e4d5d5c6c6b7b7", invite: null, parent: null,
    issuer: "2b3c4d5e6f708192", holder: "1a2b3c4d5e6f7081", caps: ["feed.on_air"], level, location, ttl_ms: 600000, issued: "2026-12-05T20:00:00Z", renewal: 0, state: "active",
  };
}

function project(level: GrantMsg["level"], location: GrantMsg["location"], privacy: "on" | "off" = "off") {
  return buildProjection({
    session: "4bf92f3577b34da6a3ce929d0e0e4736", from: "2b3c4d5e6f708192", to: "1a2b3c4d5e6f7081", grant: grant(level, location), seq: 1,
    now: "2026-12-05T20:03:05Z", handover: "pending",
    feeds: [{ feed: "f2f2e3e3d4d4c5c5", state: "open", privacy, carrier: "b1b1c2c2d3d3e4e4", status }],
  });
}

const SECRETS = ["inst-secret-0042", "HomeWiFi-Secret", "Leipzig", "51.3201", "12.3788"];

test("every level and location combination is valid and carries nothing beyond its grant", () => {
  for (const level of ["minimal", "crew", "production"] as const) {
    for (const location of ["off", "area", "live"] as const) {
      const p = project(level, location);
      assert.deepEqual(validate(p), [], `${level}/${location}`);
      assert.deepEqual(forbiddenPaths(p), [], `${level}/${location}`);
      const text = JSON.stringify(p);
      assert.ok(!text.includes("inst-secret-0042"), "install ids never cross owners");
      assert.ok(!text.includes("HomeWiFi-Secret"), "subject labels never cross owners");
      if (location === "off") for (const s of ["Leipzig", "51.3201"]) assert.ok(!text.includes(s), `${level}/off leaks ${s}`);
      if (location === "area") assert.ok(text.includes("Leipzig") && !text.includes("51.3201"), "area: a place name, no coordinates");
      if (location === "live") assert.ok(text.includes("51.3201"), "live: coordinates");
    }
  }
});

test("minimal: up/down, picture, worst only; crew adds findings with an empty checked list; production adds the rest", () => {
  const min = project("minimal", "off").feeds[0]!;
  assert.deepEqual(Object.keys(min).sort(), ["feed", "picture", "state", "worst"]);
  assert.equal(min.worst, "warning");
  const crew = project("crew", "off").feeds[0]!;
  assert.deepEqual(Object.keys(crew).sort(), ["feed", "picture", "state", "status", "worst"]);
  assert.deepEqual(crew.status![0]!.checked, []);
  assert.equal(crew.status![0]!.source.id, "b1b1c2c2d3d3e4e4", "snapshots name the member id, not the install id");
  assert.equal(crew.status![0]!.session_id, "4bf92f3577b34da6a3ce929d0e0e4736");
  const prod = project("production", "off").feeds[0]!;
  assert.equal(prod.carrier_kind, "box");
  assert.deepEqual(prod.handover, { state: "pending", expected_gap_ms: 800 });
  assert.equal(prod.status![0]!.checked.length, 1);
  assert.ok(!JSON.stringify(prod).includes("HomeWiFi-Secret"));
});

test("privacy covers the picture at every level", () => {
  for (const level of ["minimal", "crew", "production"] as const) assert.equal(project(level, "off", "on").feeds[0]!.picture, "covered");
});

test("an owner can share less than the grant allows, never more", () => {
  const p = buildProjection({
    session: "4bf92f3577b34da6a3ce929d0e0e4736", from: "2b3c4d5e6f708192", to: "1a2b3c4d5e6f7081", grant: grant("crew", "area"), seq: 1, now: "x",
    handover: "none", feeds: [{ feed: "f2f2e3e3d4d4c5c5", state: "open", privacy: "off", carrier: "b1b1c2c2d3d3e4e4", status }],
    level: "production", location: "live",
  });
  assert.equal(p.level, "crew");
  assert.equal(p.shares_location, "area");
  assert.throws(() => project("none", "off"));
});

(() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  function __accessProp(key) {
    return this[key];
  }
  var __toCommonJS = (from) => {
    var entry = (__moduleCache ??= new WeakMap).get(from), desc;
    if (entry)
      return entry;
    entry = __defProp({}, "__esModule", { value: true });
    if (from && typeof from === "object" || typeof from === "function") {
      for (var key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(entry, key))
          __defProp(entry, key, {
            get: __accessProp.bind(from, key),
            enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
          });
    }
    __moduleCache.set(from, entry);
    return entry;
  };
  var __moduleCache;
  var __returnValue = (v) => v;
  function __exportSetter(name, newValue) {
    this[name] = __returnValue.bind(null, newValue);
  }
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, {
        get: all[name],
        enumerable: true,
        configurable: true,
        set: __exportSetter.bind(all, name)
      });
  };

  // simulator/src/main.ts
  var exports_main = {};
  __export(exports_main, {
    exportFixture: () => exportFixture
  });

  // packages/typescript/src/types.ts
  var LEVELS = ["none", "minimal", "crew", "production"];
  var LOCATION_MODES = ["off", "area", "live"];
  var HIDE_ACTIONS = new Set(["brb_on", "off_air", "privacy_on", "cancel_countdown"]);
  var SHOW_ACTIONS = new Set(["brb_on", "brb_off", "off_air", "on_air", "cancel_countdown", "go_live", "end"]);
  var OWNER_ACTIONS = new Set(["privacy_on", "privacy_off", "move_feed", "end_feed"]);
  var RELEASES = { brb_off: "brb", on_air: "off_air", privacy_off: "privacy" };
  var HIDE_KIND = { brb_on: "brb", off_air: "off_air", privacy_on: "privacy" };
  function base(type) {
    return { format: "stream-session", v: 0, type };
  }
  function levelRank(level) {
    return LEVELS.indexOf(level);
  }
  function locationRank(mode) {
    return LOCATION_MODES.indexOf(mode);
  }
  function scopeOwner(scope) {
    return scope === "show" ? null : scope.slice("owner:".length);
  }
  function ownerScope(owner) {
    return `owner:${owner}`;
  }

  // packages/typescript/src/book.ts
  class GrantSet {
    grants = new Map;
    put(msg, t) {
      const old = this.grants.get(msg.grant);
      if (old && old.msg.renewal > msg.renewal)
        return;
      this.grants.set(msg.grant, { msg, renewedT: t, revokedT: old?.revokedT ?? null });
    }
    get(id) {
      return this.grants.get(id);
    }
    revoke(id, t) {
      const out = [];
      const todo = [id];
      while (todo.length) {
        const gid = todo.pop();
        const g = this.grants.get(gid);
        if (!g || g.revokedT !== null)
          continue;
        g.revokedT = t;
        out.push(gid);
        for (const [k, v] of this.grants)
          if (v.msg.parent === gid)
            todo.push(k);
      }
      return out;
    }
    live(g, t, marginMs = 0, trustUnknownParents = false) {
      let cur = g;
      while (cur) {
        if (cur.revokedT !== null || t - cur.renewedT > cur.msg.ttl_ms - marginMs)
          return false;
        if (!cur.msg.parent)
          return true;
        const parent = this.grants.get(cur.msg.parent);
        if (!parent)
          return trustUnknownParents;
        cur = parent;
      }
      return true;
    }
    rootIssuer(g) {
      let cur = g;
      for (let i = 0;cur && i < 32; i++) {
        if (!cur.msg.parent)
          return cur.msg.issuer;
        cur = this.grants.get(cur.msg.parent);
      }
      return null;
    }
    liveCaps(about, holder, t, marginMs = 0) {
      const caps = new Set;
      for (const g of this.grants.values()) {
        if (g.msg.holder === holder && this.rootIssuer(g) === about && this.live(g, t, marginMs))
          for (const c of g.msg.caps)
            caps.add(c);
      }
      return caps;
    }
    has(about, holder, cap, t, marginMs = 0) {
      return this.liveCaps(about, holder, t, marginMs).has(cap);
    }
    everHad(about, holder, cap) {
      for (const g of this.grants.values())
        if (g.msg.issuer === about && g.msg.holder === holder && g.msg.caps.includes(cap))
          return true;
      return false;
    }
    issuedBy(issuer, t, marginMs = 0) {
      return [...this.grants.values()].filter((g) => g.msg.issuer === issuer && this.live(g, t, marginMs)).sort((a, b) => b.renewedT - a.renewedT);
    }
  }
  function within(child, parent) {
    const pc = new Set(parent.caps);
    const pi = new Set(parent.ingests ?? []);
    return child.caps.every((c) => pc.has(c)) && levelRank(child.level) <= levelRank(parent.level) && locationRank(child.location) <= locationRank(parent.location) && (child.ingests ?? []).every((i) => pi.has(i)) && child.ttl_ms <= parent.ttl_ms;
  }

  class OwnerBook {
    owner;
    devices = new Map;
    invites = new Map;
    grants = new GrantSet;
    joined = new Map;
    left = new Set;
    removedOwners = new Set;
    ownerRoles = new Map;
    ownerLabels = new Map;
    feeds = new Map;
    sessionKeys = new Map;
    keyGen = 0;
    rotationNeededAbove = null;
    transmittedRenewal = new Map;
    scopeSecrets = new Map;
    grantKeys = new Map;
    autoFailover = false;
    label;
    seenJoins = new Set;
    constructor(owner, label) {
      this.owner = owner;
      this.label = label;
    }
    addDevice(d) {
      this.devices.set(d.member, d);
    }
  }

  // packages/typescript/src/crypto.ts
  var enc = new TextEncoder;
  var dec = new TextDecoder;
  function utf8(s) {
    return enc.encode(s);
  }
  function fromUtf8(b) {
    return dec.decode(b);
  }
  function toHex(b) {
    let out = "";
    for (const x of b)
      out += x.toString(16).padStart(2, "0");
    return out;
  }
  function fromHex(s) {
    if (s.length % 2 !== 0 || /[^0-9a-fA-F]/.test(s))
      throw new Error("bad hex");
    const out = new Uint8Array(s.length / 2);
    for (let i = 0;i < out.length; i++)
      out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
    return out;
  }
  var B64U = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  function toBase64url(b) {
    let out = "";
    let i = 0;
    for (;i + 2 < b.length; i += 3) {
      const n = b[i] << 16 | b[i + 1] << 8 | b[i + 2];
      out += B64U[n >> 18 & 63] + B64U[n >> 12 & 63] + B64U[n >> 6 & 63] + B64U[n & 63];
    }
    if (i < b.length) {
      const n = b[i] << 16 | (i + 1 < b.length ? b[i + 1] : 0) << 8;
      out += B64U[n >> 18 & 63] + B64U[n >> 12 & 63];
      if (i + 1 < b.length)
        out += B64U[n >> 6 & 63];
    }
    return out;
  }
  function fromBase64url(s) {
    const out = [];
    let acc = 0;
    let bits = 0;
    for (const ch of s) {
      const v = B64U.indexOf(ch);
      if (v < 0)
        throw new Error("bad base64url");
      acc = acc << 6 | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out.push(acc >> bits & 255);
      }
    }
    return Uint8Array.from(out);
  }
  function concat(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
  function constantTimeEqual(a, b) {
    if (a.length !== b.length)
      return false;
    let d = 0;
    for (let i = 0;i < a.length; i++)
      d |= a[i] ^ b[i];
    return d === 0;
  }
  var K = new Uint32Array([
    1116352408,
    1899447441,
    3049323471,
    3921009573,
    961987163,
    1508970993,
    2453635748,
    2870763221,
    3624381080,
    310598401,
    607225278,
    1426881987,
    1925078388,
    2162078206,
    2614888103,
    3248222580,
    3835390401,
    4022224774,
    264347078,
    604807628,
    770255983,
    1249150122,
    1555081692,
    1996064986,
    2554220882,
    2821834349,
    2952996808,
    3210313671,
    3336571891,
    3584528711,
    113926993,
    338241895,
    666307205,
    773529912,
    1294757372,
    1396182291,
    1695183700,
    1986661051,
    2177026350,
    2456956037,
    2730485921,
    2820302411,
    3259730800,
    3345764771,
    3516065817,
    3600352804,
    4094571909,
    275423344,
    430227734,
    506948616,
    659060556,
    883997877,
    958139571,
    1322822218,
    1537002063,
    1747873779,
    1955562222,
    2024104815,
    2227730452,
    2361852424,
    2428436474,
    2756734187,
    3204031479,
    3329325298
  ]);
  function sha256(data) {
    const h = new Uint32Array([
      1779033703,
      3144134277,
      1013904242,
      2773480762,
      1359893119,
      2600822924,
      528734635,
      1541459225
    ]);
    const bitLen = data.length * 8;
    const padded = new Uint8Array(data.length + 9 + 63 >> 6 << 6);
    padded.set(data);
    padded[data.length] = 128;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, Math.floor(bitLen / 4294967296));
    view.setUint32(padded.length - 4, bitLen >>> 0);
    const w = new Uint32Array(64);
    for (let off = 0;off < padded.length; off += 64) {
      for (let i = 0;i < 16; i++)
        w[i] = view.getUint32(off + 4 * i);
      for (let i = 16;i < 64; i++) {
        const a = w[i - 15];
        const b = w[i - 2];
        const s0 = (a >>> 7 | a << 25) ^ (a >>> 18 | a << 14) ^ a >>> 3;
        const s1 = (b >>> 17 | b << 15) ^ (b >>> 19 | b << 13) ^ b >>> 10;
        w[i] = w[i - 16] + s0 + w[i - 7] + s1 >>> 0;
      }
      let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (let i = 0;i < 64; i++) {
        const S1 = (e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7);
        const ch = e & f ^ ~e & g;
        const t1 = hh + S1 + ch + K[i] + w[i] >>> 0;
        const S0 = (a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10);
        const maj = a & b ^ a & c ^ b & c;
        const t2 = S0 + maj >>> 0;
        hh = g;
        g = f;
        f = e;
        e = d + t1 >>> 0;
        d = c;
        c = b;
        b = a;
        a = t1 + t2 >>> 0;
      }
      h[0] = h[0] + a >>> 0;
      h[1] = h[1] + b >>> 0;
      h[2] = h[2] + c >>> 0;
      h[3] = h[3] + d >>> 0;
      h[4] = h[4] + e >>> 0;
      h[5] = h[5] + f >>> 0;
      h[6] = h[6] + g >>> 0;
      h[7] = h[7] + hh >>> 0;
    }
    const out = new Uint8Array(32);
    const ov = new DataView(out.buffer);
    for (let i = 0;i < 8; i++)
      ov.setUint32(4 * i, h[i]);
    return out;
  }
  function hmacSha256(key, data) {
    let k = key.length > 64 ? sha256(key) : key;
    const block = new Uint8Array(64);
    block.set(k);
    const ipad = block.map((x) => x ^ 54);
    const opad = block.map((x) => x ^ 92);
    k = sha256(concat(ipad, data));
    return sha256(concat(opad, k));
  }
  function hkdfSha256(ikm, salt, info, length) {
    const prk = hmacSha256(salt.length ? salt : new Uint8Array(32), ikm);
    const out = new Uint8Array(length);
    let prev = new Uint8Array(0);
    let filled = 0;
    for (let i = 1;filled < length; i++) {
      prev = hmacSha256(prk, concat(prev, info, Uint8Array.of(i)));
      out.set(prev.subarray(0, Math.min(prev.length, length - filled)), filled);
      filled += prev.length;
    }
    return out;
  }
  function rotl(x, n) {
    return x << n | x >>> 32 - n;
  }
  function chachaBlock(key, counter, nonce, out) {
    const s = new Uint32Array(16);
    s[0] = 1634760805;
    s[1] = 857760878;
    s[2] = 2036477234;
    s[3] = 1797285236;
    s.set(key, 4);
    s[12] = counter >>> 0;
    s.set(nonce, 13);
    const x = Uint32Array.from(s);
    const qr = (a, b, c, d) => {
      x[a] = x[a] + x[b] | 0;
      x[d] = rotl(x[d] ^ x[a], 16);
      x[c] = x[c] + x[d] | 0;
      x[b] = rotl(x[b] ^ x[c], 12);
      x[a] = x[a] + x[b] | 0;
      x[d] = rotl(x[d] ^ x[a], 8);
      x[c] = x[c] + x[d] | 0;
      x[b] = rotl(x[b] ^ x[c], 7);
    };
    for (let i = 0;i < 10; i++) {
      qr(0, 4, 8, 12);
      qr(1, 5, 9, 13);
      qr(2, 6, 10, 14);
      qr(3, 7, 11, 15);
      qr(0, 5, 10, 15);
      qr(1, 6, 11, 12);
      qr(2, 7, 8, 13);
      qr(3, 4, 9, 14);
    }
    const dv = new DataView(out.buffer, out.byteOffset, 64);
    for (let i = 0;i < 16; i++)
      dv.setUint32(4 * i, x[i] + s[i] >>> 0, true);
  }
  function words(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.length);
    const out = new Uint32Array(b.length / 4);
    for (let i = 0;i < out.length; i++)
      out[i] = dv.getUint32(4 * i, true);
    return out;
  }
  function chacha20(key, nonce, counter, data) {
    if (key.length !== 32 || nonce.length !== 12)
      throw new Error("chacha20: bad key or nonce length");
    const k = words(key);
    const n = words(nonce);
    const out = new Uint8Array(data.length);
    const block = new Uint8Array(64);
    for (let off = 0, c = counter;off < data.length; off += 64, c++) {
      chachaBlock(k, c, n, block);
      const len = Math.min(64, data.length - off);
      for (let i = 0;i < len; i++)
        out[off + i] = data[off + i] ^ block[i];
    }
    return out;
  }
  var P1305 = (1n << 130n) - 5n;
  function leBig(b) {
    let n = 0n;
    for (let i = b.length - 1;i >= 0; i--)
      n = n << 8n | BigInt(b[i]);
    return n;
  }
  function poly1305(key, msg) {
    const r = leBig(key.subarray(0, 16)) & 0x0ffffffc0ffffffc0ffffffc0fffffffn;
    const s = leBig(key.subarray(16, 32));
    let acc = 0n;
    for (let off = 0;off < msg.length; off += 16) {
      const chunk = msg.subarray(off, Math.min(off + 16, msg.length));
      const n = leBig(chunk) + (1n << BigInt(8 * chunk.length));
      acc = (acc + n) * r % P1305;
    }
    acc = acc + s & (1n << 128n) - 1n;
    const out = new Uint8Array(16);
    for (let i = 0;i < 16; i++) {
      out[i] = Number(acc & 0xffn);
      acc >>= 8n;
    }
    return out;
  }
  function pad16(n) {
    return new Uint8Array((16 - n % 16) % 16);
  }
  function le64(n) {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, BigInt(n), true);
    return out;
  }
  function aeadTag(key, nonce, aad, ct) {
    const otk = chacha20(key, nonce, 0, new Uint8Array(32));
    const mac = concat(aad, pad16(aad.length), ct, pad16(ct.length), le64(aad.length), le64(ct.length));
    return poly1305(otk, mac);
  }
  function aeadSeal(key, nonce, plaintext, aad) {
    const ct = chacha20(key, nonce, 1, plaintext);
    return concat(ct, aeadTag(key, nonce, aad, ct));
  }
  function aeadOpen(key, nonce, sealed, aad) {
    if (sealed.length < 16)
      return null;
    const ct = sealed.subarray(0, sealed.length - 16);
    const tag = sealed.subarray(sealed.length - 16);
    if (!constantTimeEqual(tag, aeadTag(key, nonce, aad, ct)))
      return null;
    return chacha20(key, nonce, 1, ct);
  }

  // packages/typescript/src/keys.ts
  function newSessionId(rand) {
    return toHex(rand.bytes(16));
  }
  function newShortId(rand) {
    return toHex(rand.bytes(8));
  }
  function newKey(rand) {
    return rand.bytes(32);
  }
  function newInviteToken(rand) {
    return "sst0_" + toBase64url(rand.bytes(32));
  }
  function lookupFor(sessionKeyGen0) {
    return toHex(hkdfSha256(sessionKeyGen0, new Uint8Array(0), utf8("stream-session v0 lookup"), 16));
  }
  function sealKey(sessionKey) {
    return hkdfSha256(sessionKey, new Uint8Array(0), utf8("stream-session v0 seal"), 32);
  }
  function claimKey(scopeSecret, scope) {
    return hkdfSha256(scopeSecret, new Uint8Array(0), utf8("stream-session v0 claim|" + scope), 32);
  }
  function claimProof(key, lookup, scope, epoch, member) {
    return toHex(hmacSha256(key, utf8(`stream-session v0 claim|${lookup}|${scope}|${epoch}|${member}`)));
  }
  function verifyClaimProof(key, lookup, scope, epoch, member, proof) {
    if (!/^[0-9a-f]{64}$/.test(proof))
      return false;
    return constantTimeEqual(fromHex(proof), fromHex(claimProof(key, lookup, scope, epoch, member)));
  }
  function joinProof(token, session, invite, member) {
    return toHex(hmacSha256(utf8(token), utf8(`stream-session v0 join|${session}|${invite}|${member}`)));
  }
  function verifyJoinProof(token, session, invite, member, proof) {
    if (!/^[0-9a-f]{64}$/.test(proof))
      return false;
    return constantTimeEqual(fromHex(proof), fromHex(joinProof(token, session, invite, member)));
  }
  function inviteLink(session, invite, token, server) {
    const r = server ? `&r=${encodeURIComponent(server)}` : "";
    return `stream-session:0?s=${session}&i=${invite}&t=${token}${r}`;
  }
  function parseInviteLink(link) {
    const m = /^stream-session:0\?(.*)$/.exec(link);
    if (!m)
      throw new Error("not a stream-session invite link");
    const params = new Map;
    for (const part of m[1].split("&")) {
      const i = part.indexOf("=");
      if (i > 0)
        params.set(part.slice(0, i), decodeURIComponent(part.slice(i + 1)));
    }
    const session = params.get("s");
    const invite = params.get("i");
    const token = params.get("t");
    if (!session || !invite || !token)
      throw new Error("invite link misses s, i or t");
    const server = params.get("r");
    return server ? { session, invite, token, server } : { session, invite, token };
  }
  function sealedAad(env) {
    const { format, v, type, lookup, scope, epoch, key_gen, to, alg, nonce } = env;
    return utf8(JSON.stringify({ format, v, type, lookup, scope, epoch, key_gen, to, alg, nonce }));
  }
  function seal(message, p, rand) {
    const k = p.to === "all" ? sealKey(p.key) : p.key;
    const env = {
      format: "stream-session",
      v: 0,
      type: "sealed",
      lookup: p.lookup,
      scope: p.scope,
      epoch: p.epoch,
      key_gen: p.keyGen,
      to: p.to,
      alg: "chacha20-poly1305",
      nonce: toBase64url(rand.bytes(12))
    };
    const ct = aeadSeal(k, fromBase64url(env.nonce), utf8(JSON.stringify(message)), sealedAad(env));
    return { ...env, ct: toBase64url(ct) };
  }
  function open(env, key) {
    const k = env.to === "all" ? sealKey(key) : key;
    const { ct, ...rest } = env;
    const plain = aeadOpen(k, fromBase64url(env.nonce), fromBase64url(ct), sealedAad(rest));
    if (!plain)
      return null;
    try {
      return JSON.parse(fromUtf8(plain));
    } catch {
      return null;
    }
  }

  // packages/typescript/src/projection.ts
  var SEVERITY = { info: 1, warning: 2, critical: 3 };
  function worstOf(findings, state) {
    if (state === null || state === "unknown")
      return "unknown";
    let w = 0;
    for (const f of findings)
      if (f.status === "active")
        w = Math.max(w, SEVERITY[f.severity] ?? 0);
    return w === 3 ? "critical" : w === 2 ? "warning" : w === 1 ? "info" : "none";
  }
  function crossOwnerSnapshot(session, carrier, s, withChecked) {
    const snap = {
      format: "stream-status",
      v: 0,
      source: { id: carrier, ...s.boot ? { boot: s.boot } : {}, ...s.statusSeq !== undefined ? { seq: s.statusSeq } : {} },
      ...s.generated ? { generated: s.generated } : {},
      valid_for_ms: 12000,
      ...s.live ? { live: { state: s.live.state, ...s.live.since ? { since: s.live.since } : {} } } : {},
      findings: s.findings.map((f) => ({
        code: f.code,
        subject: { kind: f.subject.kind, id: f.subject.id },
        status: f.status,
        severity: f.severity,
        ...f.confidence ? { confidence: f.confidence } : {},
        ...f.since ? { since: f.since } : {},
        ...f.still_live !== undefined ? { still_live: f.still_live } : {},
        ...f.evidence ? { evidence: f.evidence.map((e) => ({ key: e.key, value: e.value, ...e.unit ? { unit: e.unit } : {}, ...e.window_ms !== undefined ? { window_ms: e.window_ms } : {} })) } : {}
      })),
      checked: withChecked ? s.checked.map((c) => ({ subject: { kind: c.subject.kind, id: c.subject.id }, state: c.state, as_of: c.as_of })) : [],
      session_id: session
    };
    return snap;
  }
  function minLevel(a, b) {
    return levelRank(a) <= levelRank(b) ? a : b;
  }
  function minLocation(a, b) {
    return locationRank(a) <= locationRank(b) ? a : b;
  }
  function buildProjection(p) {
    if (p.grant.level === "none")
      throw new Error("a grant at level none gets no projection");
    const level = minLevel(p.level ?? p.grant.level, p.grant.level);
    const share = minLocation(p.location ?? p.grant.location, p.grant.location);
    const rank = levelRank(level);
    const feeds = [];
    let located;
    for (const f of p.feeds) {
      const s = f.status;
      const covered = f.privacy === "on";
      const state = f.state === "closed" ? "down" : s ? s.state : "unknown";
      const picture = covered ? "covered" : s ? s.picture : "unknown";
      const out = { feed: f.feed, state, picture, worst: worstOf(s?.findings ?? [], s ? state : null) };
      if (s && f.carrier && rank >= levelRank("crew"))
        out.status = [crossOwnerSnapshot(p.session, f.carrier, s, rank >= levelRank("production"))];
      if (s && rank >= levelRank("production")) {
        out.carrier_kind = s.kind;
        out.handover = p.handover === "none" ? { state: "none" } : { state: p.handover, ...s.expectedGapMs !== undefined ? { expected_gap_ms: s.expectedGapMs } : {} };
        if (s.ingest)
          out.ingest = s.ingest;
        if (s.media)
          out.media = { ...s.media };
      }
      if (s?.location && !located)
        located = s.location;
      feeds.push(out);
    }
    const msg = {
      ...base("projection"),
      session: p.session,
      from: p.from,
      to: p.to,
      grant: p.grant.grant,
      level,
      shares_location: share,
      seq: p.seq,
      valid_for_ms: p.validForMs ?? 12000,
      feeds
    };
    if (share !== "off" && located) {
      const loc = share === "area" ? located.area ? { mode: "area", area: located.area, as_of: located.as_of } : null : located.lat !== undefined && located.lon !== undefined ? { mode: "live", lat: located.lat, lon: located.lon, ...located.accuracy_m !== undefined ? { accuracy_m: located.accuracy_m } : {}, as_of: located.as_of } : null;
      if (loc)
        msg.location = loc;
    }
    return msg;
  }
  function forbiddenPaths(msg) {
    const bad = [];
    const rank = levelRank(msg.level);
    msg.feeds.forEach((f, i) => {
      if (rank < levelRank("crew") && f.status)
        bad.push(`feeds/${i}/status`);
      if (rank < levelRank("production")) {
        for (const k of ["carrier_kind", "handover", "ingest", "media"])
          if (f[k] !== undefined)
            bad.push(`feeds/${i}/${k}`);
        for (const [j, s] of (f.status ?? []).entries())
          if (s.checked.length)
            bad.push(`feeds/${i}/status/${j}/checked`);
      }
    });
    if (msg.shares_location === "off" && msg.location)
      bad.push("location");
    if (msg.location && msg.location.mode === "area" && (msg.location.lat !== undefined || msg.location.lon !== undefined))
      bad.push("location/lat");
    return bad;
  }
  // schema/stream-session.v0.schema.json
  var stream_session_v0_schema_default = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://irlcommons.org/schemas/stream-session/v0.json",
    title: "stream-session message, v0 (draft)",
    description: "Every stream-session v0 message: the session record, owner state, invites, grants, membership, lease and transfer messages, orders, projections and sealed envelopes. Producer schema: extension fields must start with x_<owner>_. Readers must also accept unknown fields (spec section 11). The checks this schema can't express are in tools/stream_session.py.",
    type: "object",
    required: [
      "format",
      "v",
      "type"
    ],
    properties: {
      format: {
        const: "stream-session"
      },
      v: {
        const: 0
      },
      type: {
        enum: [
          "record",
          "owner_state",
          "invite",
          "join",
          "grant",
          "revoke",
          "leave",
          "hello",
          "unknown_member",
          "transfer",
          "ready",
          "handed",
          "moved",
          "claim",
          "claim_result",
          "order",
          "projection",
          "sealed"
        ]
      }
    },
    allOf: [
      {
        if: {
          properties: {
            type: {
              const: "record"
            }
          }
        },
        then: {
          $ref: "#/$defs/record"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "owner_state"
            }
          }
        },
        then: {
          $ref: "#/$defs/owner_state"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "invite"
            }
          }
        },
        then: {
          $ref: "#/$defs/invite"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "join"
            }
          }
        },
        then: {
          $ref: "#/$defs/join"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "grant"
            }
          }
        },
        then: {
          $ref: "#/$defs/grant"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "revoke"
            }
          }
        },
        then: {
          $ref: "#/$defs/revoke"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "leave"
            }
          }
        },
        then: {
          $ref: "#/$defs/leave"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "hello"
            }
          }
        },
        then: {
          $ref: "#/$defs/hello"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "unknown_member"
            }
          }
        },
        then: {
          $ref: "#/$defs/unknown_member"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "transfer"
            }
          }
        },
        then: {
          $ref: "#/$defs/transfer"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "ready"
            }
          }
        },
        then: {
          $ref: "#/$defs/ready"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "handed"
            }
          }
        },
        then: {
          $ref: "#/$defs/handed"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "moved"
            }
          }
        },
        then: {
          $ref: "#/$defs/moved"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "claim"
            }
          }
        },
        then: {
          $ref: "#/$defs/claim"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "claim_result"
            }
          }
        },
        then: {
          $ref: "#/$defs/claim_result"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "order"
            }
          }
        },
        then: {
          $ref: "#/$defs/order"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "projection"
            }
          }
        },
        then: {
          $ref: "#/$defs/projection"
        }
      },
      {
        if: {
          properties: {
            type: {
              const: "sealed"
            }
          }
        },
        then: {
          $ref: "#/$defs/sealed"
        }
      }
    ],
    $defs: {
      session_id: {
        type: "string",
        pattern: "^[0-9a-f]{32}$"
      },
      lookup: {
        type: "string",
        pattern: "^[0-9a-f]{32}$"
      },
      short_id: {
        type: "string",
        pattern: "^[0-9a-f]{16}$"
      },
      endpoint_id: {
        type: "string",
        pattern: "^[A-Za-z0-9_-]{4,64}$"
      },
      scope: {
        type: "string",
        pattern: "^(show|owner:[0-9a-f]{16})$"
      },
      epoch: {
        type: "integer",
        minimum: 1,
        maximum: 9007199254740991
      },
      counter: {
        type: "integer",
        minimum: 0,
        maximum: 9007199254740991
      },
      datetime: {
        type: "string",
        pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$"
      },
      label: {
        type: "string",
        minLength: 1,
        maxLength: 64
      },
      proof: {
        type: "string",
        pattern: "^[0-9a-f]{64}$"
      },
      level: {
        enum: [
          "minimal",
          "crew",
          "production"
        ]
      },
      grant_level: {
        enum: [
          "none",
          "minimal",
          "crew",
          "production"
        ]
      },
      location_mode: {
        enum: [
          "off",
          "area",
          "live"
        ]
      },
      device_kind: {
        enum: [
          "box",
          "phone",
          "pc",
          "companion",
          "hub",
          "server",
          "other"
        ]
      },
      show_cap: {
        enum: [
          "show.view",
          "show.hide",
          "show.mix"
        ]
      },
      cap: {
        enum: [
          "show.view",
          "show.hide",
          "show.mix",
          "feed.contribute",
          "feed.on_air",
          "feed.hide",
          "ingest.use",
          "grant.attenuate"
        ]
      },
      lease: {
        description: "Who coordinates one scope, in which epoch, and for how long a reader may believe it.",
        type: "object",
        required: [
          "scope",
          "epoch",
          "holder",
          "claimed",
          "valid_for_ms",
          "lock_delay_ms"
        ],
        properties: {
          scope: {
            $ref: "#/$defs/scope"
          },
          epoch: {
            $ref: "#/$defs/epoch"
          },
          holder: {
            $ref: "#/$defs/short_id"
          },
          claimed: {
            enum: [
              "start",
              "transfer",
              "manual",
              "witness"
            ]
          },
          valid_for_ms: {
            type: "integer",
            minimum: 5000,
            maximum: 60000
          },
          lock_delay_ms: {
            type: "integer",
            minimum: 5000,
            maximum: 60000
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      record: {
        description: "The show's shared state, held by the show coordinator (the mixer) and sent in full to every member.",
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "lease",
          "version",
          "seq",
          "key_gen",
          "output",
          "owners",
          "members",
          "feeds"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          previous: {
            oneOf: [
              {
                $ref: "#/$defs/session_id"
              },
              {
                type: "null"
              }
            ]
          },
          lease: {
            allOf: [
              {
                $ref: "#/$defs/lease"
              },
              {
                properties: {
                  scope: {
                    const: "show"
                  }
                }
              }
            ]
          },
          version: {
            $ref: "#/$defs/counter"
          },
          seq: {
            $ref: "#/$defs/counter"
          },
          key_gen: {
            $ref: "#/$defs/counter"
          },
          output: {
            $ref: "#/$defs/output"
          },
          owners: {
            type: "array",
            minItems: 1,
            maxItems: 32,
            items: {
              $ref: "#/$defs/owner_entry"
            }
          },
          members: {
            type: "array",
            minItems: 1,
            maxItems: 128,
            items: {
              $ref: "#/$defs/member"
            }
          },
          feeds: {
            type: "array",
            maxItems: 64,
            items: {
              $ref: "#/$defs/feed"
            }
          },
          ingests: {
            type: "array",
            maxItems: 32,
            items: {
              $ref: "#/$defs/ingest"
            }
          },
          hides: {
            type: "array",
            maxItems: 64,
            items: {
              $ref: "#/$defs/hide"
            }
          },
          released: {
            description: "Hide actions a show-more released (witness amendment), most recent last. A released hide never comes back.",
            type: "array",
            maxItems: 64,
            uniqueItems: true,
            items: {
              $ref: "#/$defs/hide_id"
            }
          },
          reach: {
            type: "array",
            maxItems: 8,
            items: {
              $ref: "#/$defs/reach"
            }
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      output: {
        description: "The show's platform output, in stream-status terms: live means delivered, whatever the picture is.",
        type: "object",
        required: [
          "state",
          "showing",
          "since"
        ],
        properties: {
          state: {
            enum: [
              "live",
              "not_live",
              "unknown"
            ]
          },
          showing: {
            enum: [
              "program",
              "cover",
              "unknown"
            ]
          },
          since: {
            oneOf: [
              {
                $ref: "#/$defs/datetime"
              },
              {
                type: "null"
              }
            ]
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      owner_entry: {
        type: "object",
        required: [
          "owner",
          "role",
          "state"
        ],
        properties: {
          owner: {
            $ref: "#/$defs/short_id"
          },
          role: {
            enum: [
              "host",
              "co_streamer",
              "guest",
              "helper"
            ]
          },
          state: {
            enum: [
              "joined",
              "left",
              "removed"
            ]
          },
          label: {
            $ref: "#/$defs/label"
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      member: {
        description: "One device or service in this show. The member id is new per show, so it can't be followed from show to show.",
        type: "object",
        required: [
          "member",
          "owner",
          "kind",
          "caps",
          "state"
        ],
        properties: {
          member: {
            $ref: "#/$defs/short_id"
          },
          owner: {
            oneOf: [
              {
                $ref: "#/$defs/short_id"
              },
              {
                type: "null"
              }
            ]
          },
          kind: {
            $ref: "#/$defs/device_kind"
          },
          caps: {
            type: "array",
            maxItems: 3,
            uniqueItems: true,
            items: {
              $ref: "#/$defs/show_cap"
            }
          },
          state: {
            enum: [
              "joined",
              "left",
              "removed"
            ]
          },
          grant: {
            oneOf: [
              {
                $ref: "#/$defs/short_id"
              },
              {
                type: "null"
              }
            ]
          },
          serves: {
            type: "array",
            maxItems: 2,
            uniqueItems: true,
            items: {
              enum: [
                "witness",
                "relay"
              ]
            }
          },
          heard_ms_ago: {
            $ref: "#/$defs/counter"
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      feed: {
        description: "One contribution slot in the show. Show-side facts only: what the mixer sees at its own ingest.",
        type: "object",
        required: [
          "feed",
          "owner",
          "carrier",
          "state",
          "arriving",
          "on_air"
        ],
        properties: {
          feed: {
            $ref: "#/$defs/short_id"
          },
          owner: {
            $ref: "#/$defs/short_id"
          },
          carrier: {
            oneOf: [
              {
                $ref: "#/$defs/short_id"
              },
              {
                type: "null"
              }
            ]
          },
          state: {
            enum: [
              "open",
              "closed"
            ]
          },
          arriving: {
            enum: [
              "up",
              "down",
              "unknown"
            ]
          },
          on_air: {
            type: "boolean"
          },
          ingest: {
            $ref: "#/$defs/endpoint_id"
          },
          label: {
            $ref: "#/$defs/label"
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      ingest: {
        description: "A receiving endpoint named by its non-secret id. Credentials for it never appear here.",
        type: "object",
        required: [
          "ingest",
          "owner",
          "protocol",
          "shared"
        ],
        properties: {
          ingest: {
            $ref: "#/$defs/endpoint_id"
          },
          owner: {
            $ref: "#/$defs/short_id"
          },
          protocol: {
            enum: [
              "srt",
              "srtla",
              "rtmp",
              "whip",
              "rist",
              "other"
            ]
          },
          shared: {
            type: "boolean"
          },
          feeds: {
            type: "array",
            maxItems: 16,
            uniqueItems: true,
            items: {
              $ref: "#/$defs/short_id"
            }
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      hide: {
        type: "object",
        required: [
          "kind",
          "by",
          "since"
        ],
        properties: {
          kind: {
            enum: [
              "brb",
              "privacy",
              "off_air"
            ]
          },
          feed: {
            $ref: "#/$defs/short_id"
          },
          by: {
            $ref: "#/$defs/short_id"
          },
          since: {
            $ref: "#/$defs/datetime"
          },
          hide_ids: {
            type: "array",
            minItems: 1,
            maxItems: 16,
            uniqueItems: true,
            items: {
              $ref: "#/$defs/hide_id"
            }
          }
        },
        allOf: [
          {
            if: {
              properties: {
                kind: {
                  const: "brb"
                }
              }
            },
            then: {
              not: {
                required: [
                  "feed"
                ]
              }
            },
            else: {
              required: [
                "feed"
              ]
            }
          }
        ],
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      reach: {
        type: "object",
        required: [
          "via"
        ],
        properties: {
          via: {
            enum: [
              "lan",
              "server"
            ]
          },
          service: {
            type: "string",
            pattern: "^_[a-z0-9-]{1,15}\\._tcp$"
          },
          url: {
            type: "string",
            pattern: "^wss://[A-Za-z0-9.-]+(:[0-9]{1,5})?/[A-Za-z0-9/_-]*$",
            maxLength: 256
          }
        },
        allOf: [
          {
            if: {
              properties: {
                via: {
                  const: "lan"
                }
              }
            },
            then: {
              required: [
                "service"
              ],
              not: {
                required: [
                  "url"
                ]
              }
            }
          },
          {
            if: {
              properties: {
                via: {
                  const: "server"
                }
              }
            },
            then: {
              required: [
                "url"
              ],
              not: {
                required: [
                  "service"
                ]
              }
            }
          }
        ],
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      owner_state: {
        description: "One owner's own coordination state. Sent only to that owner's own devices.",
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "owner",
          "lease",
          "version",
          "seq",
          "feeds",
          "devices",
          "auto_failover"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          owner: {
            $ref: "#/$defs/short_id"
          },
          lease: {
            $ref: "#/$defs/lease"
          },
          version: {
            $ref: "#/$defs/counter"
          },
          seq: {
            $ref: "#/$defs/counter"
          },
          feeds: {
            type: "array",
            maxItems: 16,
            items: {
              type: "object",
              required: [
                "feed",
                "carrier",
                "state",
                "privacy"
              ],
              properties: {
                feed: {
                  $ref: "#/$defs/short_id"
                },
                carrier: {
                  oneOf: [
                    {
                      $ref: "#/$defs/short_id"
                    },
                    {
                      type: "null"
                    }
                  ]
                },
                state: {
                  enum: [
                    "open",
                    "closed"
                  ]
                },
                privacy: {
                  enum: [
                    "on",
                    "off"
                  ]
                }
              },
              patternProperties: {
                "^x_[a-z0-9]+_[a-z0-9_]+$": true
              },
              additionalProperties: false
            }
          },
          devices: {
            type: "array",
            maxItems: 16,
            items: {
              type: "object",
              required: [
                "member",
                "source",
                "kind"
              ],
              properties: {
                member: {
                  $ref: "#/$defs/short_id"
                },
                source: {
                  type: "string",
                  pattern: "^[A-Za-z0-9_-]{4,64}$"
                },
                kind: {
                  $ref: "#/$defs/device_kind"
                }
              },
              patternProperties: {
                "^x_[a-z0-9]+_[a-z0-9_]+$": true
              },
              additionalProperties: false
            }
          },
          auto_failover: {
            type: "boolean"
          },
          grants: {
            type: "array",
            maxItems: 64,
            uniqueItems: true,
            items: {
              $ref: "#/$defs/short_id"
            }
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      offer: {
        type: "object",
        required: [
          "caps",
          "level",
          "location"
        ],
        properties: {
          caps: {
            type: "array",
            maxItems: 8,
            uniqueItems: true,
            items: {
              $ref: "#/$defs/cap"
            }
          },
          level: {
            $ref: "#/$defs/grant_level"
          },
          location: {
            $ref: "#/$defs/location_mode"
          },
          ingests: {
            type: "array",
            maxItems: 8,
            uniqueItems: true,
            items: {
              $ref: "#/$defs/endpoint_id"
            }
          }
        },
        additionalProperties: false
      },
      invite: {
        description: "The public half of an invite. The capability token itself travels only in the QR code or link and never in a message.",
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "invite",
          "issuer",
          "role",
          "offers",
          "uses",
          "ttl_ms",
          "issued"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          invite: {
            $ref: "#/$defs/short_id"
          },
          issuer: {
            $ref: "#/$defs/short_id"
          },
          role: {
            enum: [
              "co_streamer",
              "guest",
              "helper"
            ]
          },
          offers: {
            $ref: "#/$defs/offer"
          },
          uses: {
            type: "integer",
            minimum: 1,
            maximum: 16
          },
          ttl_ms: {
            type: "integer",
            minimum: 60000,
            maximum: 86400000
          },
          issued: {
            $ref: "#/$defs/datetime"
          },
          label: {
            $ref: "#/$defs/label"
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      join: {
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "invite",
          "proof",
          "owner",
          "member",
          "kind"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          invite: {
            $ref: "#/$defs/short_id"
          },
          proof: {
            $ref: "#/$defs/proof"
          },
          owner: {
            $ref: "#/$defs/short_id"
          },
          member: {
            $ref: "#/$defs/short_id"
          },
          kind: {
            $ref: "#/$defs/device_kind"
          },
          label: {
            $ref: "#/$defs/label"
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      grant: {
        description: "What one owner allows another owner: actions on the issuer's things (caps) and how much of the issuer's status the holder sees (level, location).",
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "grant",
          "invite",
          "parent",
          "issuer",
          "holder",
          "caps",
          "level",
          "location",
          "ttl_ms",
          "issued",
          "renewal",
          "state"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          grant: {
            $ref: "#/$defs/short_id"
          },
          invite: {
            oneOf: [
              {
                $ref: "#/$defs/short_id"
              },
              {
                type: "null"
              }
            ]
          },
          parent: {
            oneOf: [
              {
                $ref: "#/$defs/short_id"
              },
              {
                type: "null"
              }
            ]
          },
          issuer: {
            $ref: "#/$defs/short_id"
          },
          holder: {
            $ref: "#/$defs/short_id"
          },
          caps: {
            type: "array",
            maxItems: 8,
            uniqueItems: true,
            items: {
              $ref: "#/$defs/cap"
            }
          },
          level: {
            $ref: "#/$defs/grant_level"
          },
          location: {
            $ref: "#/$defs/location_mode"
          },
          ingests: {
            type: "array",
            maxItems: 8,
            uniqueItems: true,
            items: {
              $ref: "#/$defs/endpoint_id"
            }
          },
          ttl_ms: {
            type: "integer",
            minimum: 60000,
            maximum: 600000
          },
          issued: {
            $ref: "#/$defs/datetime"
          },
          renewal: {
            $ref: "#/$defs/counter"
          },
          state: {
            enum: [
              "active",
              "revoked",
              "expired"
            ]
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      revoke: {
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "grant",
          "by",
          "reason"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          grant: {
            $ref: "#/$defs/short_id"
          },
          by: {
            $ref: "#/$defs/short_id"
          },
          reason: {
            enum: [
              "removed",
              "left",
              "expired"
            ]
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      leave: {
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "member"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          member: {
            $ref: "#/$defs/short_id"
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      scope_epoch: {
        type: "object",
        required: [
          "scope",
          "epoch"
        ],
        properties: {
          scope: {
            $ref: "#/$defs/scope"
          },
          epoch: {
            $ref: "#/$defs/epoch"
          }
        },
        additionalProperties: false
      },
      hello: {
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "member",
          "known"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          member: {
            $ref: "#/$defs/short_id"
          },
          known: {
            type: "array",
            maxItems: 33,
            items: {
              $ref: "#/$defs/scope_epoch"
            }
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      unknown_member: {
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "member"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          member: {
            $ref: "#/$defs/short_id"
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      transfer: {
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "scope",
          "epoch",
          "from",
          "to"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          scope: {
            $ref: "#/$defs/scope"
          },
          epoch: {
            $ref: "#/$defs/epoch"
          },
          from: {
            $ref: "#/$defs/short_id"
          },
          to: {
            $ref: "#/$defs/short_id"
          },
          timeout_ms: {
            type: "integer",
            minimum: 1000,
            maximum: 120000
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      ready: {
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "scope",
          "epoch",
          "member"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          scope: {
            $ref: "#/$defs/scope"
          },
          epoch: {
            $ref: "#/$defs/epoch"
          },
          member: {
            $ref: "#/$defs/short_id"
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      handed: {
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "scope",
          "epoch",
          "from",
          "to"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          scope: {
            $ref: "#/$defs/scope"
          },
          epoch: {
            $ref: "#/$defs/epoch"
          },
          from: {
            $ref: "#/$defs/short_id"
          },
          to: {
            $ref: "#/$defs/short_id"
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      moved: {
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "scope",
          "epoch",
          "holder"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          scope: {
            $ref: "#/$defs/scope"
          },
          epoch: {
            $ref: "#/$defs/epoch"
          },
          holder: {
            $ref: "#/$defs/short_id"
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      claim: {
        description: "Sent to a coordination server only. Carries the lookup key, never the session id.",
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "lookup",
          "scope",
          "epoch",
          "member",
          "proof"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          lookup: {
            $ref: "#/$defs/lookup"
          },
          scope: {
            $ref: "#/$defs/scope"
          },
          epoch: {
            $ref: "#/$defs/epoch"
          },
          member: {
            $ref: "#/$defs/short_id"
          },
          proof: {
            $ref: "#/$defs/proof"
          },
          via: {
            description: "transfer: the current holder asks the witness to move the lease to member before it sends handed (witness amendment).",
            enum: [
              "witness",
              "transfer"
            ]
          },
          from: {
            $ref: "#/$defs/short_id"
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false,
        allOf: [
          {
            if: {
              properties: {
                via: {
                  const: "transfer"
                }
              },
              required: [
                "via"
              ]
            },
            then: {
              required: [
                "from"
              ]
            },
            else: {
              not: {
                required: [
                  "from"
                ]
              }
            }
          }
        ]
      },
      claim_result: {
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "lookup",
          "scope",
          "epoch",
          "holder",
          "result"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          lookup: {
            $ref: "#/$defs/lookup"
          },
          scope: {
            $ref: "#/$defs/scope"
          },
          epoch: {
            $ref: "#/$defs/epoch"
          },
          holder: {
            $ref: "#/$defs/short_id"
          },
          result: {
            enum: [
              "granted",
              "refused"
            ]
          },
          retry_after_ms: {
            $ref: "#/$defs/counter"
          },
          reason: {
            description: "Why the witness answered so (witness amendment). A refusal's epoch and holder are the lease the witness holds.",
            enum: [
              "granted",
              "lease_live",
              "behind",
              "skipped",
              "not_holder",
              "bad_proof",
              "unregistered"
            ]
          }
        },
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      order: {
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "scope",
          "epoch",
          "against",
          "action",
          "by"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          scope: {
            $ref: "#/$defs/scope"
          },
          epoch: {
            $ref: "#/$defs/epoch"
          },
          against: {
            $ref: "#/$defs/counter"
          },
          action: {
            enum: [
              "brb_on",
              "brb_off",
              "off_air",
              "on_air",
              "privacy_on",
              "privacy_off",
              "cancel_countdown",
              "go_live",
              "move_feed",
              "end_feed",
              "end"
            ]
          },
          feed: {
            $ref: "#/$defs/short_id"
          },
          to: {
            $ref: "#/$defs/short_id"
          },
          by: {
            $ref: "#/$defs/short_id"
          },
          hide_id: {
            $ref: "#/$defs/hide_id"
          }
        },
        allOf: [
          {
            if: {
              properties: {
                action: {
                  enum: [
                    "off_air",
                    "on_air",
                    "privacy_on",
                    "privacy_off",
                    "move_feed",
                    "end_feed"
                  ]
                }
              }
            },
            then: {
              required: [
                "feed"
              ]
            }
          },
          {
            if: {
              properties: {
                action: {
                  enum: [
                    "brb_on",
                    "brb_off",
                    "cancel_countdown",
                    "go_live",
                    "end"
                  ]
                }
              }
            },
            then: {
              not: {
                required: [
                  "feed"
                ]
              }
            }
          },
          {
            if: {
              properties: {
                action: {
                  const: "move_feed"
                }
              }
            },
            then: {
              required: [
                "to"
              ]
            },
            else: {
              not: {
                required: [
                  "to"
                ]
              }
            }
          },
          {
            if: {
              properties: {
                action: {
                  enum: [
                    "brb_on",
                    "off_air"
                  ]
                }
              }
            },
            then: true,
            else: {
              not: {
                required: [
                  "hide_id"
                ]
              }
            }
          }
        ],
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      status_snapshot: {
        description: "A stream-status v0 snapshot, defined by that format. Only its envelope is checked here; validate it with the stream-status tools.",
        type: "object",
        required: [
          "format",
          "v",
          "source",
          "findings",
          "checked"
        ],
        properties: {
          format: {
            const: "stream-status"
          },
          v: {
            const: 0
          },
          source: {
            type: "object",
            required: [
              "id"
            ],
            properties: {
              id: {
                $ref: "#/$defs/short_id"
              }
            }
          },
          session_id: {
            $ref: "#/$defs/session_id"
          }
        }
      },
      feed_minimal: {
        type: "object",
        required: [
          "feed",
          "state",
          "picture",
          "worst"
        ],
        properties: {
          feed: {
            $ref: "#/$defs/short_id"
          },
          state: {
            enum: [
              "up",
              "down",
              "unknown"
            ]
          },
          picture: {
            enum: [
              "camera",
              "covered",
              "unknown"
            ]
          },
          worst: {
            enum: [
              "none",
              "info",
              "warning",
              "critical",
              "unknown"
            ]
          }
        },
        additionalProperties: false
      },
      feed_crew: {
        type: "object",
        required: [
          "feed",
          "state",
          "picture",
          "worst",
          "status"
        ],
        properties: {
          feed: true,
          state: true,
          picture: true,
          worst: true,
          status: {
            type: "array",
            maxItems: 8,
            items: {
              $ref: "#/$defs/status_snapshot"
            }
          }
        },
        allOf: [
          {
            $ref: "#/$defs/feed_minimal_fields"
          }
        ],
        additionalProperties: false
      },
      feed_production: {
        type: "object",
        required: [
          "feed",
          "state",
          "picture",
          "worst",
          "status",
          "carrier_kind",
          "handover"
        ],
        properties: {
          feed: true,
          state: true,
          picture: true,
          worst: true,
          status: {
            type: "array",
            maxItems: 8,
            items: {
              $ref: "#/$defs/status_snapshot"
            }
          },
          carrier_kind: {
            $ref: "#/$defs/device_kind"
          },
          handover: {
            type: "object",
            required: [
              "state"
            ],
            properties: {
              state: {
                enum: [
                  "none",
                  "pending",
                  "gap"
                ]
              },
              expected_gap_ms: {
                $ref: "#/$defs/counter"
              }
            },
            additionalProperties: false
          },
          ingest: {
            $ref: "#/$defs/endpoint_id"
          },
          media: {
            type: "object",
            properties: {
              codec: {
                enum: [
                  "h264",
                  "hevc",
                  "av1",
                  "other"
                ]
              },
              width: {
                type: "integer",
                minimum: 1,
                maximum: 16384
              },
              height: {
                type: "integer",
                minimum: 1,
                maximum: 16384
              },
              fps: {
                type: "number",
                exclusiveMinimum: 0,
                maximum: 240
              },
              bitrate_bps: {
                type: "integer",
                minimum: 0,
                maximum: 1e9
              }
            },
            additionalProperties: false
          }
        },
        allOf: [
          {
            $ref: "#/$defs/feed_minimal_fields"
          }
        ],
        additionalProperties: false
      },
      feed_minimal_fields: {
        properties: {
          feed: {
            $ref: "#/$defs/short_id"
          },
          state: {
            enum: [
              "up",
              "down",
              "unknown"
            ]
          },
          picture: {
            enum: [
              "camera",
              "covered",
              "unknown"
            ]
          },
          worst: {
            enum: [
              "none",
              "info",
              "warning",
              "critical",
              "unknown"
            ]
          }
        }
      },
      location: {
        type: "object",
        required: [
          "mode",
          "as_of"
        ],
        properties: {
          mode: {
            enum: [
              "area",
              "live"
            ]
          },
          area: {
            $ref: "#/$defs/label"
          },
          lat: {
            type: "number",
            minimum: -90,
            maximum: 90
          },
          lon: {
            type: "number",
            minimum: -180,
            maximum: 180
          },
          accuracy_m: {
            type: "number",
            minimum: 0,
            maximum: 1e5
          },
          as_of: {
            $ref: "#/$defs/datetime"
          }
        },
        allOf: [
          {
            if: {
              properties: {
                mode: {
                  const: "area"
                }
              }
            },
            then: {
              required: [
                "area"
              ],
              not: {
                anyOf: [
                  {
                    required: [
                      "lat"
                    ]
                  },
                  {
                    required: [
                      "lon"
                    ]
                  }
                ]
              }
            }
          },
          {
            if: {
              properties: {
                mode: {
                  const: "live"
                }
              }
            },
            then: {
              required: [
                "lat",
                "lon"
              ]
            }
          }
        ],
        additionalProperties: false
      },
      projection: {
        description: "What one owner shares with one other owner about the owner's own feeds, at the level the owner chose.",
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "session",
          "from",
          "to",
          "grant",
          "level",
          "shares_location",
          "seq",
          "valid_for_ms",
          "feeds"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          generated: {
            $ref: "#/$defs/datetime"
          },
          session: {
            $ref: "#/$defs/session_id"
          },
          from: {
            $ref: "#/$defs/short_id"
          },
          to: {
            $ref: "#/$defs/short_id"
          },
          grant: {
            $ref: "#/$defs/short_id"
          },
          level: {
            $ref: "#/$defs/level"
          },
          shares_location: {
            $ref: "#/$defs/location_mode"
          },
          seq: {
            $ref: "#/$defs/counter"
          },
          valid_for_ms: {
            type: "integer",
            minimum: 1000,
            maximum: 600000
          },
          feeds: {
            type: "array",
            maxItems: 16
          },
          location: {
            $ref: "#/$defs/location"
          }
        },
        allOf: [
          {
            if: {
              properties: {
                level: {
                  const: "minimal"
                }
              }
            },
            then: {
              properties: {
                feeds: {
                  items: {
                    $ref: "#/$defs/feed_minimal"
                  }
                }
              }
            }
          },
          {
            if: {
              properties: {
                level: {
                  const: "crew"
                }
              }
            },
            then: {
              properties: {
                feeds: {
                  items: {
                    $ref: "#/$defs/feed_crew"
                  }
                }
              }
            }
          },
          {
            if: {
              properties: {
                level: {
                  const: "production"
                }
              }
            },
            then: {
              properties: {
                feeds: {
                  items: {
                    $ref: "#/$defs/feed_production"
                  }
                }
              }
            }
          }
        ],
        patternProperties: {
          "^x_[a-z0-9]+_[a-z0-9_]+$": true
        },
        additionalProperties: false
      },
      sealed: {
        description: "A message encrypted end to end, as a coordination server or mixer relays it. The relay sees only these fields.",
        type: "object",
        required: [
          "format",
          "v",
          "type",
          "lookup",
          "scope",
          "epoch",
          "key_gen",
          "to",
          "alg",
          "nonce",
          "ct"
        ],
        properties: {
          format: true,
          v: true,
          type: true,
          lookup: {
            $ref: "#/$defs/lookup"
          },
          scope: {
            $ref: "#/$defs/scope"
          },
          epoch: {
            $ref: "#/$defs/epoch"
          },
          key_gen: {
            $ref: "#/$defs/counter"
          },
          to: {
            type: "string",
            pattern: "^(all|[0-9a-f]{16})$"
          },
          alg: {
            const: "chacha20-poly1305"
          },
          nonce: {
            type: "string",
            pattern: "^[A-Za-z0-9_-]{16}$"
          },
          ct: {
            type: "string",
            pattern: "^[A-Za-z0-9_-]{24,349528}$"
          }
        },
        additionalProperties: false
      },
      hide_id: {
        description: "Identity of one hide action (witness amendment): made when someone presses the button, kept by every re-send of that hide.",
        $ref: "#/$defs/short_id"
      }
    }
  };

  // packages/typescript/src/validate.ts
  var SCHEMA = stream_session_v0_schema_default;
  function pyDumps(value) {
    if (value === null || value === undefined)
      return "null";
    if (value === true)
      return "true";
    if (value === false)
      return "false";
    if (typeof value === "number")
      return Number.isInteger(value) ? String(value) : pyFloat(value);
    if (typeof value === "string") {
      let out = '"';
      for (const ch of value) {
        const c = ch.codePointAt(0);
        if (ch === '"')
          out += "\\\"";
        else if (ch === "\\")
          out += "\\\\";
        else if (ch === `
`)
          out += "\\n";
        else if (ch === "\r")
          out += "\\r";
        else if (ch === "\t")
          out += "\\t";
        else if (c < 32 || c > 126) {
          if (c > 65535) {
            const v = c - 65536;
            out += "\\u" + (55296 + (v >> 10)).toString(16).padStart(4, "0") + "\\u" + (56320 + (v & 1023)).toString(16).padStart(4, "0");
          } else
            out += "\\u" + c.toString(16).padStart(4, "0");
        } else
          out += ch;
      }
      return out + '"';
    }
    if (Array.isArray(value))
      return "[" + value.map(pyDumps).join(", ") + "]";
    return "{" + Object.entries(value).map(([k, v]) => pyDumps(k) + ": " + pyDumps(v)).join(", ") + "}";
  }
  function pyFloat(x) {
    if (!Number.isFinite(x))
      return x > 0 ? "Infinity" : x < 0 ? "-Infinity" : "NaN";
    return String(x);
  }
  function pyList(items) {
    return "[" + items.map((x) => typeof x === "string" ? "'" + x + "'" : pyDumps(x)).join(", ") + "]";
  }
  function typeOk(value, name) {
    switch (name) {
      case "object":
        return value !== null && typeof value === "object" && !Array.isArray(value);
      case "array":
        return Array.isArray(value);
      case "string":
        return typeof value === "string";
      case "boolean":
        return typeof value === "boolean";
      case "null":
        return value === null;
      case "integer":
        return typeof value === "number" && Number.isInteger(value);
      case "number":
        return typeof value === "number";
      default:
        throw new Error(`unsupported type ${name}`);
    }
  }
  function deepEqual(a, b) {
    if (typeof a === "boolean" || typeof b === "boolean")
      return a === b;
    if (a === b)
      return true;
    if (Array.isArray(a) && Array.isArray(b))
      return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
    if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
      const ka = Object.keys(a);
      const kb = Object.keys(b);
      return ka.length === kb.length && ka.every((k) => (k in b) && deepEqual(a[k], b[k]));
    }
    return false;
  }
  function resolve(ref) {
    if (!ref.startsWith("#/"))
      throw new Error(`only local $ref supported: ${ref}`);
    let node = SCHEMA;
    for (const part of ref.slice(2).split("/"))
      node = node[part];
    return node;
  }
  var SUPPORTED = new Set([
    "$schema",
    "$id",
    "$ref",
    "title",
    "description",
    "$defs",
    "type",
    "const",
    "enum",
    "required",
    "properties",
    "patternProperties",
    "additionalProperties",
    "items",
    "minItems",
    "maxItems",
    "uniqueItems",
    "minLength",
    "maxLength",
    "pattern",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "allOf",
    "anyOf",
    "oneOf",
    "not",
    "if",
    "then",
    "else"
  ]);
  var regexCache = new Map;
  function re(pattern) {
    let r = regexCache.get(pattern);
    if (!r) {
      r = new RegExp(pattern, "u");
      regexCache.set(pattern, r);
    }
    return r;
  }
  function pyLen(s) {
    let n = 0;
    for (const _ of s)
      n++;
    return n;
  }
  function* schemaIter(value, node, path = "") {
    if (node === true)
      return;
    if (node === false) {
      yield `${path || "(root)"}: not allowed`;
      return;
    }
    for (const key of Object.keys(node))
      if (!SUPPORTED.has(key))
        throw new Error(`unsupported schema keywords ['${key}']`);
    const where = path || "(root)";
    if ("$ref" in node)
      yield* schemaIter(value, resolve(node.$ref), path);
    if ("type" in node) {
      const names = Array.isArray(node.type) ? node.type : [node.type];
      if (!names.some((n) => typeOk(value, n))) {
        yield `${where}: ${pyDumps(value).slice(0, 60)} is not of type ${names.join("/")}`;
        return;
      }
    }
    if ("const" in node && !deepEqual(value, node.const))
      yield `${where}: ${pyDumps(value).slice(0, 60)} is not ${pyDumps(node.const)}`;
    if ("enum" in node && !node.enum.some((e) => deepEqual(value, e))) {
      yield `${where}: ${pyDumps(value).slice(0, 60)} is not one of ${pyList(node.enum)}`;
    }
    if (typeof value === "string") {
      if ("minLength" in node && pyLen(value) < node.minLength)
        yield `${where}: shorter than ${node.minLength}`;
      if ("maxLength" in node && pyLen(value) > node.maxLength)
        yield `${where}: longer than ${node.maxLength}`;
      if ("pattern" in node && !re(node.pattern).test(value))
        yield `${where}: ${pyDumps(value).slice(0, 60)} does not match ${node.pattern}`;
    }
    if (typeof value === "number") {
      if ("minimum" in node && value < node.minimum)
        yield `${where}: ${value} is less than ${node.minimum}`;
      if ("maximum" in node && value > node.maximum)
        yield `${where}: ${value} is more than ${node.maximum}`;
      if ("exclusiveMinimum" in node && value <= node.exclusiveMinimum)
        yield `${where}: ${value} is not more than ${node.exclusiveMinimum}`;
    }
    if (Array.isArray(value)) {
      if ("minItems" in node && value.length < node.minItems)
        yield `${where}: fewer than ${node.minItems} items`;
      if ("maxItems" in node && value.length > node.maxItems)
        yield `${where}: more than ${node.maxItems} items`;
      if (node.uniqueItems) {
        const seen = [];
        for (const item of value) {
          if (seen.some((s) => deepEqual(item, s))) {
            yield `${where}: has non-unique items`;
            break;
          }
          seen.push(item);
        }
      }
      if ("items" in node)
        for (let i = 0;i < value.length; i++)
          yield* schemaIter(value[i], node.items, `${path}/${i}`);
    }
    if (typeOk(value, "object")) {
      const obj = value;
      for (const name of node.required ?? [])
        if (!(name in obj))
          yield `${where}: '${name}' is a required property`;
      const props = node.properties ?? {};
      const patterns = node.patternProperties ?? {};
      for (const [key, item] of Object.entries(obj)) {
        let matched = false;
        if (key in props) {
          matched = true;
          yield* schemaIter(item, props[key], `${path}/${key}`);
        }
        for (const [pattern, sub] of Object.entries(patterns)) {
          if (re(pattern).test(key)) {
            matched = true;
            yield* schemaIter(item, sub, `${path}/${key}`);
          }
        }
        if (!matched && "additionalProperties" in node) {
          if (node.additionalProperties === false)
            yield `${where}: additional property '${key}' is not allowed`;
          else
            yield* schemaIter(item, node.additionalProperties, `${path}/${key}`);
        }
      }
    }
    for (const sub of node.allOf ?? [])
      yield* schemaIter(value, sub, path);
    if ("anyOf" in node) {
      if (!node.anyOf.some((sub) => schemaIter(value, sub, path).next().done))
        yield `${where}: matches none of the allowed shapes`;
    }
    if ("oneOf" in node) {
      const passing = node.oneOf.filter((sub) => schemaIter(value, sub, path).next().done).length;
      if (passing !== 1)
        yield `${where}: must match exactly one allowed shape (${passing} matched)`;
    }
    if ("not" in node && schemaIter(value, node.not, path).next().done)
      yield `${where}: matches a shape that is not allowed`;
    if ("if" in node) {
      if (schemaIter(value, node.if, path).next().done) {
        if ("then" in node)
          yield* schemaIter(value, node.then, path);
      } else if ("else" in node)
        yield* schemaIter(value, node.else, path);
    }
  }
  function schemaErrors(message) {
    return [...schemaIter(message, SCHEMA)].map((e) => `schema: ${e}`);
  }
  var SECRET_KEY = /(^|_)(stream_?key|passphrase|passwd|password|secret|token|access_token|refresh_token|api_?key|pin|puk|credentials?|cookie|authorization|bearer)$/i;
  var SECRET_VALUE = [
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
    [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, "an email address"]
  ];
  var LOCATION_KEY = /(^|_)(lat|lng|lon|latitude|longitude|gps|geo|coords?|location|position|cell_?id)$/i;
  var LOCATION_SETTING_KEYS = new Set(["location", "shares_location"]);
  var OPAQUE_FIELDS = new Set(["ct", "nonce", "proof"]);
  function privacyErrors(node, path = "", kind = null, inside = false) {
    const errors = [];
    if (node !== null && typeof node === "object" && !Array.isArray(node)) {
      const obj = node;
      if (kind === null && typeof obj.type === "string")
        kind = obj.type;
      for (const [key, value] of Object.entries(obj)) {
        const here = `${path}/${key}`;
        if (SECRET_KEY.test(key))
          errors.push(`privacy: ${here}: a field named like a secret ('${key}') is never allowed`);
        const located = inside || here === "/location" && kind === "projection";
        const setting = LOCATION_SETTING_KEYS.has(key) && typeof value === "string" && LOCATION_MODES.includes(value);
        if (LOCATION_KEY.test(key) && !located && !setting)
          errors.push(`privacy: ${here}: location outside a projection's location field`);
        if (OPAQUE_FIELDS.has(key))
          continue;
        errors.push(...privacyErrors(value, here, kind, located));
      }
    } else if (Array.isArray(node)) {
      node.forEach((item, i) => errors.push(...privacyErrors(item, `${path}/${i}`, kind, inside)));
    } else if (typeof node === "string") {
      for (const [pattern, what] of SECRET_VALUE)
        if (pattern.test(node))
          errors.push(`privacy: ${path}: looks like ${what}`);
    }
    return errors;
  }
  function dupes(items, key) {
    const seen = new Set;
    const out = [];
    for (const item of items) {
      if (seen.has(item[key]))
        out.push(item[key]);
      seen.add(item[key]);
    }
    return out;
  }
  function checkRecord(m) {
    const errors = [];
    for (const [field, key] of [["owners", "owner"], ["members", "member"], ["feeds", "feed"], ["ingests", "ingest"]]) {
      for (const d of dupes(m[field] ?? [], key))
        errors.push(`record: duplicate ${key} ${d}`);
    }
    const owners = new Map(m.owners.map((o) => [o.owner, o]));
    const members = new Map(m.members.map((x) => [x.member, x]));
    const ingests = new Map((m.ingests ?? []).map((i) => [i.ingest, i]));
    const feeds = new Map(m.feeds.map((f) => [f.feed, f]));
    const hosts = m.owners.filter((o) => o.role === "host");
    if (hosts.length !== 1)
      errors.push(`record: a show has exactly one host owner, found ${hosts.length}`);
    const host = hosts.length ? hosts[0].owner : null;
    for (const x of m.members) {
      if (x.owner === null) {
        if (x.kind !== "server")
          errors.push(`record: member ${x.member} has no owner but isn't a server`);
        if (x.caps.length)
          errors.push(`record: server ${x.member} run by nobody in the show can't hold show rights`);
      } else if (!owners.has(x.owner)) {
        errors.push(`record: member ${x.member} names unknown owner ${x.owner}`);
      } else if (owners.get(x.owner).state !== "joined" && x.state === "joined") {
        errors.push(`record: member ${x.member} is joined but its owner has ${owners.get(x.owner).state}`);
      }
      if ("serves" in x && x.kind !== "server")
        errors.push(`record: only a server member serves as witness or relay (${x.member})`);
      if (x.owner !== null && x.owner !== host && (x.grant ?? null) === null && x.state === "joined") {
        errors.push(`record: member ${x.member} of another owner joined without a grant`);
      }
    }
    const holder = members.get(m.lease.holder);
    if (holder === undefined)
      errors.push("record: lease holder is not a member");
    else {
      if (holder.state !== "joined")
        errors.push("record: lease holder is not joined");
      if (!holder.caps.includes("show.mix"))
        errors.push("record: lease holder lacks show.mix");
    }
    for (const f of m.feeds) {
      if (!owners.has(f.owner)) {
        errors.push(`record: feed ${f.feed} names unknown owner`);
        continue;
      }
      if (f.state === "closed") {
        if (f.on_air)
          errors.push(`record: closed feed ${f.feed} is on air`);
        if (f.carrier !== null)
          errors.push(`record: closed feed ${f.feed} still names a carrier`);
      }
      if (owners.get(f.owner).state !== "joined" && f.state === "open")
        errors.push(`record: feed ${f.feed} is open but its owner has ${owners.get(f.owner).state}`);
      if (f.carrier !== null) {
        const carrier = members.get(f.carrier);
        if (carrier === undefined)
          errors.push(`record: feed ${f.feed} carrier is not a member`);
        else if (carrier.owner !== f.owner)
          errors.push(`record: feed ${f.feed} is carried by another owner's device`);
        else if (carrier.state !== "joined")
          errors.push(`record: feed ${f.feed} carrier has left`);
      }
      if ("ingest" in f && !ingests.has(f.ingest))
        errors.push(`record: feed ${f.feed} names an ingest the record doesn't list`);
      if (f.on_air && m.output.state === "not_live")
        errors.push(`record: feed ${f.feed} is on air while the show is not live`);
    }
    for (const i of m.ingests ?? []) {
      if (!owners.has(i.owner))
        errors.push(`record: ingest ${i.ingest} names unknown owner`);
      for (const fid of i.feeds ?? []) {
        if (!feeds.has(fid))
          errors.push(`record: ingest ${i.ingest} lists unknown feed ${fid}`);
        else if (!i.shared && feeds.get(fid).owner !== i.owner)
          errors.push(`record: ingest ${i.ingest} is not shared but carries another owner's feed`);
      }
    }
    (m.hides ?? []).forEach((h, index) => {
      if (!members.has(h.by))
        errors.push(`record: hides/${index} by unknown member`);
      if ("feed" in h && !feeds.has(h.feed))
        errors.push(`record: hides/${index} names unknown feed`);
      if (h.kind === "off_air" && feeds.has(h.feed) && feeds.get(h.feed).on_air)
        errors.push(`record: feed ${h.feed} is taken off air and on air at once`);
      if (h.kind === "brb" && m.output.showing === "program")
        errors.push("record: BRB is on but the output says it shows the program");
      if (h.hide_ids?.length && h.hide_ids.every((x) => (m.released ?? []).includes(x)))
        errors.push(`record: hides/${index} was released and can't be in force again`);
    });
    return errors;
  }
  function checkOwnerState(m) {
    const errors = [];
    if (m.lease.scope !== `owner:${m.owner}`)
      errors.push("owner_state: lease scope must be this owner's scope");
    const devices = new Set(m.devices.map((d) => d.member));
    for (const d of dupes(m.devices, "member"))
      errors.push(`owner_state: duplicate device ${d}`);
    for (const d of dupes(m.feeds, "feed"))
      errors.push(`owner_state: duplicate feed ${d}`);
    if (!devices.has(m.lease.holder))
      errors.push("owner_state: lease holder is not one of the owner's devices");
    for (const f of m.feeds) {
      if (f.carrier !== null && !devices.has(f.carrier))
        errors.push(`owner_state: feed ${f.feed} carrier is not the owner's device`);
      if (f.state === "closed" && f.carrier !== null)
        errors.push(`owner_state: closed feed ${f.feed} still names a carrier`);
    }
    return errors;
  }
  function checkOffer(where, o) {
    const errors = [];
    if (o.level === "none" && o.location !== "off")
      errors.push(`${where}: level none can't share location`);
    if (o.ingests?.length && !o.caps.includes("ingest.use"))
      errors.push(`${where}: names ingests without ingest.use`);
    return errors;
  }
  function checkProjection(m) {
    const errors = [];
    if (m.from === m.to)
      errors.push("projection: an owner doesn't project to itself");
    for (const d of dupes(m.feeds, "feed"))
      errors.push(`projection: duplicate feed ${d}`);
    if ("location" in m) {
      const mode = m.location.mode;
      if (m.shares_location === "off")
        errors.push("projection: carries a location while shares_location is off");
      else if (LOCATION_MODES.indexOf(mode) > LOCATION_MODES.indexOf(m.shares_location)) {
        errors.push(`projection: location mode ${mode} is more than shares_location allows`);
      }
    }
    m.feeds.forEach((feed, fi) => {
      (feed.status ?? []).forEach((snap, si) => {
        const where = `projection: feeds/${fi}/status/${si}`;
        if (snap.session_id !== m.session)
          errors.push(`${where}: session_id must be this session`);
        if (m.level === "crew" && snap.checked?.length)
          errors.push(`${where}: crew level carries findings only, checked must be empty`);
        for (const find of [...snap.findings ?? [], ...snap.checked ?? []]) {
          if (find && typeof find === "object" && "label" in (find.subject ?? {})) {
            errors.push(`${where}: subject labels never cross owners`);
            break;
          }
        }
      });
    });
    return errors;
  }
  var SHOW_ACTIONS2 = new Set(["brb_on", "brb_off", "off_air", "on_air", "cancel_countdown", "go_live", "end"]);
  var OWNER_ACTIONS2 = new Set(["privacy_on", "privacy_off", "move_feed", "end_feed"]);
  function checkOrder(m) {
    const errors = [];
    if (SHOW_ACTIONS2.has(m.action) && m.scope !== "show")
      errors.push(`order: ${m.action} is decided by the show, scope must be show`);
    if (OWNER_ACTIONS2.has(m.action) && !m.scope.startsWith("owner:"))
      errors.push(`order: ${m.action} is decided by the feed's owner, scope must be owner:<id>`);
    return errors;
  }
  function checkClaim(m) {
    return m.via === "transfer" && m.from === m.member ? ["claim: a transfer moves the lease to another member"] : [];
  }
  function checkClaimResult(m) {
    const errors = [];
    const reason = m.reason;
    if (reason !== undefined && reason === "granted" !== (m.result === "granted"))
      errors.push(`claim_result: reason ${reason} doesn't match result ${m.result}`);
    if (reason === "lease_live" && !("retry_after_ms" in m))
      errors.push("claim_result: lease_live needs retry_after_ms");
    return errors;
  }
  function semanticErrors(m) {
    switch (m.type) {
      case "record":
        return checkRecord(m);
      case "owner_state":
        return checkOwnerState(m);
      case "invite":
        return checkOffer("invite", m.offers);
      case "grant": {
        const errors = checkOffer("grant", m);
        if (m.issuer === m.holder)
          errors.push("grant: issuer and holder are the same owner");
        return errors;
      }
      case "projection":
        return checkProjection(m);
      case "order":
        return checkOrder(m);
      case "claim":
        return checkClaim(m);
      case "claim_result":
        return checkClaimResult(m);
      case "transfer":
      case "handed":
        return m.from === m.to ? [`${m.type}: from and to are the same member`] : [];
      default:
        return [];
    }
  }
  function validate(message) {
    const errors = schemaErrors(message);
    if (errors.length)
      return errors;
    return [...privacyErrors(message), ...semanticErrors(message)];
  }

  // packages/typescript/src/witness.ts
  var key = (lookup, scope) => `${lookup}|${scope}`;

  class Witness {
    registrations = new Map;
    leases = new Map;
    granted = new Map;
    trustProofs = false;
    defaults = { validForMs: 15000, lockDelayMs: 1e4 };
    protocol = "v0.1";
    constructor(protocol = "v0.1") {
      this.protocol = protocol;
    }
    get amended() {
      return this.protocol !== "v0";
    }
    register(lookup, scope, reg, start) {
      const k = key(lookup, scope);
      const old = this.registrations.get(k);
      if (old) {
        if (old.claimKey.length !== reg.claimKey.length || old.claimKey.some((b, i) => b !== reg.claimKey[i]))
          return "conflict";
        this.registrations.set(k, reg);
        return "unchanged";
      }
      this.registrations.set(k, reg);
      if (start && this.amended && !this.leases.has(k)) {
        const epoch = start.epoch ?? 1;
        this.leases.set(k, { epoch, holder: start.holder, renewedT: start.now });
        this.granted.set(`${k}|${epoch}`, start.holder);
      }
      return "registered";
    }
    timings(lookup, scope) {
      return this.registrations.get(key(lookup, scope)) ?? this.defaults;
    }
    lease(lookup, scope) {
      return this.leases.get(key(lookup, scope));
    }
    proofOk(lookup, scope, epoch, member, proof) {
      if (this.trustProofs)
        return true;
      const reg = this.registrations.get(key(lookup, scope));
      return !!reg && !!proof && verifyClaimProof(reg.claimKey, lookup, scope, epoch, member, proof);
    }
    renew(lookup, scope, epoch, member, proof, now) {
      if (!this.proofOk(lookup, scope, epoch, member, proof))
        return false;
      const k = key(lookup, scope);
      const w = this.leases.get(k);
      if (!w || w.epoch < epoch) {
        this.leases.set(k, { epoch, holder: member, renewedT: now });
        return true;
      }
      if (w.epoch === epoch && w.holder === member) {
        w.renewedT = now;
        return true;
      }
      return false;
    }
    claim(lookup, scope, epoch, member, proof, now, opts = {}) {
      const d = this.decide(lookup, scope, epoch, member, proof, now, opts);
      if (d.result === "granted")
        this.commitGrant(lookup, scope, epoch, member, now);
      return d;
    }
    decide(lookup, scope, epoch, member, proof, now, opts = {}) {
      return this.amended ? this.decideAmended(lookup, scope, epoch, member, proof, now, opts) : this.decideV0(lookup, scope, epoch, member, proof, now);
    }
    decideV0(lookup, scope, epoch, member, proof, now) {
      const k = key(lookup, scope);
      const w = this.leases.get(k);
      const held = { holder: w?.holder ?? member, epoch: w?.epoch ?? epoch };
      if (!this.trustProofs && !this.registrations.has(k))
        return { result: "refused", ...held, reason: "unregistered", detail: "unregistered" };
      if (!this.proofOk(lookup, scope, epoch, member, proof))
        return { result: "refused", ...held, reason: "bad_proof", detail: "bad_proof" };
      if (this.granted.has(`${k}|${epoch}`))
        return { result: "refused", ...held, reason: "behind", detail: "already_granted" };
      if (w) {
        if (epoch !== w.epoch + 1)
          return { result: "refused", ...held, reason: epoch <= w.epoch ? "behind" : "skipped", detail: "not_next_epoch" };
        const { validForMs, lockDelayMs } = this.timings(lookup, scope);
        const wait = validForMs + lockDelayMs;
        if (now - w.renewedT < wait)
          return { result: "refused", ...held, retryAfterMs: wait - (now - w.renewedT), reason: "lease_live", detail: "lease_still_valid" };
      }
      return { result: "granted", holder: member, epoch, reason: "granted", detail: "granted" };
    }
    decideAmended(lookup, scope, epoch, member, proof, now, opts) {
      const k = key(lookup, scope);
      const w = this.leases.get(k);
      const held = { holder: w?.holder ?? member, epoch: w?.epoch ?? epoch };
      const transfer = opts.via === "transfer";
      if (!this.trustProofs && !this.registrations.has(k))
        return { result: "refused", ...held, reason: "unregistered", detail: "unregistered" };
      if (!this.proofOk(lookup, scope, epoch, member, proof))
        return { result: "refused", ...held, reason: "bad_proof", detail: "bad_proof" };
      const prior = this.granted.get(`${k}|${epoch}`);
      if (prior === member && (!w || w.epoch === epoch)) {
        return { result: "granted", holder: member, epoch, reason: "granted", detail: "granted_again", ...transfer ? { transfer } : {} };
      }
      const { validForMs, lockDelayMs } = this.timings(lookup, scope);
      const wait = validForMs + lockDelayMs;
      const left = w ? wait - (now - w.renewedT) : 0;
      if (prior !== undefined || w && epoch <= w.epoch) {
        return { result: "refused", ...held, ...left > 0 ? { retryAfterMs: left } : {}, reason: "behind", detail: "already_granted" };
      }
      if (w && epoch > w.epoch + 1)
        return { result: "refused", ...held, reason: "skipped", detail: "not_next_epoch" };
      if (transfer) {
        if (w && w.holder !== opts.from)
          return { result: "refused", ...held, reason: "not_holder", detail: "not_holder" };
        return { result: "granted", holder: member, epoch, reason: "granted", detail: "transfer", transfer: true };
      }
      if (w && left > 0)
        return { result: "refused", ...held, retryAfterMs: left, reason: "lease_live", detail: "lease_still_valid" };
      return { result: "granted", holder: member, epoch, reason: "granted", detail: "granted" };
    }
    commitGrant(lookup, scope, epoch, member, now) {
      const k = key(lookup, scope);
      if (this.amended && this.granted.get(`${k}|${epoch}`) === member && this.leases.get(k)?.epoch === epoch)
        return;
      this.granted.set(`${k}|${epoch}`, member);
      this.leases.set(k, { epoch, holder: member, renewedT: now });
    }
    snapshot() {
      return [...this.leases].map(([k, w]) => {
        const [lookup, scope] = k.split("|");
        return { lookup, scope, epoch: w.epoch, holder: w.holder, renewed_t: w.renewedT };
      });
    }
  }

  // packages/typescript/src/member.ts
  var DEFAULT_VALID_FOR_MS = 15000;
  var DEFAULT_LOCK_DELAY_MS = 1e4;
  var PUBLISH_INTERVAL_MS = 4000;
  var PROJECTION_INTERVAL_MS = 4000;
  var TRANSFER_TIMEOUT_MS = 1e4;
  var MOVED_WINDOW_MS = 30000;
  var READY_RETRY_MS = 1500;
  var HIDE_REASSERT_MS = 2000;
  var HIDE_REASSERT_MAX_MS = 16000;
  var STEP_DOWN_REASSERT_MS = 500;
  var CLAIM_RETRY_MS = 2000;
  var WITNESS_GIVE_UP = 3;
  var TRANSFER_CLAIM_RETRY_MS = 1000;
  var TRANSFER_IN_WAIT_MS = 60000;
  var RELEASED_MAX = 64;
  var RELEASED_MEMORY = 512;
  var GRANT_RENEW_MS = 240000;
  var GRANT_MARGIN_MS = 2000;

  class RuleViolation extends Error {
    rule;
    constructor(rule) {
      super(rule);
      this.rule = rule;
    }
  }
  function hideKey(kind, feed) {
    return `${kind}|${kind === "brb" ? "" : feed ?? ""}`;
  }
  function parseHideKey(k) {
    const [kind, feed] = k.split("|");
    return { kind, feed: feed ? feed : null };
  }
  function newScopeState() {
    return {
      epoch: 0,
      holder: null,
      lease: null,
      rxT: null,
      leads: null,
      standby: false,
      conflict: false,
      handed: null,
      version: 0,
      minVersion: 0,
      mustInclude: new Set,
      movedTo: null,
      lastSeq: -1,
      suspended: false,
      claimed: null,
      transferOut: null,
      transferIn: null,
      handedAt: null,
      handedTo: null,
      handedTransmitted: false,
      claim: null,
      lastPublishT: null,
      dirty: false,
      seq: 0,
      otherHolders: new Set,
      lastSent: null,
      kept: new Map
    };
  }
  var LABEL_RE = /^.{1,64}$/u;

  class Member {
    session;
    id;
    owner;
    kind;
    host;
    book;
    clock;
    rand;
    serves;
    replay;
    validForMs;
    lockDelayMs;
    label;
    transport;
    media;
    witness;
    observer;
    directory;
    protocol;
    onEvent;
    scopes = new Map;
    record = null;
    ownerStates = new Map;
    projections = new Map;
    hides = new Set;
    sticky = new Set;
    stickyIds = new Map;
    releasedIds = new Set;
    applied = [];
    refused = [];
    taps = [];
    toldUnknown = false;
    left = false;
    ownGrants = new GrantSet;
    show = null;
    ownerModels = new Map;
    pendingHides = new Map;
    projectionSeq = 0;
    lastProjectionT = new Map;
    lastProjectionBody = new Map;
    lastGrantRenewT = new Map;
    inviteLinks = new Map;
    notes = [];
    violations = [];
    maxKeyGenSeen = 0;
    powered = true;
    witnessCore = new Witness;
    witnessClaims = new Map;
    witnessTransfers = new Map;
    constructor(o) {
      this.session = o.session;
      this.id = o.member;
      this.owner = o.owner;
      this.kind = o.kind;
      this.host = o.host;
      this.book = o.book;
      this.clock = o.clock;
      this.rand = o.rand;
      this.transport = o.transport;
      this.media = o.media;
      this.label = o.label;
      this.serves = o.serves ?? [];
      this.replay = o.replay ?? false;
      this.validForMs = o.validForMs ?? DEFAULT_VALID_FOR_MS;
      this.lockDelayMs = o.lockDelayMs ?? DEFAULT_LOCK_DELAY_MS;
      this.witness = o.witness;
      this.observer = o.observer;
      this.directory = o.directory ?? new Map;
      this.protocol = o.protocol ?? "v0.1";
      this.witnessCore.protocol = this.protocol;
      this.witnessCore.defaults = { validForMs: this.validForMs, lockDelayMs: this.lockDelayMs };
      this.witnessCore.trustProofs = this.replay;
    }
    get amended() {
      return this.protocol !== "v0";
    }
    witnessed(scope) {
      return this.amended && !!this.witness;
    }
    now() {
      return this.clock.now();
    }
    scope(scope) {
      let s = this.scopes.get(scope);
      if (!s) {
        s = newScopeState();
        this.scopes.set(scope, s);
      }
      return s;
    }
    get grants() {
      return this.book?.grants ?? this.ownGrants;
    }
    note(text) {
      this.notes.push({ t: this.now(), text });
      if (this.notes.length > 400)
        this.notes.splice(0, this.notes.length - 400);
    }
    isHostDevice() {
      return this.owner === this.host;
    }
    showCaps(member = this.id) {
      const rec = this.record;
      if (rec) {
        const x = rec.members.find((m) => m.member === member);
        if (x)
          return x.state === "joined" ? new Set(x.caps) : new Set;
      }
      const paired = this.book?.devices.get(member);
      if (paired?.caps && this.isHostDevice())
        return new Set(paired.caps);
      return new Set;
    }
    canLead(scope) {
      if (this.kind === "companion" || this.kind === "server")
        return false;
      if (scope === "show") {
        if (!this.isHostDevice())
          return false;
        const paired = this.book?.devices.get(this.id);
        return !!paired?.caps?.includes("show.mix");
      }
      return scopeOwner(scope) === this.owner;
    }
    ownerOf(member) {
      if (this.book?.devices.has(member))
        return this.owner;
      const j = this.book?.joined.get(member);
      if (j)
        return j.owner;
      const x = this.record?.members.find((m) => m.member === member);
      if (x)
        return x.owner;
      return this.directory.has(member) ? this.directory.get(member) : undefined;
    }
    ownDevices() {
      return this.book ? [...this.book.devices.keys()] : [];
    }
    feedOwner(feed) {
      const f = this.record?.feeds.find((x) => x.feed === feed);
      if (f)
        return f.owner;
      const b = this.book?.feeds.get(feed);
      return b ? b.owner : null;
    }
    wall() {
      return this.clock.wall();
    }
    hostBook() {
      return this.isHostDevice() ? this.book : null;
    }
    coordinatorUnknown(scope, t = this.now()) {
      const s = this.scopes.get(scope);
      if (!s || !s.lease || s.rxT === null)
        return true;
      return s.leads === null && t - s.rxT > s.lease.valid_for_ms;
    }
    leads(scope) {
      const s = this.scopes.get(scope);
      return !!s && s.leads !== null && !s.suspended && !s.handedAt;
    }
    view(scope = "show", t = this.now()) {
      const s = this.scopes.get(scope);
      return {
        epoch: s && s.epoch > 0 ? s.epoch : null,
        holder: s?.holder ?? null,
        leads: !!s && s.leads !== null,
        standby: s?.standby ?? false,
        conflict: s?.conflict ?? false,
        coordinator_unknown: this.coordinatorUnknown(scope, t),
        hides: [...this.hides].sort(),
        moved_to: s?.movedTo ?? null,
        told_unknown: this.toldUnknown
      };
    }
    guardSend(msg, to) {
      try {
        this.checkSend(msg, to);
        return null;
      } catch (e) {
        if (e instanceof RuleViolation)
          return e.rule;
        throw e;
      }
    }
    checkSend(m, to) {
      const t = this.now();
      const errors = validate(m);
      if (errors.length)
        throw new RuleViolation("invalid message: " + errors.slice(0, 3).join("; "));
      if ("session" in m && m.session !== this.session)
        throw new RuleViolation("message for another session");
      if (this.left && m.type !== "join")
        throw new RuleViolation("a member that left keeps sending");
      switch (m.type) {
        case "record":
        case "owner_state":
          this.checkLease(t, m, to);
          break;
        case "transfer": {
          const s = this.scope(m.scope);
          if (s.leads === null || m.from !== this.id)
            throw new RuleViolation("transfer from a device that doesn't hold the lease");
          if (m.epoch !== s.leads + 1)
            throw new RuleViolation("transfer must name the next epoch");
          break;
        }
        case "ready": {
          const s = this.scope(m.scope);
          if (!s.transferIn || s.transferIn.epoch !== m.epoch || m.member !== this.id)
            throw new RuleViolation("ready without a matching transfer");
          break;
        }
        case "handed": {
          const s = this.scope(m.scope);
          const p = s.transferOut;
          if (!p || p.epoch !== m.epoch || m.from !== this.id || p.to !== m.to)
            throw new RuleViolation("handed without a matching transfer");
          if (!p.ready)
            throw new RuleViolation("handed before the new device was ready");
          if (s.leads === null && !(p.handedSent && s.handed === m.epoch - 1 && !s.handedTransmitted)) {
            throw new RuleViolation("handed without a matching transfer");
          }
          if (this.witnessed(m.scope) && !p.witness?.granted)
            throw new RuleViolation("handed before the witness granted the transfer");
          break;
        }
        case "moved":
          if (this.scope(m.scope).handed !== m.epoch - 1)
            throw new RuleViolation("moved without having handed over");
          break;
        case "claim": {
          if (this.amended && m.via === "transfer") {
            const s = this.scope(m.scope);
            const p = s.transferOut;
            if (m.from !== this.id || s.leads === null || m.epoch !== s.leads + 1 || !p || p.epoch !== m.epoch || p.to !== m.member || !p.ready) {
              throw new RuleViolation("transfer claim without a ready handover");
            }
          } else {
            const tapped = this.taps.some((x) => x.scope === m.scope);
            if (!tapped && !this.autoFailover(m.scope))
              throw new RuleViolation("automatic claim while automatic failover is off");
          }
          if (this.witness && m.lookup !== this.witness.lookup)
            throw new RuleViolation("claim with the wrong lookup key");
          break;
        }
        case "claim_result":
          this.checkClaimResult(t, m);
          break;
        case "sealed":
          for (const r of to)
            if (this.isRemovedOrLeft(r))
              throw new RuleViolation("sealed message sent to a removed member");
          if (this.hostBook()?.rotationNeededAbove != null && m.key_gen <= this.hostBook().rotationNeededAbove) {
            throw new RuleViolation("sealed with the old session key after a member was removed or left");
          }
          break;
        case "order":
          if (m.by !== this.id)
            throw new RuleViolation("order names someone else as its sender");
          break;
        case "invite":
          if (this.owner !== m.issuer)
            throw new RuleViolation("invite issued by someone else's device");
          break;
        case "join":
          if (m.member !== this.id || m.owner !== this.owner)
            throw new RuleViolation("join names another device or owner");
          break;
        case "grant":
          this.checkGrant(t, m);
          break;
        case "revoke": {
          const g = this.grants.get(m.grant);
          if (!g)
            throw new RuleViolation("revoke of an unknown grant");
          if (this.owner !== g.msg.issuer && !(m.reason === "left" && this.owner === g.msg.holder)) {
            throw new RuleViolation("revoked by someone who neither issued nor holds it");
          }
          break;
        }
        case "leave":
          if (m.member !== this.id)
            throw new RuleViolation("leave for another device");
          break;
        case "projection":
          this.checkProjection(t, m, to);
          break;
        default:
          break;
      }
    }
    isRemovedOrLeft(member) {
      const hb = this.hostBook();
      if (!hb)
        return false;
      const owner = this.ownerOf(member);
      return hb.left.has(member) || owner != null && hb.removedOwners.has(owner);
    }
    autoFailover(scope) {
      const owner = scope === "show" ? this.host : scopeOwner(scope);
      for (const st of this.ownerStates.values())
        if (st.owner === owner)
          return st.auto_failover;
      if (this.book && this.book.owner === owner)
        return this.book.autoFailover && this.ownerStateSeen(owner);
      return false;
    }
    ownerStateSeen(owner) {
      const s = this.scopes.get(ownerScope(owner));
      return !!s && (s.lastSent !== null || s.lease !== null);
    }
    checkLease(t, m, to) {
      const lease = m.lease;
      const scope = lease.scope;
      const epoch = lease.epoch;
      const s = this.scope(scope);
      if (lease.holder !== this.id)
        throw new RuleViolation("lease holder is not the sender");
      if (m.type === "owner_state" && scope !== ownerScope(this.owner ?? ""))
        throw new RuleViolation("owner_state for another owner's scope");
      if (s.epoch > epoch)
        throw new RuleViolation(`kept coordinating ${scope} after seeing a higher epoch`);
      if (s.handed === epoch)
        throw new RuleViolation(`kept coordinating ${scope} after handing it over`);
      if (s.leads !== epoch) {
        this.justify(t, lease);
        const clash = this.observer?.check(scope, epoch, this.id, lease.claimed);
        if (clash)
          throw new RuleViolation(clash);
      }
      if (m.version < s.version && s.epoch === epoch)
        throw new RuleViolation("version went backwards within an epoch");
      if (m.version < (s.leads === epoch ? s.minVersion : 0))
        throw new RuleViolation("applied a decision without raising the version");
      if (m.type === "record")
        this.checkRecordRules(t, m);
      else
        this.checkOwnerRules(m);
      for (const r of to) {
        if (this.isLeftMember(r))
          throw new RuleViolation(`${m.type} sent to a member that left`);
        if (m.type === "record") {
          const ow = this.ownerOf(r);
          if (ow != null && this.hostBook()?.removedOwners.has(ow))
            throw new RuleViolation("record sent to a removed member");
        }
        if (m.type === "owner_state" && !this.book?.devices.has(r))
          throw new RuleViolation("owner_state sent outside its owner");
      }
    }
    lastLeaseOf(scope) {
      return this.scopes.get(scope)?.lease ?? null;
    }
    isLeftMember(member) {
      return !!this.hostBook()?.left.has(member) || this.knownLeft.has(member);
    }
    knownLeft = new Set;
    justify(t, lease) {
      const { scope, epoch, claimed } = lease;
      const s = this.scope(scope);
      const known = s.epoch;
      if (claimed === "start") {
        if (epoch !== 1 || s.epoch > 0 || s.lease !== null || this.observer?.check(scope, 0, this.id, "start")) {
          throw new RuleViolation("start claimed for a scope that already started");
        }
        return;
      }
      if (epoch !== known + 1)
        throw new RuleViolation(`claimed epoch ${epoch} but last saw ${known}: skipped an epoch`);
      if (claimed === "transfer") {
        const p = s.transferIn;
        if (!p || p.epoch !== epoch || !p.handed)
          throw new RuleViolation("transfer epoch without a completed handover");
      } else if (claimed === "manual") {
        if (this.witnessed(scope))
          throw new RuleViolation("manual claim in a scope with a witness");
        const taps = this.taps.filter((x) => x.scope === scope).map((x) => x.t);
        if (!taps.length)
          throw new RuleViolation("manual claim without the streamer's tap");
        if (!s.lease || s.rxT === null)
          throw new RuleViolation("manual claim with no lease to take over");
        const wait = s.lease.valid_for_ms + s.lease.lock_delay_ms;
        if (Math.max(...taps) - s.rxT < wait)
          throw new RuleViolation("tap accepted before the lease and lock-delay ran out");
      } else if (claimed === "witness") {
        if (!s.claim || s.claim.epoch !== epoch || !s.claim.granted)
          throw new RuleViolation("witness epoch without a granted claim");
      }
    }
    checkRecordRules(t, m) {
      const s = this.scope("show");
      const hides = new Set((m.hides ?? []).map((h) => hideKey(h.kind, h.feed)));
      const missing = [...s.mustInclude].filter((h) => !hides.has(h) && !h.startsWith("privacy|")).sort();
      if (missing.length) {
        const { kind, feed } = parseHideKey(missing[0]);
        throw new RuleViolation(`dropped a hide (${feed ? `${kind}:${feed}` : kind}) without a show-more order`);
      }
      if (this.amended) {
        const released = new Set([...this.releasedIds, ...m.released ?? []]);
        for (const h of m.hides ?? []) {
          if (h.hide_ids?.length && h.hide_ids.every((x) => released.has(x))) {
            throw new RuleViolation(`revived a released hide (${h.feed ? `${h.kind}:${h.feed}` : h.kind})`);
          }
        }
      }
      const hb = this.hostBook();
      if (hb) {
        if (hb.rotationNeededAbove !== null && m.key_gen <= hb.rotationNeededAbove) {
          throw new RuleViolation("kept the old session key after a member was removed or left");
        }
      }
      if (m.key_gen < this.maxKeyGenSeen)
        throw new RuleViolation("session key generation went backwards");
      const removed = hb?.removedOwners ?? new Set;
      for (const o of m.owners)
        if (removed.has(o.owner) && o.state === "joined")
          throw new RuleViolation("a removed owner is still listed as joined");
      for (const x of m.members) {
        if (x.state === "joined" && this.isLeftMember(x.member))
          throw new RuleViolation("a member that left is still listed as joined");
        if (x.state === "joined" && x.owner !== null && x.owner !== this.host && !hb?.joined.has(x.member)) {
          throw new RuleViolation("another owner's device is listed without having joined");
        }
        if (x.state === "joined" && x.owner !== null && x.owner !== this.host && x.caps.length) {
          const live = this.grants.liveCaps(this.host, x.owner, t);
          if (!x.caps.every((c) => live.has(c)))
            throw new RuleViolation("a member has show rights no live grant gives");
        }
      }
      for (const f of m.feeds) {
        if (removed.has(f.owner) && f.state === "open")
          throw new RuleViolation("a removed owner's feed is still open");
        if (f.carrier && this.isLeftMember(f.carrier))
          throw new RuleViolation("a feed is still carried by a member that left");
        if (f.on_air && f.owner !== this.host && !this.grants.has(f.owner, this.host, "feed.on_air", t)) {
          throw new RuleViolation("another owner's feed is on air without that owner's consent");
        }
      }
    }
    checkOwnerRules(m) {
      const s = this.scope(m.lease.scope);
      const priv = new Set(m.feeds.filter((f) => f.privacy === "on").map((f) => f.feed));
      {
        for (const k of s.mustInclude) {
          const { kind, feed } = parseHideKey(k);
          if (kind === "privacy" && feed && !priv.has(feed))
            throw new RuleViolation(`dropped a hide (privacy:${feed}) without a show-more order`);
        }
      }
      for (const d of m.devices) {
        const before = this.book?.devices.get(d.member)?.source;
        if (before && before !== d.source)
          throw new RuleViolation("a device's identity changed between shows or joins");
      }
    }
    checkClaimResult(t, m) {
      if (!this.serves.includes("witness"))
        throw new RuleViolation("claim_result from a member that isn't a witness");
      if (m.result !== "granted")
        return;
      if (!this.witnessClaims.get(`${m.scope}|${m.epoch}`)?.has(m.holder))
        throw new RuleViolation("witness granted a claim nobody made");
      const prior = this.witnessCore.granted.get(`${m.lookup}|${m.scope}|${m.epoch}`);
      if (prior !== undefined) {
        if (this.amended && prior === m.holder)
          return;
        throw new RuleViolation(`two holders for ${m.scope} epoch ${m.epoch}`);
      }
      const w = this.witnessCore.lease(m.lookup, m.scope);
      if (w) {
        if (m.epoch !== w.epoch + 1)
          throw new RuleViolation("witness granted a non-consecutive epoch");
        const from = this.amended ? this.witnessTransfers.get(`${m.scope}|${m.epoch}|${m.holder}`) : undefined;
        if (from !== undefined) {
          if (w.holder !== from)
            throw new RuleViolation("witness granted a transfer from a member that doesn't hold the lease");
          return;
        }
        const { validForMs, lockDelayMs } = this.witnessCore.timings(m.lookup, m.scope);
        if (t - w.renewedT < validForMs + lockDelayMs)
          throw new RuleViolation("witness granted the lease before it and the lock-delay ran out");
      }
    }
    checkGrant(t, m) {
      if (this.owner !== m.issuer)
        throw new RuleViolation("grant issued by someone else's device");
      if (m.invite !== null) {
        const inv = this.book?.invites.get(m.invite);
        if (!inv || inv.msg.issuer !== m.issuer)
          throw new RuleViolation("grant for an invite its issuer never made");
        if (!inv.owners.includes(m.holder))
          throw new RuleViolation("grant for an invite nobody redeemed");
        if (!within(m, { ...inv.msg.offers, ttl_ms: m.ttl_ms }))
          throw new RuleViolation("grant gives more than its invite offered");
      }
      if (m.parent !== null) {
        const parent = this.grants.get(m.parent);
        if (!parent || !this.grants.live(parent, t))
          throw new RuleViolation("grant under a parent that is not live");
        if (parent.msg.holder !== m.issuer || !parent.msg.caps.includes("grant.attenuate"))
          throw new RuleViolation("grant passed on without grant.attenuate");
        if (!within(m, parent.msg))
          throw new RuleViolation("grant widens its parent");
      }
      const old = this.grants.get(m.grant);
      if (old) {
        if (old.revokedT !== null)
          throw new RuleViolation("a revoked grant can't be renewed");
        if (m.renewal <= old.msg.renewal)
          throw new RuleViolation("grant renewal counter didn't go up");
        if (!within(m, old.msg))
          throw new RuleViolation("renewal widens the grant");
      }
    }
    checkProjection(t, m, to) {
      if (this.owner !== m.from)
        throw new RuleViolation("projection sent by another owner's device");
      const g = this.grants.get(m.grant);
      if (!g || g.msg.issuer !== m.from || g.msg.holder !== m.to)
        throw new RuleViolation("projection without a matching grant");
      if (g.revokedT !== null)
        throw new RuleViolation("projection under a revoked grant");
      if (t - g.renewedT > g.msg.ttl_ms)
        throw new RuleViolation("projection under an expired grant");
      if (levelRank(m.level) > levelRank(g.msg.level))
        throw new RuleViolation("projection above its grant's level");
      if (locationRank(m.shares_location) > locationRank(g.msg.location))
        throw new RuleViolation("projection shares location its grant doesn't allow");
      for (const r of to)
        if (this.ownerOf(r) !== m.to)
          throw new RuleViolation("projection delivered outside its grant");
    }
    commitSend(m, to) {
      const t = this.now();
      switch (m.type) {
        case "record":
        case "owner_state": {
          const lease = m.lease;
          const s = this.scope(lease.scope);
          if (s.leads !== lease.epoch) {
            this.observer?.hold(lease.scope, lease.epoch, this.id, lease.claimed);
            s.leads = lease.epoch;
            s.standby = false;
            s.minVersion = 0;
            s.claimed = lease.claimed;
            s.handedAt = null;
            s.suspended = false;
            s.conflict = s.epoch === lease.epoch ? s.conflict : false;
          }
          s.epoch = lease.epoch;
          s.holder = this.id;
          s.lease = lease;
          s.version = m.version;
          s.rxT = t;
          s.lastSeq = Math.max(s.lastSeq, m.seq);
          s.lastSent = m;
          s.lastPublishT = t;
          if (m.type === "record") {
            this.hides = new Set([...(m.hides ?? []).map((h) => hideKey(h.kind, h.feed))]);
            const hb = this.hostBook();
            if (hb && hb.rotationNeededAbove !== null && m.key_gen > hb.rotationNeededAbove)
              hb.rotationNeededAbove = null;
            this.maxKeyGenSeen = Math.max(this.maxKeyGenSeen, m.key_gen);
            if (hb)
              hb.keyGen = Math.max(hb.keyGen, m.key_gen);
            this.record = m;
            for (const x of m.members)
              if (!this.directory.has(x.member))
                this.directory.set(x.member, x.owner);
            if (this.amended)
              this.learnReleased(m.released ?? []);
          } else {
            for (const d of m.devices)
              this.learnSource(d.member, d.source, d.kind);
            this.ownerStates.set(lease.scope, m);
          }
          break;
        }
        case "transfer": {
          const s = this.scope(m.scope);
          s.transferOut = { epoch: m.epoch, to: m.to, t, timeoutMs: m.timeout_ms ?? TRANSFER_TIMEOUT_MS, ready: false, handedSent: false };
          break;
        }
        case "ready": {
          const s = this.scope(m.scope);
          if (s.transferIn)
            s.transferIn.readyT = t;
          break;
        }
        case "handed": {
          const s = this.scope(m.scope);
          if (s.transferOut)
            s.transferOut.handedSent = true;
          if (s.leads !== null) {
            s.handed = s.leads;
            s.leads = null;
            s.standby = true;
            s.handedAt = t;
            s.handedTo = m.to;
            s.handedTransmitted = this.replay;
            this.onStepDown(m.scope);
          }
          break;
        }
        case "claim": {
          const s = this.scope(m.scope);
          if (this.amended && m.via === "transfer") {
            const p = s.transferOut;
            if (p) {
              p.witness ??= { granted: false, lastT: null, asked: 0 };
              p.witness.lastT = t;
              p.witness.asked += 1;
            }
            break;
          }
          const viaWitness = true;
          if (!s.claim || s.claim.epoch !== m.epoch)
            s.claim = { epoch: m.epoch, viaWitness, firstT: t, lastT: t, granted: false, refusedHard: 0 };
          else
            s.claim.lastT = t;
          break;
        }
        case "claim_result":
          if (m.result === "granted")
            this.witnessCore.commitGrant(m.lookup, m.scope, m.epoch, m.holder, t);
          break;
        case "invite":
          if (this.book && !this.book.invites.has(m.invite)) {
            const link = this.inviteLinks.get(m.invite);
            this.book.invites.set(m.invite, { msg: m, token: link?.token ?? "", t, used: 0, owners: [] });
          }
          break;
        case "grant":
          this.grants.put(m, t);
          if (this.book)
            this.book.transmittedRenewal.set(m.grant, Math.max(m.renewal, this.book.transmittedRenewal.get(m.grant) ?? -1));
          this.lastGrantRenewT.set(m.grant, t);
          break;
        case "revoke":
          this.applyRevoke(t, m);
          break;
        case "leave":
          this.left = true;
          break;
        case "join":
          this.left = false;
          break;
        case "hello":
          this.toldUnknown = false;
          break;
        default:
          break;
      }
    }
    learnSource(member, source, kind) {
      if (!this.book)
        return;
      const d = this.book.devices.get(member);
      if (d) {
        if (!d.source)
          d.source = source;
      } else
        this.book.devices.set(member, { member, kind, source });
    }
    send(m, to, meta = { cls: classOf(m) }) {
      const broken = this.guardSend(m, to);
      if (broken) {
        this.violations.push(`${this.now()}: ${broken}`);
        throw new RuleViolation(broken);
      }
      this.commitSend(m, to);
      this.transport?.send(this, m, to, meta);
    }
    trySend(m, to, meta) {
      try {
        this.send(m, to, meta);
        return true;
      } catch (e) {
        if (e instanceof RuleViolation) {
          this.note(`refused to send ${m.type}: ${e.rule}`);
          return false;
        }
        throw e;
      }
    }
    deliver(from, m, meta) {
      const t = this.now();
      if (!this.powered)
        return null;
      const errors = validate(m);
      if (errors.length) {
        this.refused.push(`invalid:${m && m.type}`);
        return "invalid message: " + errors.slice(0, 3).join("; ");
      }
      if ("session" in m && m.session !== this.session)
        return "message for another session";
      switch (m.type) {
        case "record":
        case "owner_state":
          this.deliverLease(t, from, m);
          return null;
        case "transfer":
          this.onTransfer(t, from, m);
          return null;
        case "ready":
          this.onReady(t, from, m);
          return null;
        case "handed":
          this.onHanded(t, from, m);
          return null;
        case "moved":
          this.onMoved(t, from, m);
          return null;
        case "order":
          this.onOrder(t, from, m);
          return null;
        case "invite":
          return null;
        case "join":
          return this.onJoin(t, from, m);
        case "grant":
          this.onGrant(t, from, m);
          return null;
        case "revoke":
          this.applyRevoke(t, m);
          return null;
        case "leave":
          this.onLeave(t, from, m);
          return null;
        case "projection":
          if (m.to === this.owner)
            this.projections.set(m.from, { msg: m, rxT: t });
          return null;
        case "unknown_member":
          this.toldUnknown = true;
          return null;
        case "hello":
          this.onHello(t, from, m);
          return null;
        case "claim":
          return this.onClaim(t, from, m);
        case "claim_result":
          this.onClaimResult(t, from, m);
          return null;
        case "sealed":
          this.onSealed(t, from, m, meta?.proof);
          return null;
      }
    }
    deliverLease(t, from, m) {
      const lease = m.lease;
      const { scope, epoch, holder } = lease;
      const s = this.scope(scope);
      const mine = s.epoch;
      const staleHides = m.type === "record" ? new Set((m.hides ?? []).map((h) => hideKey(h.kind, h.feed))) : new Set(m.feeds.filter((f) => f.privacy === "on").map((f) => hideKey("privacy", f.feed)));
      if (epoch > mine) {
        if (s.leads !== null && s.leads < epoch) {
          const led = s.leads;
          s.leads = null;
          s.standby = true;
          this.onStepDown(scope);
          this.note(`saw ${scope} epoch ${epoch} from ${holder}: stepped down`);
          this.onEvent?.({ kind: "step_down", scope, epoch: led, seen: epoch });
        }
        s.epoch = epoch;
        s.holder = holder;
        s.lease = lease;
        s.rxT = t;
        s.conflict = false;
        s.otherHolders.clear();
        s.lastSeq = m.seq;
        if (s.suspended)
          s.suspended = false;
        this.adopt(scope, m, staleHides);
        if (s.transferIn && s.transferIn.epoch <= epoch && holder !== this.id)
          s.transferIn = null;
        if (s.transferOut && s.transferOut.epoch <= epoch)
          s.transferOut = null;
        if (s.claim && s.claim.epoch <= epoch)
          s.claim = null;
      } else if (epoch === mine) {
        if (holder !== s.holder) {
          s.conflict = true;
          s.otherHolders.add(holder);
          if (s.leads !== epoch)
            s.holder = s.holder !== null && s.holder > holder ? s.holder : holder;
        }
        if (holder === s.holder) {
          s.rxT = t;
          s.lease = lease;
          s.lastSeq = Math.max(s.lastSeq, m.seq);
        }
        this.adopt(scope, m, staleHides);
      } else {
        this.refused.push(`stale:${m.type}:${epoch}`);
        const ids = this.hideIdsOf(m);
        const live = [...staleHides].filter((h) => !this.isReleased(ids.get(h)));
        if (s.leads !== null) {
          for (const h of live)
            this.keep(s, h, ids.get(h) ?? [], s.leads);
          if (this.leadsShowOrOwner(scope))
            this.absorbHides(scope, m);
        } else {
          for (const h of live) {
            this.stick(h, ids.get(h) ?? []);
            this.hides.add(h);
            this.keepPending(h, scope, true, ids.get(h) ?? []);
          }
        }
        if (!this.replay && s.leads !== null && m.lease.holder !== this.id)
          this.publishTo(scope, [from]);
      }
      if (m.type === "owner_state" && m.owner === this.owner) {
        for (const d of m.devices)
          this.learnSource(d.member, d.source, d.kind);
      }
    }
    leadsShowOrOwner(scope) {
      return this.leads(scope);
    }
    adopt(scope, m, hides) {
      if (m.type === "owner_state") {
        if (m.lease.epoch >= this.scope(scope).epoch)
          this.ownerStates.set(scope, m);
        this.clearPendingSeen(scope, hides);
        return;
      }
      const s = this.scope(scope);
      if (s.leads !== null)
        return;
      if (m.lease.holder === s.holder || !this.record || m.lease.epoch > this.record.lease.epoch)
        this.record = m;
      for (const x of m.members)
        if (!this.directory.has(x.member))
          this.directory.set(x.member, x.owner);
      this.maxKeyGenSeen = Math.max(this.maxKeyGenSeen, m.key_gen);
      if (this.amended)
        this.learnReleased(m.released ?? []);
      this.sticky = new Set([...this.sticky].filter((h) => !hides.has(h)));
      for (const k of [...this.stickyIds.keys()])
        if (!this.sticky.has(k))
          this.stickyIds.delete(k);
      this.hides = new Set([...hides, ...this.sticky]);
      this.clearPendingSeen(scope, hides);
    }
    clearPendingSeen(scope, hides) {
      for (const [k, p] of this.pendingHides) {
        if (p.scope === scope && hides.has(k))
          this.pendingHides.delete(k);
      }
    }
    hideIdsOf(m) {
      const out = new Map;
      if (!this.amended || m.type !== "record")
        return out;
      for (const h of m.hides ?? [])
        if (h.hide_ids?.length)
          out.set(hideKey(h.kind, h.feed), [...h.hide_ids]);
      return out;
    }
    isReleased(ids) {
      if (!this.amended || !ids)
        return false;
      let any = false;
      for (const x of ids) {
        any = true;
        if (!this.releasedIds.has(x))
          return false;
      }
      return any;
    }
    keep(s, k, ids, epoch) {
      const list = [...ids];
      const fresh = list.filter((x) => !this.releasedIds.has(x));
      if (list.length && !fresh.length)
        return;
      s.mustInclude.add(k);
      let kh = s.kept.get(k);
      if (!kh)
        s.kept.set(k, kh = { ids: new Map, legacy: false });
      if (!list.length)
        kh.legacy = true;
      for (const x of fresh)
        kh.ids.set(x, Math.max(kh.ids.get(x) ?? 0, epoch ?? 0));
    }
    stick(k, ids) {
      this.sticky.add(k);
      if (!this.amended)
        return;
      let st = this.stickyIds.get(k);
      if (!st)
        this.stickyIds.set(k, st = { ids: new Set, legacy: false });
      const list = [...ids];
      if (!list.length)
        st.legacy = true;
      for (const x of list)
        st.ids.add(x);
    }
    learnReleased(ids) {
      let fresh = false;
      for (const x of ids) {
        if (this.releasedIds.has(x))
          continue;
        this.releasedIds.add(x);
        fresh = true;
      }
      if (!fresh)
        return;
      while (this.releasedIds.size > RELEASED_MEMORY)
        this.releasedIds.delete(this.releasedIds.values().next().value);
      for (const sc of this.scopes.values()) {
        for (const [k, kh] of sc.kept) {
          for (const x of [...kh.ids.keys()])
            if (this.releasedIds.has(x))
              kh.ids.delete(x);
          if (!kh.ids.size && !kh.legacy) {
            sc.kept.delete(k);
            sc.mustInclude.delete(k);
          }
        }
      }
      for (const [k, st] of this.stickyIds) {
        for (const x of [...st.ids])
          if (this.releasedIds.has(x))
            st.ids.delete(x);
        if (!st.ids.size && !st.legacy) {
          this.stickyIds.delete(k);
          this.sticky.delete(k);
        }
      }
      for (const [k, p] of this.pendingHides) {
        if (!p.ids.size)
          continue;
        for (const x of [...p.ids])
          if (this.releasedIds.has(x))
            p.ids.delete(x);
        if (!p.ids.size)
          this.pendingHides.delete(k);
      }
    }
    release(s, k) {
      const ids = new Set(s.kept.get(k)?.ids.keys() ?? []);
      for (const h of this.record?.hides ?? [])
        if (hideKey(h.kind, h.feed) === k)
          for (const x of h.hide_ids ?? [])
            ids.add(x);
      for (const x of this.show?.hides.get(k)?.hide_ids ?? [])
        ids.add(x);
      if (!ids.size)
        return;
      this.learnReleased(ids);
      if (this.show)
        this.show.released = [...this.show.released.filter((x) => !ids.has(x)), ...ids].slice(-RELEASED_MAX);
    }
    keepPending(key, scope, fromSticky, ids = []) {
      if (this.replay)
        return;
      const { kind, feed } = parseHideKey(key);
      const action = kind === "brb" ? "brb_on" : kind === "off_air" ? "off_air" : kind === "privacy" ? "privacy_on" : "brb_on";
      const hideScope = action === "privacy_on" && feed ? ownerScope(this.feedOwner(feed) ?? this.host) : "show";
      const known = this.pendingHides.get(key);
      if (known && this.amended) {
        for (const x of ids)
          if (!this.releasedIds.has(x))
            known.ids.add(x);
      }
      if (!known) {
        const wait = fromSticky ? 0 : HIDE_REASSERT_MS - STEP_DOWN_REASSERT_MS;
        this.pendingHides.set(key, {
          action,
          scope: hideScope,
          feed,
          firstT: this.now(),
          lastT: this.now() - wait,
          passive: fromSticky && !this.mayOrder(action, feed, hideScope),
          interval: HIDE_REASSERT_MS,
          epochSent: this.scope(hideScope).epoch,
          ids: new Set(this.amended ? [...ids].filter((x) => !this.releasedIds.has(x)) : [])
        });
      }
    }
    onStepDown(scope) {
      if (this.replay)
        return;
      if (scope === "show" && this.show) {
        for (const [k, h] of this.show.hides)
          this.keepPending(k, "show", false, h.hide_ids ?? []);
        this.show = null;
      } else if (scope !== "show") {
        const om = this.ownerModels.get(scope);
        if (om) {
          for (const f of om.feeds.values())
            if (f.privacy === "on")
              this.keepPending(hideKey("privacy", f.feed), scope, false);
        }
        this.ownerModels.delete(scope);
      }
    }
    mayOrder(action, feed, scope) {
      if (scope !== "show") {
        const so = scopeOwner(scope);
        if (this.owner === so)
          return true;
        if (action === "privacy_on")
          return this.owner !== null && this.grants.has(so, this.owner, "feed.hide", this.now());
        return false;
      }
      const caps = this.showCaps();
      if (action === "brb_on" || action === "cancel_countdown")
        return caps.has("show.hide") || caps.has("show.mix");
      if (action === "off_air")
        return caps.has("show.hide") || caps.has("show.mix") || feed !== null && this.feedOwner(feed) === this.owner;
      return caps.has("show.mix");
    }
    permitted(t, by, m) {
      const senderOwner = this.ownerOf(by);
      if (m.scope !== "show") {
        const so = scopeOwner(m.scope);
        if (senderOwner === so)
          return true;
        if (m.action === "privacy_on" && senderOwner) {
          if (this.grants.has(so, senderOwner, "feed.hide", t))
            return true;
          if (so === this.owner) {
            for (const g of this.grants.issuedBy(so, t)) {
              if (g.msg.caps.includes("feed.hide") && g.msg.caps.includes("grant.attenuate"))
                return this.isShowMemberOwner(senderOwner);
            }
          }
        }
        return false;
      }
      const caps = this.showCaps(by);
      if (m.action === "brb_on" || m.action === "cancel_countdown")
        return caps.has("show.hide") || caps.has("show.mix");
      if (m.action === "off_air")
        return caps.has("show.hide") || caps.has("show.mix") || m.feed !== undefined && this.feedOwner(m.feed) === senderOwner;
      return caps.has("show.mix");
    }
    isShowMemberOwner(owner) {
      return !!this.record?.owners.some((o) => o.owner === owner && o.state === "joined");
    }
    onOrder(t, from, m) {
      const s = this.scope(m.scope);
      const feed = m.feed ?? null;
      const label = { action: m.action, feed };
      const tag = feed ? `${m.action}:${feed}` : m.action;
      const kind = HIDE_KIND[m.action];
      const hk = kind ? hideKey(kind, feed) : null;
      const ids = this.amended && kind && m.hide_id ? [m.hide_id] : [];
      if (s.leads === null || s.suspended) {
        if (kind && this.permitted(t, m.by, m)) {
          if (this.isReleased(ids)) {
            this.refused.push(`${tag}:released`);
            this.onEvent?.({ kind: "released_refused", scope: m.scope, hide: hk });
            return;
          }
          this.stick(hk, ids);
          this.hides.add(hk);
          this.applied.push(label);
          this.keepPending(hk, m.scope, true, ids);
          if (s.leads !== null)
            this.keep(s, hk, ids, s.leads);
        } else {
          this.refused.push(`${tag}:not_coordinator`);
          if (!this.replay)
            this.redirect(m.scope, from);
        }
        return;
      }
      if (!this.permitted(t, m.by, m)) {
        this.refused.push(`${tag}:not_permitted`);
        return;
      }
      if (HIDE_ACTIONS.has(m.action)) {
        if (this.isReleased(ids)) {
          this.refused.push(`${tag}:released`);
          this.onEvent?.({ kind: "released_refused", scope: m.scope, hide: hk });
          return;
        }
        this.applied.push(label);
        if (hk)
          this.keep(s, hk, ids, s.leads);
        s.minVersion = s.version + 1;
        this.applyHide(m.scope, m.action, feed, m.by, false, ids.length ? ids : undefined);
        return;
      }
      if (m.epoch !== s.leads || m.against !== s.version) {
        this.refused.push(`${tag}:stale`);
        return;
      }
      this.applied.push(label);
      const rel = RELEASES[m.action];
      if (rel) {
        if (this.amended)
          this.release(s, hideKey(rel, feed));
        s.mustInclude.delete(hideKey(rel, feed));
        s.kept.delete(hideKey(rel, feed));
      }
      s.minVersion = s.version + 1;
      this.applyShowMore(m.scope, m, t);
    }
    touch(scope) {
      const s = this.scope(scope);
      s.dirty = true;
      s.minVersion = Math.max(s.minVersion, s.version + 1);
    }
    redirect(scope, to) {
      const s = this.scope(scope);
      if (s.handed !== null && s.handedAt !== null && s.handedTransmitted && this.now() - s.handedAt <= MOVED_WINDOW_MS && s.handedTo) {
        const moved = { ...base("moved"), session: this.session, scope, epoch: s.handed + 1, holder: s.handedTo };
        this.trySend(moved, [to]);
      }
    }
    onTransfer(t, from, m) {
      if (m.to !== this.id)
        return;
      const s = this.scope(m.scope);
      if (s.epoch >= m.epoch)
        return;
      s.transferIn = { epoch: m.epoch, from: m.from, t, readyT: null, handed: false };
      this.note(`${m.from} offers ${m.scope} epoch ${m.epoch}`);
      if (!this.replay)
        this.maybeReady(m.scope);
    }
    maybeReady(scope) {
      const s = this.scope(scope);
      const p = s.transferIn;
      if (!p || p.handed)
        return;
      if (!this.canLead(scope))
        return;
      if (this.media && !this.media.readyToCarry(this.id))
        return;
      const msg = { ...base("ready"), session: this.session, scope, epoch: p.epoch, member: this.id };
      this.trySend(msg, [p.from]);
    }
    onReady(t, from, m) {
      const s = this.scope(m.scope);
      const p = s.transferOut;
      if (p && p.epoch === m.epoch && p.to === m.member && from === m.member) {
        p.ready = true;
        if (p.handedSent && s.handedTransmitted)
          return;
        if (!this.replay && this.witnessed(m.scope) && !p.witness?.granted) {
          this.askWitnessForTransfer(m.scope);
          return;
        }
        if (!this.replay) {
          const handed = { ...base("handed"), session: this.session, scope: m.scope, epoch: m.epoch, from: this.id, to: m.member };
          if (this.trySend(handed, [m.member]))
            this.note(`handed ${m.scope} to ${m.member} (epoch ${m.epoch})`);
        }
        return;
      }
      if (!this.replay && s.handed === m.epoch - 1)
        this.redirect(m.scope, from);
    }
    onHanded(t, from, m) {
      if (m.to !== this.id)
        return;
      const s = this.scope(m.scope);
      const p = s.transferIn;
      if (!p || p.epoch !== m.epoch)
        return;
      p.handed = true;
      if (!this.replay)
        this.takeLead(m.scope, m.epoch, "transfer");
    }
    onMoved(t, from, m) {
      const s = this.scope(m.scope);
      s.movedTo = m.holder;
      if (m.holder === this.id && s.transferIn && s.transferIn.epoch === m.epoch && !s.transferIn.handed) {
        s.transferIn.handed = true;
        if (!this.replay)
          this.takeLead(m.scope, m.epoch, "transfer");
      }
    }
    onHello(t, from, m) {
      if (this.replay)
        return;
      if (!this.leads("show")) {
        this.redirect("show", from);
        return;
      }
      const known = this.record?.members.some((x) => x.member === m.member && x.state !== "removed") || this.book?.devices.has(m.member);
      if (!known) {
        const um = { ...base("unknown_member"), session: this.session, member: m.member };
        this.trySend(um, [from]);
        return;
      }
      this.publishTo("show", [from]);
    }
    onJoin(t, from, m) {
      const hb = this.book;
      if (!hb || this.owner === null)
        return null;
      const inv = hb.invites.get(m.invite);
      if (!inv)
        return hb.owner === this.host ? "join for an unknown invite" : null;
      if (from !== m.member)
        return "join names another device or owner";
      if (t - inv.t > inv.msg.ttl_ms)
        return "invite used after it expired";
      const joinKey = `${m.invite}|${m.member}|${m.proof}|${t}`;
      if (hb.seenJoins.has(joinKey))
        return null;
      hb.seenJoins.add(joinKey);
      if (!this.replay && !verifyJoinProof(inv.token, this.session, m.invite, m.member, m.proof))
        return "join with a proof that doesn't match the invite";
      inv.used += 1;
      if (inv.used > inv.msg.uses)
        return "invite used more times than allowed";
      if (inv.owners.length && inv.owners[0] !== m.owner)
        return "invite reused by another owner";
      inv.owners.push(m.owner);
      hb.joined.set(m.member, { member: m.member, owner: m.owner, kind: m.kind, invite: m.invite, ...m.label ? { label: m.label } : {} });
      hb.left.delete(m.member);
      this.knownLeft.delete(m.member);
      hb.ownerRoles.set(m.owner, inv.msg.role);
      if (m.label && LABEL_RE.test(m.label))
        hb.ownerLabels.set(m.owner, m.label);
      this.note(`${m.member} joined with invite ${m.invite}`);
      if (!this.replay)
        this.afterJoin(m, inv.msg);
      return null;
    }
    onGrant(t, from, m) {
      const g = this.grants.get(m.grant);
      if (g && g.revokedT !== null)
        return;
      if (g && m.renewal <= g.msg.renewal)
        return;
      this.grants.put(m, t);
    }
    applyRevoke(t, m) {
      const g = this.grants.get(m.grant);
      if (!g)
        return;
      this.grants.revoke(m.grant, t);
      const hb = this.hostBook();
      if (!hb)
        return;
      const holders = new Set([...this.grants.grants.values()].map((x) => x.msg.holder));
      for (const oid of holders) {
        if (oid === this.host)
          continue;
        if (!this.grants.has(this.host, oid, "show.view", t) && this.grants.everHad(this.host, oid, "show.view") && !hb.removedOwners.has(oid)) {
          hb.removedOwners.add(oid);
          hb.rotationNeededAbove = hb.keyGen;
          this.note(`owner ${oid} removed`);
        }
      }
      if (this.leads("show"))
        this.touch("show");
    }
    onLeave(t, from, m) {
      if (from !== m.member)
        return;
      this.knownLeft.add(m.member);
      const hb = this.hostBook();
      if (hb) {
        hb.left.add(m.member);
        hb.rotationNeededAbove = hb.keyGen;
        if (this.leads("show"))
          this.touch("show");
      }
    }
    onClaim(t, from, m) {
      if (!this.serves.includes("witness"))
        return null;
      const key = `${m.scope}|${m.epoch}`;
      let set = this.witnessClaims.get(key);
      if (!set)
        this.witnessClaims.set(key, set = new Set);
      set.add(m.member);
      const transfer = this.amended && m.via === "transfer";
      if (transfer && m.from)
        this.witnessTransfers.set(`${m.scope}|${m.epoch}|${m.member}`, m.from);
      if (this.replay)
        return null;
      const sender = transfer ? m.from : m.member;
      const d = from === sender ? this.witnessCore.decide(m.lookup, m.scope, m.epoch, m.member, m.proof, t, { ...m.via ? { via: m.via } : {}, ...m.from ? { from: m.from } : {} }) : { result: "refused", holder: this.witnessCore.lease(m.lookup, m.scope)?.holder ?? m.member, epoch: this.witnessCore.lease(m.lookup, m.scope)?.epoch ?? m.epoch, retryAfterMs: undefined, reason: "bad_proof" };
      const res = {
        ...base("claim_result"),
        lookup: m.lookup,
        scope: m.scope,
        epoch: d.epoch,
        holder: d.holder,
        result: d.result,
        ...d.retryAfterMs !== undefined ? { retry_after_ms: Math.ceil(d.retryAfterMs) } : {},
        ...this.amended ? { reason: d.reason } : {}
      };
      this.trySend(res, [from], { cls: "witness" });
      return null;
    }
    onClaimResult(t, from, m) {
      if (this.amended) {
        this.onClaimResultAmended(m);
        return;
      }
      const s = this.scope(m.scope);
      if (!s.claim)
        return;
      if (m.epoch === s.claim.epoch && m.holder === this.id && (m.result === "granted" || s.claim.granted)) {
        s.claim.granted = true;
        if (!this.replay)
          this.takeLead(m.scope, m.epoch, "witness");
      } else if (m.result === "refused" && !s.claim.granted) {
        const behind = m.retry_after_ms === undefined && m.epoch < s.claim.epoch - 1;
        s.claim.refusedHard = behind ? s.claim.refusedHard + 1 : 0;
      }
    }
    onClaimResultAmended(m) {
      const s = this.scope(m.scope);
      const p = s.transferOut;
      const transfer = !!p?.witness && m.epoch === p.epoch && m.holder === p.to;
      this.onEvent?.({ kind: "claim_result", scope: m.scope, epoch: m.epoch, holder: m.holder, result: m.result, reason: m.reason ?? "none", transfer });
      if (m.result === "granted") {
        if (transfer) {
          if (!p.witness.granted) {
            p.witness.granted = true;
            this.note(`witness moved ${m.scope} to ${m.holder} (epoch ${m.epoch})`);
            if (!this.replay && p.ready && s.leads === p.epoch - 1 && !p.handedSent)
              this.sendHanded(m.scope);
          }
          return;
        }
        if (s.claim && m.epoch === s.claim.epoch && m.holder === this.id) {
          s.claim.granted = true;
          if (!this.replay)
            this.takeLead(m.scope, m.epoch, "witness");
        }
        return;
      }
      if (m.reason === "behind" && m.epoch > s.epoch) {
        this.adoptFromWitness(m.scope, m.epoch, m.holder, m.retry_after_ms);
        return;
      }
      if (s.claim && !s.claim.granted) {
        s.claim.lastReason = m.reason ?? "none";
        if (m.reason === "lease_live" && m.retry_after_ms !== undefined)
          s.claim.notBefore = this.now() + m.retry_after_ms;
      }
    }
    adoptFromWitness(scope, epoch, holder, retryAfterMs) {
      const s = this.scope(scope);
      if (epoch <= s.epoch)
        return;
      const t = this.now();
      const before = s.epoch;
      if (s.leads !== null && s.leads < epoch) {
        const led = s.leads;
        s.leads = null;
        s.standby = true;
        this.onStepDown(scope);
        this.note(`witness holds ${scope} epoch ${epoch} (${holder}): stepped down`);
        this.onEvent?.({ kind: "step_down", scope, epoch: led, seen: epoch });
      }
      const lease = { scope, epoch, holder, claimed: "witness", valid_for_ms: this.validForMs, lock_delay_ms: this.lockDelayMs };
      s.epoch = epoch;
      s.holder = holder;
      s.lease = lease;
      s.rxT = t - (this.validForMs + this.lockDelayMs) + (retryAfterMs ?? 0);
      s.conflict = false;
      s.otherHolders.clear();
      s.lastSeq = -1;
      if (s.suspended)
        s.suspended = false;
      if (s.transferIn && s.transferIn.epoch <= epoch && holder !== this.id)
        s.transferIn = null;
      if (s.transferOut && s.transferOut.epoch <= epoch)
        s.transferOut = null;
      if (s.claim && s.claim.epoch <= epoch)
        s.claim = null;
      this.note(`caught up with the witness: ${scope} epoch ${epoch} held by ${holder}`);
      this.onEvent?.({ kind: "adopted", scope, epoch, holder, from: before });
    }
    askWitnessForTransfer(scope) {
      const s = this.scope(scope);
      const p = s.transferOut;
      if (!p || !p.ready || !this.witness || s.leads !== p.epoch - 1 || p.witness?.granted)
        return false;
      if (p.witness?.lastT != null && this.now() - p.witness.lastT < TRANSFER_CLAIM_RETRY_MS)
        return false;
      const ck = this.claimKeyFor(scope);
      if (!ck)
        return false;
      const claim = {
        ...base("claim"),
        lookup: this.witness.lookup,
        scope,
        epoch: p.epoch,
        member: p.to,
        proof: claimProof(ck, this.witness.lookup, scope, p.epoch, p.to),
        via: "transfer",
        from: this.id
      };
      return this.trySend(claim, [this.witness.server], { cls: "witness" });
    }
    sendHanded(scope) {
      const p = this.scope(scope).transferOut;
      if (!p)
        return;
      const handed = { ...base("handed"), session: this.session, scope, epoch: p.epoch, from: this.id, to: p.to };
      if (this.trySend(handed, [p.to]))
        this.note(`handed ${scope} to ${p.to} (epoch ${p.epoch})`);
    }
    onSealed(t, from, m, proof) {
      if (this.serves.includes("witness")) {
        this.witnessCore.renew(m.lookup, m.scope, m.epoch, from, proof, t);
        return;
      }
      const key = this.sessionKey(m.key_gen);
      if (!key)
        return;
      const inner = open(m, key);
      if (inner)
        this.deliver(from, inner);
    }
    sessionKey(gen) {
      return this.book?.sessionKeys.get(gen) ?? this.sessionKeys.get(gen);
    }
    sessionKeys = new Map;
    start(scope) {
      this.takeLead(scope, 1, "start");
    }
    moveTo(scope, target) {
      const s = this.scope(scope);
      if (!this.leads(scope) || s.leads === null)
        throw new RuleViolation("transfer from a device that doesn't hold the lease");
      if (s.transferOut)
        throw new RuleViolation("a handover is already in progress");
      const msg = { ...base("transfer"), session: this.session, scope, epoch: s.leads + 1, from: this.id, to: target, timeout_ms: TRANSFER_TIMEOUT_MS };
      this.send(msg, [target]);
      this.note(`offered ${scope} to ${target}`);
    }
    takeoverOffer(scope, t = this.now()) {
      if (!this.canLead(scope) || this.leads(scope))
        return null;
      const s = this.scopes.get(scope);
      if (!s || !s.lease || s.rxT === null)
        return null;
      if (s.transferIn && !s.transferIn.handed)
        return null;
      const silent = t - s.rxT;
      if (silent < s.lease.valid_for_ms + s.lease.lock_delay_ms)
        return null;
      return {
        scope,
        silentMs: silent,
        holder: s.holder,
        prompt: `The coordinator hasn't answered for ${Math.floor(silent / 1000)} s. It may still be streaming. Take over from this device instead?`
      };
    }
    tap(scope) {
      const t = this.now();
      this.taps.push({ scope, t });
      return this.tryTakeover(scope, true);
    }
    tryTakeover(scope, tapped) {
      const t = this.now();
      const offer = this.takeoverOffer(scope, t);
      if (!offer)
        return false;
      const s = this.scope(scope);
      const lastTap = Math.max(-Infinity, ...this.taps.filter((x) => x.scope === scope).map((x) => x.t));
      const wait = s.lease.valid_for_ms + s.lease.lock_delay_ms;
      const tapOk = lastTap - s.rxT >= wait;
      const next = s.epoch + 1;
      if (this.witness && this.claimKeyFor(scope)) {
        if (!tapOk && !this.autoFailover(scope))
          return false;
        if (s.claim && s.claim.epoch === next) {
          if (s.claim.granted)
            return this.takeLead(scope, next, "witness");
          if (t - s.claim.lastT < CLAIM_RETRY_MS)
            return false;
          if (this.amended && s.claim.notBefore !== undefined && t < s.claim.notBefore)
            return false;
          if (!this.amended && tapOk && s.claim.refusedHard >= WITNESS_GIVE_UP) {
            this.note(`witness can't grant ${scope} epoch ${next}: taking over by the streamer's tap instead`);
            return this.takeLead(scope, next, "manual");
          }
        }
        const claim = {
          ...base("claim"),
          lookup: this.witness.lookup,
          scope,
          epoch: next,
          member: this.id,
          proof: claimProof(this.claimKeyFor(scope), this.witness.lookup, scope, next, this.id)
        };
        return this.trySend(claim, [this.witness.server], { cls: "witness" });
      }
      if (this.witnessed(scope))
        return false;
      if (!tapOk || !tapped && !tapOk)
        return false;
      return this.takeLead(scope, next, "manual");
    }
    claimKeyFor(scope) {
      const secret = this.book?.scopeSecrets.get(scope);
      if (!secret)
        return null;
      return this.claimKeyCache.get(scope) ?? this.cacheClaimKey(scope, secret);
    }
    claimKeyCache = new Map;
    cacheClaimKey(scope, secret) {
      const k = claimKey(secret, scope);
      this.claimKeyCache.set(scope, k);
      return k;
    }
    order(action, feed, opts = {}) {
      const scope = opts.scope ?? (action === "privacy_on" || action === "privacy_off" || action === "move_feed" || action === "end_feed" ? ownerScope(this.feedOwner(feed) ?? this.owner ?? this.host) : "show");
      const s = this.scope(scope);
      const epoch = Math.max(1, s.epoch);
      const against = s.leads !== null ? s.version : scope === "show" ? this.record?.version ?? 0 : this.ownerStates.get(scope)?.version ?? 0;
      const hideId = this.amended && (action === "brb_on" || action === "off_air") ? newShortId(this.rand) : undefined;
      const msg = {
        ...base("order"),
        session: this.session,
        scope,
        epoch,
        against,
        action,
        ...feed ? { feed } : {},
        ...opts.to ? { to: opts.to } : {},
        by: this.id,
        ...hideId ? { hide_id: hideId } : {}
      };
      const targets = this.orderTargets(scope, action, feed ?? null);
      if (s.leads !== null && !s.suspended) {
        const others = HIDE_ACTIONS.has(action) ? targets.filter((x) => x !== this.id) : [];
        if (this.transport)
          this.trySend(msg, [this.id, ...others]);
        else {
          this.deliver(this.id, msg);
          if (others.length)
            this.trySend(msg, others);
        }
        return msg;
      }
      if (HIDE_KIND[action]) {
        const hk = hideKey(HIDE_KIND[action], feed ?? null);
        const ids = new Set([...this.pendingHides.get(hk)?.ids ?? [], ...hideId ? [hideId] : []]);
        this.pendingHides.set(hk, { action, scope, feed: feed ?? null, firstT: this.now(), lastT: this.now(), passive: false, interval: HIDE_REASSERT_MS, epochSent: s.epoch, ids });
      }
      if (!targets.length)
        return msg;
      this.trySend(msg, targets);
      return msg;
    }
    broadcastHide(msg, targets) {
      if (targets.length)
        this.trySend(msg, targets);
    }
    orderTargets(scope, action, feed) {
      const s = this.scope(scope);
      const holder = s.holder && s.holder !== this.id ? s.holder : null;
      if (!HIDE_ACTIONS.has(action))
        return holder ? [holder] : [];
      const out = new Set;
      if (holder)
        out.add(holder);
      const rec = this.record;
      if (scope === "show") {
        for (const x of rec?.members ?? [])
          if (x.state === "joined" && x.caps.includes("show.mix") && x.member !== this.id)
            out.add(x.member);
      } else {
        const so = scopeOwner(scope);
        for (const x of rec?.members ?? [])
          if (x.state === "joined" && x.owner === so && x.member !== this.id)
            out.add(x.member);
        if (so === this.owner) {
          for (const d of this.ownDevices())
            if (d !== this.id)
              out.add(d);
        }
      }
      return [...out];
    }
    invite(role, offers, opts = {}) {
      if (!this.book || !this.owner)
        throw new Error("only an owner's device can invite");
      const token = newInviteToken(this.rand);
      const msg = {
        ...base("invite"),
        session: this.session,
        invite: newShortId(this.rand),
        issuer: this.owner,
        role,
        offers,
        uses: opts.uses ?? 1,
        ttl_ms: opts.ttlMs ?? 300000,
        issued: this.wall()
      };
      this.inviteLinks.set(msg.invite, { invite: msg, token });
      this.send(msg, [], { cls: "membership" });
      const rec = this.book.invites.get(msg.invite);
      rec.token = token;
      return { invite: msg, link: inviteLink(this.session, msg.invite, token, opts.server), token };
    }
    join(invite, token, to, label) {
      if (!this.owner)
        throw new Error("a server doesn't join");
      this.joinedInvite = { invite, token };
      const msg = {
        ...base("join"),
        session: this.session,
        invite: invite.invite,
        proof: joinProof(token, this.session, invite.invite, this.id),
        owner: this.owner,
        member: this.id,
        kind: this.kind,
        ...label ? { label } : {}
      };
      this.left = false;
      this.send(msg, to, { cls: "membership" });
    }
    joinedInvite = null;
    grant(holder, caps, level, location, to, opts = {}) {
      if (!this.owner || !this.book)
        throw new Error("only an owner's device can grant");
      const msg = {
        ...base("grant"),
        session: this.session,
        grant: newShortId(this.rand),
        invite: opts.invite ?? null,
        parent: opts.parent ?? null,
        issuer: this.owner,
        holder,
        caps,
        level,
        location,
        ...opts.ingests ? { ingests: opts.ingests } : {},
        ttl_ms: opts.ttlMs ?? 600000,
        issued: this.wall(),
        renewal: 0,
        state: "active"
      };
      this.book.grantKeys.set(msg.grant, newKey(this.rand));
      this.send(msg, to, { cls: "membership" });
      return msg;
    }
    revoke(grant, to, reason = "removed") {
      const msg = { ...base("revoke"), session: this.session, grant, by: this.id, reason };
      this.send(msg, to, { cls: "membership" });
    }
    leave(to) {
      const msg = { ...base("leave"), session: this.session, member: this.id };
      this.send(msg, to, { cls: "membership" });
    }
    wake() {
      this.powered = true;
      for (const [scope, s] of this.scopes) {
        if (s.leads !== null) {
          s.suspended = true;
          this.onStepDownSuspend(scope);
        }
        s.rxT = s.rxT === null ? null : Math.min(s.rxT, this.now() - (s.lease ? s.lease.valid_for_ms + 1 : 0));
        s.transferIn = null;
        s.transferOut = null;
        s.claim = null;
      }
      if (!this.replay && this.record) {
        const known = [...this.scopes.entries()].filter(([, s]) => s.epoch > 0).map(([scope, s]) => ({ scope, epoch: s.epoch }));
        const hello = { ...base("hello"), session: this.session, member: this.id, known };
        const to = (this.record.members ?? []).filter((x) => x.member !== this.id && x.state === "joined" && x.kind !== "server").map((x) => x.member);
        this.trySend(hello, to);
      }
    }
    onStepDownSuspend(scope) {
      if (scope === "show" && this.show)
        for (const [k, h] of this.show.hides)
          this.keepPending(k, "show", false, h.hide_ids ?? []);
      if (scope !== "show") {
        const om = this.ownerModels.get(scope);
        if (om) {
          for (const f of om.feeds.values())
            if (f.privacy === "on")
              this.keepPending(hideKey("privacy", f.feed), scope, false);
        }
      }
    }
    powerOff() {
      this.powered = false;
    }
    takeLead(scope, epoch, claimed) {
      const s = this.scope(scope);
      if (claimed !== "start" && epoch !== s.epoch + 1)
        return false;
      if (scope === "show")
        this.show = this.initShowModel();
      else
        this.ownerModels.set(scope, this.initOwnerModel(scope));
      for (const [k, p] of this.pendingHides) {
        if (p.scope !== scope)
          continue;
        this.applyHide(scope, p.action, p.feed, this.id, true, p.ids.size ? p.ids : undefined);
        if (scope === "show")
          this.keep(s, k, p.ids, epoch);
      }
      for (const k of this.sticky) {
        const { kind, feed } = parseHideKey(k);
        const st = this.stickyIds.get(k);
        if (scope === "show" && kind !== "privacy")
          this.applyHide("show", kind === "brb" ? "brb_on" : "off_air", feed, this.id, true, st && !st.legacy && st.ids.size ? st.ids : undefined);
      }
      this.imposeKeptHides(scope);
      const msg = scope === "show" ? this.buildRecord(epoch, claimed, s.leads === epoch ? s.version : 0) : this.buildOwnerState(scope, epoch, claimed, 0);
      if (!msg)
        return false;
      const ok = this.trySendLease(scope, msg);
      if (ok) {
        this.note(`coordinating ${scope} at epoch ${epoch} (${claimed})`);
        this.onEvent?.({ kind: "lead", scope, epoch, claimed });
        if (s.transferIn?.epoch === epoch)
          s.transferIn = null;
        s.claim = null;
        if (scope === "show")
          this.rotateKeyIfNeeded();
      } else if (scope === "show")
        this.show = null;
      else
        this.ownerModels.delete(scope);
      return ok;
    }
    initShowModel() {
      const rec = this.record;
      const feeds = new Map;
      for (const f of rec?.feeds ?? [])
        feeds.set(f.feed, { ...f, want: f.on_air });
      const hides = new Map;
      for (const h of rec?.hides ?? []) {
        if (this.isReleased(h.hide_ids))
          continue;
        hides.set(hideKey(h.kind, h.feed), { ...h, ...h.hide_ids ? { hide_ids: h.hide_ids.filter((x) => !this.releasedIds.has(x)) } : {} });
      }
      return {
        output: rec ? { ...rec.output } : { state: "live", showing: "program", since: this.wall() },
        feeds,
        ingests: rec?.ingests ? rec.ingests.map((i) => ({ ...i, ...i.feeds ? { feeds: [...i.feeds] } : {} })) : [],
        hides,
        ...rec?.reach ? { reach: rec.reach } : {},
        dropped: new Set,
        released: this.amended ? [...rec?.released ?? []] : []
      };
    }
    initOwnerModel(scope) {
      const prev = this.ownerStates.get(scope);
      const feeds = new Map;
      for (const f of prev?.feeds ?? [])
        feeds.set(f.feed, { ...f });
      for (const f of this.book?.feeds.values() ?? []) {
        if (f.owner === this.owner && !feeds.has(f.feed))
          feeds.set(f.feed, { feed: f.feed, carrier: this.id, state: "open", privacy: "off" });
      }
      for (const f of feeds.values())
        if (f.state === "open" && this.kind !== "companion")
          f.carrier = this.id;
      return { feeds };
    }
    applyHide(scope, action, feed, by, quiet = false, ids) {
      const s = this.scope(scope);
      let changed = false;
      const named = ids && this.amended ? [...ids] : [];
      const fresh = named.filter((x) => !this.releasedIds.has(x));
      if (named.length && !fresh.length)
        return;
      const merge = (e) => {
        if (!fresh.length)
          return;
        const all = [...new Set([...e.hide_ids ?? [], ...fresh])].filter((x) => !this.releasedIds.has(x)).slice(-16);
        if (JSON.stringify(all) !== JSON.stringify(e.hide_ids ?? [])) {
          e.hide_ids = all;
          changed = true;
        }
      };
      if (scope === "show" && this.show) {
        const kind = HIDE_KIND[action];
        if (kind === "brb") {
          const e = this.show.hides.get(hideKey("brb"));
          if (!e) {
            this.show.hides.set(hideKey("brb"), { kind: "brb", by, since: this.wall(), ...fresh.length ? { hide_ids: fresh.slice(-16) } : {} });
            changed = true;
          } else
            merge(e);
        } else if (kind === "off_air" && feed && this.show.feeds.has(feed)) {
          const e = this.show.hides.get(hideKey("off_air", feed));
          if (!e) {
            this.show.hides.set(hideKey("off_air", feed), { kind: "off_air", feed, by, since: this.wall(), ...fresh.length ? { hide_ids: fresh.slice(-16) } : {} });
            changed = true;
          } else
            merge(e);
          this.show.feeds.get(feed).want = false;
        } else if (action === "cancel_countdown")
          changed = true;
      } else if (scope !== "show") {
        const om = this.ownerModels.get(scope);
        if (om && action === "privacy_on" && feed) {
          const f = om.feeds.get(feed);
          if (f && f.privacy !== "on") {
            f.privacy = "on";
            changed = true;
          }
        }
      }
      if (changed)
        s.dirty = true;
      if (!quiet && !this.replay)
        this.publish(scope);
    }
    applyShowMore(scope, m, t) {
      const feed = m.feed ?? null;
      if (scope === "show" && this.show) {
        const sm = this.show;
        switch (m.action) {
          case "brb_off":
            sm.hides.delete(hideKey("brb"));
            break;
          case "on_air":
            if (feed) {
              sm.hides.delete(hideKey("off_air", feed));
              const f = sm.feeds.get(feed);
              if (f)
                f.want = true;
            }
            break;
          case "go_live":
            sm.output = { ...sm.output, state: "live", since: this.wall() };
            break;
          case "end":
            sm.output = { state: "not_live", showing: sm.output.showing, since: this.wall() };
            for (const f of sm.feeds.values())
              f.want = false;
            break;
          default:
            break;
        }
      } else if (scope !== "show") {
        const om = this.ownerModels.get(scope);
        if (om && feed) {
          const f = om.feeds.get(feed);
          if (f) {
            if (m.action === "privacy_off")
              f.privacy = "off";
            else if (m.action === "end_feed") {
              f.state = "closed";
              f.carrier = null;
            } else if (m.action === "move_feed" && m.to && this.book?.devices.has(m.to))
              f.carrier = m.to;
          }
        }
      }
      this.scope(scope).dirty = true;
      if (!this.replay)
        this.publish(scope);
    }
    absorbHides(scope, m) {
      if (m.type === "record") {
        for (const h of m.hides ?? []) {
          if (h.kind === "privacy")
            continue;
          this.applyHide("show", h.kind === "brb" ? "brb_on" : "off_air", h.feed ?? null, this.memberKnown(h.by) ? h.by : this.id, true, h.hide_ids?.length ? h.hide_ids : undefined);
        }
      } else {
        for (const f of m.feeds)
          if (f.privacy === "on")
            this.applyHide(scope, "privacy_on", f.feed, this.id, true);
      }
      this.touch(scope);
      if (!this.replay)
        this.publish(scope);
    }
    memberKnown(member) {
      return !!this.record?.members.some((x) => x.member === member);
    }
    buildRecord(epoch, claimed, prevVersion) {
      const sm = this.show;
      const hb = this.book;
      if (!sm || !hb)
        return null;
      const t = this.now();
      const s = this.scope("show");
      const owners = [{ owner: this.host, role: "host", state: "joined", ...hb.label ? { label: hb.label } : {} }];
      const otherOwners = new Set([...hb.joined.values()].map((j) => j.owner));
      for (const o of this.record?.owners ?? [])
        if (o.owner !== this.host)
          otherOwners.add(o.owner);
      for (const oid of [...otherOwners].sort()) {
        if (sm.dropped.has(oid))
          continue;
        const role = hb.ownerRoles.get(oid) ?? this.record?.owners.find((o) => o.owner === oid)?.role ?? "guest";
        const removed = hb.removedOwners.has(oid) || !this.grants.has(this.host, oid, "show.view", t, GRANT_MARGIN_MS);
        const label = hb.ownerLabels.get(oid) ?? this.record?.owners.find((o) => o.owner === oid)?.label;
        owners.push({ owner: oid, role, state: removed ? "removed" : "joined", ...label ? { label } : {} });
      }
      const ownerState = new Map(owners.map((o) => [o.owner, o.state]));
      const members = [];
      for (const d of hb.devices.values()) {
        members.push({ member: d.member, owner: this.host, kind: d.kind, caps: [...d.caps ?? ["show.view"]], state: hb.left.has(d.member) ? "left" : "joined" });
      }
      const listed = new Set(members.map((x) => x.member));
      const others = new Map;
      for (const x of this.record?.members ?? [])
        if (!listed.has(x.member) && !sm.dropped.has(x.member))
          others.set(x.member, { ...x });
      for (const j of hb.joined.values()) {
        if (listed.has(j.member) || sm.dropped.has(j.member))
          continue;
        const g = this.showGrantFor(j.owner, t);
        others.set(j.member, { member: j.member, owner: j.owner, kind: j.kind, caps: [], state: "joined", grant: g?.msg.grant ?? others.get(j.member)?.grant ?? null });
      }
      for (const x of others.values()) {
        if (x.owner === null) {
          members.push({ ...x, caps: [], state: "joined" });
          continue;
        }
        const os = ownerState.get(x.owner);
        const g = this.showGrantFor(x.owner, t);
        let state = hb.left.has(x.member) ? "left" : os === "removed" ? "removed" : x.state === "removed" ? "removed" : "joined";
        if (state === "joined" && !hb.joined.has(x.member))
          state = x.state === "joined" ? "left" : x.state;
        const caps = state === "joined" && g ? ["show.view", "show.hide", "show.mix"].filter((c) => this.grants.liveCaps(this.host, x.owner, t, GRANT_MARGIN_MS).has(c)) : x.caps.filter((c) => state !== "joined" || this.grants.liveCaps(this.host, x.owner, t, GRANT_MARGIN_MS).has(c));
        members.push({ member: x.member, owner: x.owner, kind: x.kind, caps, state, grant: g?.msg.grant ?? x.grant ?? null });
      }
      if (this.witness && !members.some((x) => x.member === this.witness.server)) {
        members.push({ member: this.witness.server, owner: null, kind: "server", caps: [], state: "joined", serves: ["witness", "relay"] });
      }
      const memberState = new Map(members.map((x) => [x.member, x]));
      const facts = new Map((this.media?.ingest() ?? []).map((f) => [f.feed, f]));
      for (const fi of hb.feeds.values()) {
        if (!sm.feeds.has(fi.feed) && (fi.owner === this.host || ownerState.get(fi.owner) === "joined")) {
          sm.feeds.set(fi.feed, {
            feed: fi.feed,
            owner: fi.owner,
            carrier: null,
            state: "open",
            arriving: "unknown",
            on_air: false,
            want: fi.owner === this.host,
            ...fi.ingest ? { ingest: fi.ingest } : {},
            ...fi.label ? { label: fi.label } : {}
          });
        }
      }
      const feeds = [];
      for (const f of sm.feeds.values()) {
        const fact = facts.get(f.feed);
        const ostate = ownerState.get(f.owner);
        let state = f.state;
        if (ostate !== "joined")
          state = "closed";
        let carrier = fact ? fact.carrier : f.carrier;
        const c = carrier ? memberState.get(carrier) : undefined;
        if (!c || c.state !== "joined" || c.owner !== f.owner)
          carrier = null;
        if (state === "closed")
          carrier = null;
        const arriving = state === "closed" ? f.arriving : fact ? fact.arriving : this.media ? "unknown" : f.arriving;
        const consent = f.owner === this.host || this.grants.has(f.owner, this.host, "feed.on_air", t, GRANT_MARGIN_MS);
        const offHide = sm.hides.has(hideKey("off_air", f.feed));
        const onAir = f.want && state === "open" && consent && !offHide && sm.output.state !== "not_live" && (this.media ? arriving === "up" && carrier !== null : true);
        if (!consent && f.owner !== this.host)
          f.want = f.want && false;
        feeds.push({
          feed: f.feed,
          owner: f.owner,
          carrier,
          state,
          arriving,
          on_air: onAir,
          ...f.ingest ? { ingest: f.ingest } : {},
          ...f.label ? { label: f.label } : {}
        });
      }
      const feedIds = new Set(feeds.map((f) => f.feed));
      const hides = [];
      for (const h of sm.hides.values()) {
        if (h.kind !== "brb" && (!h.feed || !feedIds.has(h.feed)))
          continue;
        if (h.hide_ids?.length) {
          const ids = h.hide_ids.filter((x) => !this.releasedIds.has(x));
          if (!ids.length)
            continue;
          hides.push({ ...h, hide_ids: ids, by: memberState.has(h.by) ? h.by : this.id });
          continue;
        }
        hides.push({ ...h, by: memberState.has(h.by) ? h.by : this.id });
      }
      for (const [, st] of this.ownerStates) {
        for (const f of st.feeds) {
          if (f.privacy === "on" && feedIds.has(f.feed) && !sm.hides.has(hideKey("privacy", f.feed))) {
            hides.push({ kind: "privacy", feed: f.feed, by: f.carrier && memberState.has(f.carrier) ? f.carrier : this.id, since: this.wall() });
          }
        }
      }
      const brb = hides.some((h) => h.kind === "brb");
      const output = { ...sm.output, showing: sm.output.showing === "unknown" ? "unknown" : brb ? "cover" : "program" };
      const keyGen = hb.keyGen;
      const ingests = this.buildIngests(sm, feeds);
      const lease = { scope: "show", epoch, holder: this.id, claimed, valid_for_ms: this.validForMs, lock_delay_ms: this.lockDelayMs };
      const released = this.amended ? sm.released.slice(-RELEASED_MAX) : [];
      const body = { output, owners, members, feeds, ingests, hides, keyGen, released };
      const bodyKey = JSON.stringify(body);
      const changed = bodyKey !== this.lastShowBody || s.dirty || s.leads !== epoch;
      this.lastShowBody = bodyKey;
      const version = changed ? Math.max(prevVersion + 1, s.minVersion, 1) : Math.max(prevVersion, s.minVersion, 1);
      s.seq += 1;
      const rec = {
        ...base("record"),
        session: this.session,
        lease,
        version,
        seq: s.seq,
        key_gen: keyGen,
        output,
        owners,
        members,
        feeds,
        ...ingests.length ? { ingests } : {},
        ...hides.length ? { hides } : {},
        ...released.length ? { released } : {},
        ...sm.reach ? { reach: sm.reach } : {}
      };
      return rec;
    }
    lastShowBody = "";
    lastOwnerBody = new Map;
    showGrantFor(owner, t) {
      for (const g of this.grants.issuedBy(this.host, t, GRANT_MARGIN_MS))
        if (g.msg.holder === owner && g.msg.caps.includes("show.view"))
          return g;
      return null;
    }
    buildIngests(sm, feeds) {
      const out = sm.ingests.map((i) => ({ ...i, ...i.feeds ? { feeds: [...i.feeds] } : {} }));
      const byId = new Map(out.map((i) => [i.ingest, i]));
      for (const f of feeds) {
        if (!f.ingest)
          continue;
        let ing = byId.get(f.ingest);
        if (!ing) {
          ing = { ingest: f.ingest, owner: this.host, protocol: "srt", shared: f.owner !== this.host };
          out.push(ing);
          byId.set(f.ingest, ing);
        }
        if (f.owner !== this.host)
          ing.shared = true;
        if (ing.shared) {
          ing.feeds = ing.feeds ?? [];
          if (!ing.feeds.includes(f.feed))
            ing.feeds.push(f.feed);
        }
      }
      sm.ingests = out;
      return out;
    }
    buildOwnerState(scope, epoch, claimed, prevVersion) {
      const om = this.ownerModels.get(scope);
      if (!om || !this.book || !this.owner)
        return null;
      const s = this.scope(scope);
      const feeds = [...om.feeds.values()].map((f) => ({ ...f, carrier: f.state === "closed" ? null : f.carrier }));
      const devices = [...this.book.devices.values()].filter((d) => d.source).map((d) => ({ member: d.member, source: d.source, kind: d.kind }));
      const grants = [...this.book.grants.grants.values()].filter((g) => g.msg.issuer === this.owner && this.grants.live(g, this.now())).map((g) => g.msg.grant);
      const body = JSON.stringify({ feeds, devices, af: this.book.autoFailover, grants });
      const changed = body !== this.lastOwnerBody.get(scope) || s.dirty || s.leads !== epoch;
      this.lastOwnerBody.set(scope, body);
      const version = changed ? Math.max(prevVersion + 1, s.minVersion, 1) : Math.max(prevVersion, s.minVersion, 1);
      s.seq += 1;
      return {
        ...base("owner_state"),
        session: this.session,
        owner: this.owner,
        lease: { scope, epoch, holder: this.id, claimed, valid_for_ms: this.validForMs, lock_delay_ms: this.lockDelayMs },
        version,
        seq: s.seq,
        feeds,
        devices,
        auto_failover: this.book.autoFailover,
        ...grants.length ? { grants: [...new Set(grants)].slice(0, 64) } : {}
      };
    }
    leaseRecipients(scope) {
      if (scope === "show") {
        const rec = this.record;
        const hb = this.hostBook();
        return (rec?.members ?? []).filter((x) => x.member !== this.id && x.state === "joined" && x.kind !== "server" && !hb?.left.has(x.member) && !(x.owner && hb?.removedOwners.has(x.owner))).map((x) => x.member);
      }
      return this.ownDevices().filter((d) => d !== this.id && !this.knownLeft.has(d) && !this.hostBook()?.left.has(d) && !this.leftOwnDevice(d));
    }
    leftOwnDevice(d) {
      const x = this.record?.members.find((m) => m.member === d);
      return !!x && x.state === "left";
    }
    trySendLease(scope, msg) {
      const to = scope === "show" ? this.leaseRecipientsAfter(msg) : this.leaseRecipients(scope);
      const ok = this.trySend(msg, to, { cls: "state" });
      if (ok) {
        this.scope(scope).dirty = false;
        this.renewAtWitness(scope, msg);
      }
      return ok;
    }
    leaseRecipientsAfter(rec) {
      return rec.members.filter((x) => x.member !== this.id && x.state === "joined" && x.kind !== "server").map((x) => x.member);
    }
    renewAtWitness(scope, msg) {
      if (!this.witness || this.replay)
        return;
      const ck = this.claimKeyFor(scope);
      const key = this.sessionKey(this.hostKeyGen());
      if (!ck || !key)
        return;
      const env = seal(msg, { lookup: this.witness.lookup, scope, epoch: msg.lease.epoch, keyGen: this.hostKeyGen(), to: "all", key }, this.rand);
      const proof = claimProof(ck, this.witness.lookup, scope, msg.lease.epoch, this.id);
      this.trySend(env, [this.witness.server], { cls: "witness", proof });
    }
    hostKeyGen() {
      return this.record?.key_gen ?? this.book?.keyGen ?? 0;
    }
    imposeKeptHides(scope) {
      const s = this.scope(scope);
      for (const k of s.mustInclude) {
        const { kind, feed } = parseHideKey(k);
        const kh = this.amended ? s.kept.get(k) : undefined;
        const ids = kh && !kh.legacy && kh.ids.size ? [...kh.ids.keys()] : undefined;
        if (scope === "show" && kind !== "privacy")
          this.applyHide("show", kind === "brb" ? "brb_on" : "off_air", feed, this.id, true, ids);
        else if (scope !== "show" && kind === "privacy" && feed)
          this.applyHide(scope, "privacy_on", feed, this.id, true);
      }
    }
    publish(scope) {
      const s = this.scope(scope);
      if (!this.leads(scope) || s.leads === null)
        return false;
      this.imposeKeptHides(scope);
      if (scope === "show")
        this.rotateKeyIfNeeded();
      const msg = scope === "show" ? this.buildRecord(s.leads, s.claimed ?? "manual", s.version) : this.buildOwnerState(scope, s.leads, s.claimed ?? "manual", s.version);
      if (!msg)
        return false;
      return this.trySendLease(scope, msg);
    }
    publishTo(scope, to) {
      const s = this.scope(scope);
      if (!this.leads(scope) || !s.lastSent)
        return;
      const fresh = scope === "show" ? this.buildRecord(s.leads, s.claimed ?? "manual", s.version) : this.buildOwnerState(scope, s.leads, s.claimed ?? "manual", s.version);
      if (!fresh)
        return;
      const all = scope === "show" ? this.leaseRecipientsAfter(fresh) : this.leaseRecipients(scope);
      const targets = [...new Set([...all, ...to.filter((x) => scope !== "show" ? this.book?.devices.has(x) : all.includes(x))])];
      if (this.trySend(fresh, targets, { cls: "state" })) {
        s.dirty = false;
        this.renewAtWitness(scope, fresh);
      }
    }
    rotateKeyIfNeeded() {
      const hb = this.hostBook();
      if (!hb || hb.rotationNeededAbove === null || hb.keyGen > hb.rotationNeededAbove)
        return;
      hb.keyGen = hb.rotationNeededAbove + 1;
      hb.sessionKeys.set(hb.keyGen, newKey(this.rand));
      this.note(`rotated the session key to generation ${hb.keyGen}`);
      this.onKeyRotated?.(hb.keyGen, hb.sessionKeys.get(hb.keyGen));
    }
    onKeyRotated;
    tick() {
      if (!this.powered || this.replay)
        return;
      const t = this.now();
      for (const [scope, s] of this.scopes) {
        if (s.transferOut && !s.transferOut.ready && t - s.transferOut.t > s.transferOut.timeoutMs) {
          this.note(`handover of ${scope} to ${s.transferOut.to} got no ready: nothing changed`);
          s.transferOut = null;
        }
        if (s.transferOut && s.transferOut.ready && this.witnessed(scope) && !s.transferOut.witness?.granted && this.leads(scope))
          this.askWitnessForTransfer(scope);
        if (s.transferIn && !s.transferIn.handed) {
          if (t - s.transferIn.t > (this.witnessed(scope) ? TRANSFER_IN_WAIT_MS : TRANSFER_TIMEOUT_MS + 5000))
            s.transferIn = null;
          else if (s.transferIn.readyT === null || t - s.transferIn.readyT >= READY_RETRY_MS)
            this.maybeReady(scope);
        }
        if (this.leads(scope)) {
          if (s.dirty || s.lastPublishT === null || t - s.lastPublishT >= PUBLISH_INTERVAL_MS)
            this.publish(scope);
          continue;
        }
        if (this.canLead(scope) && (s.claim || this.witness && this.autoFailover(scope)))
          this.tryTakeover(scope, false);
        else if (this.canLead(scope) && this.taps.some((x) => x.scope === scope && s.rxT !== null && x.t > s.rxT))
          this.tryTakeover(scope, true);
      }
      if (this.leads("show"))
        this.refreshShowFacts();
      this.reassertHides(t);
      this.renewGrants(t);
      this.sendProjections(t);
    }
    refreshShowFacts() {
      const s = this.scope("show");
      if (!this.show || s.leads === null)
        return;
      const probe = this.buildRecord(s.leads, s.claimed ?? "manual", s.version);
      s.seq -= 1;
      if (probe && probe.version !== s.version) {
        s.dirty = true;
        this.lastShowBody = "";
        this.publish("show");
      }
    }
    reassertHides(t) {
      for (const [k, p] of this.pendingHides) {
        const held = this.hides.has(k) || this.sticky.has(k) || !p.passive;
        if (!held) {
          this.pendingHides.delete(k);
          continue;
        }
        if (p.passive)
          continue;
        if (this.leads(p.scope)) {
          this.applyHide(p.scope, p.action, p.feed, this.id, false, p.ids.size ? p.ids : undefined);
          const sc = this.scope(p.scope);
          if (this.amended)
            this.keep(sc, k, p.ids, sc.leads);
          else
            sc.mustInclude.add(k);
          this.pendingHides.delete(k);
          continue;
        }
        const s = this.scope(p.scope);
        const newEpoch = s.epoch !== p.epochSent;
        if (!newEpoch && p.lastT !== null && t - p.lastT < p.interval)
          continue;
        if (!this.mayOrder(p.action, p.feed, p.scope)) {
          p.passive = true;
          continue;
        }
        const targets = this.orderTargets(p.scope, p.action, p.feed);
        if (!targets.length)
          continue;
        const hideId = this.amended && p.scope === "show" ? [...p.ids].filter((x) => !this.releasedIds.has(x)).pop() : undefined;
        const msg = {
          ...base("order"),
          session: this.session,
          scope: p.scope,
          epoch: Math.max(1, s.epoch),
          against: p.scope === "show" ? this.record?.version ?? 0 : this.ownerStates.get(p.scope)?.version ?? 0,
          action: p.action,
          ...p.feed ? { feed: p.feed } : {},
          by: this.id,
          ...hideId ? { hide_id: hideId } : {}
        };
        p.interval = newEpoch ? HIDE_REASSERT_MS : Math.min(HIDE_REASSERT_MAX_MS, p.interval * 2);
        p.epochSent = s.epoch;
        p.lastT = t;
        this.trySend(msg, targets);
      }
    }
    renewGrants(t) {
      if (!this.book || !this.owner)
        return;
      const coordinates = this.leads(ownerScope(this.owner)) || this.isHostDevice() && this.leads("show");
      if (!coordinates)
        return;
      for (const g of this.book.grants.grants.values()) {
        if (g.msg.issuer !== this.owner || !this.grants.live(g, t, GRANT_MARGIN_MS))
          continue;
        if (t - g.renewedT < GRANT_RENEW_MS)
          continue;
        const to = this.holderDevices(g.msg.holder);
        if (!to.length)
          continue;
        const next = { ...g.msg, renewal: Math.max(g.msg.renewal, this.book.transmittedRenewal.get(g.msg.grant) ?? -1) + 1, issued: g.msg.issued };
        this.trySend(next, to, { cls: "membership" });
      }
    }
    holderDevices(owner) {
      const out = new Set;
      for (const x of this.record?.members ?? [])
        if (x.owner === owner && x.state === "joined")
          out.add(x.member);
      for (const j of this.hostBook()?.joined.values() ?? [])
        if (j.owner === owner && !this.hostBook().left.has(j.member))
          out.add(j.member);
      return [...out];
    }
    sendProjections(t) {
      if (!this.book || !this.owner || !this.leads(ownerScope(this.owner)))
        return;
      const best = new Map;
      for (const g of this.grants.issuedBy(this.owner, t, GRANT_MARGIN_MS)) {
        if (g.msg.parent !== null || g.msg.level === "none" || g.msg.holder === this.owner)
          continue;
        const cur = best.get(g.msg.holder);
        if (!cur || levelRank(g.msg.level) > levelRank(cur.msg.level))
          best.set(g.msg.holder, g);
      }
      const om = this.ownerModels.get(ownerScope(this.owner));
      for (const [holder, g] of best) {
        if (this.hostBook()?.removedOwners.has(holder))
          continue;
        const to = this.holderDevices(holder);
        if (!to.length)
          continue;
        const feeds = [...om?.feeds.values() ?? []];
        const proj = buildProjection({
          session: this.session,
          from: this.owner,
          to: holder,
          grant: g.msg,
          seq: this.projectionSeq + 1,
          now: this.wall(),
          feeds: feeds.map((f) => ({ feed: f.feed, state: f.state, privacy: f.privacy, carrier: f.carrier, status: this.media?.carrierStatus(f.carrier ?? this.id, f.feed) ?? null })),
          handover: this.scope(ownerScope(this.owner)).transferOut ? "pending" : "none"
        });
        const body = JSON.stringify([
          proj.level,
          proj.shares_location,
          proj.location?.mode,
          proj.location?.area,
          proj.feeds.map((f) => [f.feed, f.state, f.picture, f.worst, f.handover?.state, f.status?.[0]?.findings.map((x) => [x.code, x.status, x.severity])])
        ]);
        const due = t - (this.lastProjectionT.get(holder) ?? -Infinity) >= PROJECTION_INTERVAL_MS;
        if (!due && body === this.lastProjectionBody.get(holder))
          continue;
        this.projectionSeq += 1;
        if (this.trySend(proj, to, { cls: "state" })) {
          this.lastProjectionT.set(holder, t);
          this.lastProjectionBody.set(holder, body);
        }
      }
    }
    afterJoin(m, inv) {
      if (!this.book || !this.owner)
        return;
      const t = this.now();
      const existing = [...this.grants.grants.values()].find((g) => g.msg.invite === m.invite && g.msg.holder === m.owner && this.grants.live(g, t));
      const anyLive = this.showGrantFor(m.owner, t);
      if (!existing && !anyLive) {
        const to = [m.member];
        this.grant(m.owner, inv.offers.caps, inv.offers.level, inv.offers.location, to, {
          invite: m.invite,
          ...inv.offers.ingests ? { ingests: inv.offers.ingests } : {},
          ttlMs: 600000
        });
      }
      if (this.leads("show"))
        this.touch("show");
    }
    stillValid(m, recipient) {
      if (!this.powered || this.left)
        return false;
      const hb = this.hostBook();
      const rotating = hb !== null && hb.rotationNeededAbove !== null;
      switch (m.type) {
        case "record":
        case "owner_state": {
          const s = this.scopes.get(m.lease.scope);
          if (!s || s.leads !== m.lease.epoch || s.suspended || s.handedAt !== null)
            return false;
          if (!s.lastSent || s.lastSent.seq !== m.seq)
            return false;
          if (recipient && m.type === "record" && this.isRemovedOrLeft(recipient))
            return false;
          if (recipient && this.isLeftMember(recipient))
            return false;
          if (m.type === "record" && rotating && m.key_gen <= hb.rotationNeededAbove)
            return false;
          return true;
        }
        case "transfer": {
          const s = this.scopes.get(m.scope);
          return !!s && s.leads === m.epoch - 1 && !!s.transferOut && s.transferOut.epoch === m.epoch && !s.transferOut.ready;
        }
        case "ready": {
          const s = this.scopes.get(m.scope);
          return !!s && !!s.transferIn && s.transferIn.epoch === m.epoch && !s.transferIn.handed && s.epoch < m.epoch;
        }
        case "handed": {
          const s = this.scopes.get(m.scope);
          return !!s && s.epoch === m.epoch - 1 && s.handed === m.epoch - 1 && !s.handedTransmitted;
        }
        case "moved": {
          const s = this.scopes.get(m.scope);
          return !!s && s.handedTransmitted;
        }
        case "sealed": {
          const s = this.scopes.get(m.scope);
          if (this.serves.length)
            return true;
          if (rotating && m.key_gen <= hb.rotationNeededAbove)
            return false;
          return !!s && s.leads === m.epoch && !s.suspended && s.handedAt === null && m.key_gen === this.hostKeyGen();
        }
        case "projection": {
          const g = this.grants.get(m.grant);
          return !!g && g.revokedT === null && this.grants.live(g, this.now(), GRANT_MARGIN_MS / 2);
        }
        case "claim": {
          const s = this.scopes.get(m.scope);
          if (this.amended && m.via === "transfer") {
            const p = s?.transferOut;
            return !!s && !!p && s.leads === m.epoch - 1 && !s.handedAt && p.epoch === m.epoch && p.to === m.member && p.ready && !p.witness?.granted;
          }
          return !!s && !!s.claim && s.claim.epoch === m.epoch && s.epoch < m.epoch;
        }
        case "grant": {
          const g = this.grants.get(m.grant);
          if (!g || g.revokedT !== null)
            return false;
          return (this.book?.transmittedRenewal.get(m.grant) ?? -1) < m.renewal || m.renewal === 0;
        }
        default:
          return true;
      }
    }
    onTransmitted(m) {
      if (m.type === "handed") {
        const s = this.scopes.get(m.scope);
        if (s && s.handed === m.epoch - 1)
          s.handedTransmitted = true;
      }
      if (m.type === "grant" && this.book) {
        this.book.transmittedRenewal.set(m.grant, Math.max(m.renewal, this.book.transmittedRenewal.get(m.grant) ?? -1));
      }
    }
  }
  function classOf(m) {
    switch (m.type) {
      case "record":
      case "owner_state":
      case "projection":
        return "state";
      case "invite":
      case "join":
      case "grant":
      case "revoke":
      case "leave":
        return "membership";
      case "claim":
      case "claim_result":
      case "sealed":
        return "witness";
      default:
        return "control";
    }
  }

  // packages/typescript/src/rng.ts
  class SeededRand {
    s;
    constructor(seed) {
      let h = 2654435769;
      const text = String(seed);
      for (let i = 0;i < text.length; i++)
        h = Math.imul(h ^ text.charCodeAt(i), 2246822507) >>> 0;
      const next = () => {
        h = h + 2654435769 >>> 0;
        let z = h;
        z = Math.imul(z ^ z >>> 16, 2246822507) >>> 0;
        z = Math.imul(z ^ z >>> 13, 3266489909) >>> 0;
        return (z ^ z >>> 16) >>> 0;
      };
      this.s = Uint32Array.of(next(), next(), next(), next());
    }
    u32() {
      const s = this.s;
      let s0 = s[0], s1 = s[1], s2 = s[2], s3 = s[3];
      const result = Math.imul(rotl2(Math.imul(s1, 5), 7), 9) >>> 0;
      const t = s1 << 9 >>> 0;
      s2 ^= s0;
      s3 ^= s1;
      s1 ^= s2;
      s0 ^= s3;
      s2 ^= t;
      s3 = rotl2(s3, 11);
      s[0] = s0;
      s[1] = s1;
      s[2] = s2;
      s[3] = s3;
      return result;
    }
    float() {
      return this.u32() / 4294967296;
    }
    bytes(n) {
      const out = new Uint8Array(n);
      for (let i = 0;i < n; i += 4) {
        const x = this.u32();
        for (let j = 0;j < 4 && i + j < n; j++)
          out[i + j] = x >>> 8 * j & 255;
      }
      return out;
    }
    int(lo, hi) {
      return lo + Math.floor(this.float() * (hi - lo + 1));
    }
    pick(items) {
      if (items.length === 0)
        throw new Error("pick from an empty list");
      return items[Math.floor(this.float() * items.length)];
    }
    chance(p) {
      return this.float() < p;
    }
    fork(label) {
      return new SeededRand(`${this.u32()}:${label}`);
    }
  }
  function rotl2(x, k) {
    return (x << k | x >>> 32 - k) >>> 0;
  }

  // packages/chaos/src/net.ts
  var NEVER_DUPLICATE = new Set(["handed", "claim_result", "transfer", "invite", "join", "grant", "revoke", "leave", "moved"]);
  var QUANTUM_MS = 50;

  class VirtualNetwork {
    nodes = new Map;
    links = new Map;
    queue = [];
    seq = 0;
    stats = { sent: 0, delivered: 0, dropped: 0, cut: 0, stale: 0, duplicated: 0, deadRecipient: 0 };
    onDeliver;
    onPeerViolation;
    defaults = { up: true, drop: 0, minDelay: 20, maxDelay: 120, dup: 0 };
    defaultsFor;
    baseline(from, to) {
      return { ...this.defaults, ...this.defaultsFor?.(from, to) ?? {} };
    }
    rand;
    mode;
    now;
    setNow;
    constructor(rand, mode, now, setNow) {
      this.rand = rand;
      this.mode = mode;
      this.now = now;
      this.setNow = setNow;
    }
    attach(m) {
      this.nodes.set(m.id, m);
      m.transport = this;
    }
    link(from, to) {
      const k = `${from}>${to}`;
      let l = this.links.get(k);
      if (!l) {
        l = this.baseline(from, to);
        this.links.set(k, l);
      }
      return l;
    }
    setLink(from, to, patch) {
      if (!this.nodes.has(from) || !this.nodes.has(to))
        throw new Error(`no such link ${from} -> ${to}`);
      Object.assign(this.link(from, to), patch);
    }
    cut(a, b, up = false) {
      this.setLink(a, b, { up });
      this.setLink(b, a, { up });
    }
    partition(groups) {
      const groupOf = new Map;
      groups.forEach((g, i) => g.forEach((m) => groupOf.set(m, i)));
      for (const a of groupOf.keys())
        for (const b of groupOf.keys())
          if (a !== b)
            this.setLink(a, b, { up: groupOf.get(a) === groupOf.get(b) });
    }
    healAll() {
      for (const [k, l] of this.links) {
        const [from, to] = k.split(">");
        Object.assign(l, this.baseline(from, to));
      }
    }
    pending() {
      return this.queue.length;
    }
    nextAt() {
      return this.queue.length ? this.queue[0].at : null;
    }
    delayFor(l) {
      const d = l.minDelay + this.rand.float() * (l.maxDelay - l.minDelay);
      return Math.max(QUANTUM_MS, Math.ceil(d / QUANTUM_MS) * QUANTUM_MS);
    }
    enqueue(f) {
      let i = this.queue.length;
      while (i > 0 && (this.queue[i - 1].at > f.at || this.queue[i - 1].at === f.at && this.queue[i - 1].seq > f.seq))
        i--;
      this.queue.splice(i, 0, f);
    }
    send(from, msg, to, meta) {
      const t = this.now();
      this.stats.sent += to.length;
      const cls = meta.cls ?? classOf(msg);
      if (cls === "membership") {
        const live = to.filter((r) => this.nodes.get(r)?.powered);
        this.emit({ t, from: from.id, to: [...to], msg });
        for (const r of live)
          this.handOver(from.id, r, msg, meta);
        return;
      }
      if (this.mode === "linearizable" && (msg.type === "record" || msg.type === "owner_state")) {
        this.emit({ t, from: from.id, to: [], msg });
      }
      for (const r of to) {
        if (r === from.id) {
          this.enqueue({ at: t, seq: this.seq++, from: from.id, to: r, msg, meta, copy: 0 });
          continue;
        }
        const l = this.link(from.id, r);
        if (msg.type === "claim") {
          if (!l.up || !this.link(r, from.id).up) {
            this.stats.cut++;
            continue;
          }
        } else if (!l.up) {
          this.stats.cut++;
          continue;
        }
        if (msg.type === "claim_result") {
          this.enqueue({ at: t, seq: this.seq++, from: from.id, to: r, msg, meta, copy: 0 });
          continue;
        }
        if (l.drop > 0 && this.rand.chance(l.drop)) {
          this.stats.dropped++;
          continue;
        }
        this.enqueue({ at: t + this.delayFor(l), seq: this.seq++, from: from.id, to: r, msg, meta, copy: 0 });
        if (l.dup > 0 && !NEVER_DUPLICATE.has(msg.type) && this.rand.chance(l.dup)) {
          this.stats.duplicated++;
          this.enqueue({ at: t + this.delayFor(l) + QUANTUM_MS, seq: this.seq++, from: from.id, to: r, msg, meta, copy: 1 });
        }
      }
    }
    deliverUntil(until) {
      while (this.queue.length && this.queue[0].at <= until) {
        const f = this.queue.shift();
        if (f.at > this.now())
          this.setNow(f.at);
        this.deliverOne(f);
      }
    }
    deliverOne(f) {
      const sender = this.nodes.get(f.from);
      const recipient = this.nodes.get(f.to);
      if (!sender || !recipient)
        return;
      if (!recipient.powered) {
        this.stats.deadRecipient++;
        return;
      }
      if (this.mode === "linearizable") {
        if (f.msg.type !== "claim_result" && (!sender.powered || !sender.stillValid(f.msg, f.to))) {
          this.stats.stale++;
          return;
        }
      }
      this.emit({ t: this.now(), from: f.from, to: [f.to], msg: f.msg });
      sender.onTransmitted(f.msg);
      this.handOver(f.from, f.to, f.msg, f.meta);
    }
    emit(e) {
      this.stats.delivered += e.to.length;
      this.onDeliver?.(e);
    }
    handOver(from, to, msg, meta) {
      const recipient = this.nodes.get(to);
      const peer = recipient.deliver(from, msg, meta.proof !== undefined ? { proof: meta.proof } : undefined);
      if (peer)
        this.onPeerViolation?.(from, to, msg, peer);
    }
  }

  // packages/chaos/src/world.ts
  var OWNERS = [
    { alias: "kim", role: "host", label: "Kim" },
    { alias: "ari", role: "co_streamer", label: "Ari" },
    { alias: "gus", role: "guest", label: "Gus" },
    { alias: "mo", role: "helper", label: "Mo" }
  ];
  var DEVICES = [
    { alias: "pc", owner: "kim", kind: "pc", caps: ["show.view", "show.hide", "show.mix"], label: "PC (OBS)" },
    { alias: "phone", owner: "kim", kind: "phone", caps: ["show.view", "show.hide", "show.mix"], label: "Phone" },
    { alias: "box", owner: "kim", kind: "box", caps: ["show.view", "show.hide", "show.mix"], label: "Backpack box" },
    { alias: "companion", owner: "kim", kind: "companion", caps: ["show.view", "show.hide"], label: "Companion" },
    { alias: "ari_phone", owner: "ari", kind: "phone", label: "Ari's phone" },
    { alias: "ari_box", owner: "ari", kind: "box", label: "Ari's box" },
    { alias: "gus_phone", owner: "gus", kind: "phone", label: "Guest phone" },
    { alias: "mo_pc", owner: "mo", kind: "pc", label: "Moderator" },
    { alias: "relay", owner: null, kind: "server", label: "Coordination server" }
  ];
  var BASE_TIME = Date.UTC(2026, 11, 5, 20, 0, 0);
  var TICK_MS = 100;

  class World {
    opts;
    rand;
    t = 0;
    session;
    net;
    ownerId = new Map;
    ownerAlias = new Map;
    books = new Map;
    members = new Map;
    alias = new Map;
    specs = new Map;
    feeds = new Map;
    feedOwner = new Map;
    uplink = new Map;
    steps = [];
    failures = [];
    secrets = { installIds: new Set, wifiNames: new Set, places: new Set, coords: new Set, tokens: new Set };
    inForce = new Set;
    holders = new Map;
    holderClaims = new Map;
    peerViolations = [];
    log = [];
    taps = [];
    lookup = "";
    record = true;
    lastTick = 0;
    sessionKey0;
    joinedAliases = new Set;
    grantsByHolder = new Map;
    pendingInvites = new Map;
    constructor(o) {
      this.opts = {
        seed: o.seed,
        mode: o.mode ?? "linearizable",
        witness: o.witness ?? false,
        autoFailover: (o.autoFailover ?? false) && (o.witness ?? false),
        coStreamer: o.coStreamer ?? true,
        guest: o.guest ?? true,
        moderator: o.moderator ?? true,
        validForMs: o.validForMs ?? 15000,
        lockDelayMs: o.lockDelayMs ?? 1e4
      };
      this.rand = new SeededRand(`world:${o.seed}`);
      const ids = this.rand.fork("ids");
      this.session = newSessionId(ids);
      this.net = new VirtualNetwork(this.rand.fork("net"), this.opts.mode, () => this.t, (t) => {
        this.t = t;
      });
      this.net.onDeliver = (e) => this.onDelivered(e.t, e.from, e.to, e.msg);
      this.net.onPeerViolation = (from, to, msg, rule) => this.fail("peer", `${this.alias.get(to)} says ${this.alias.get(from)}'s ${msg.type} broke: ${rule}`);
      for (const o of OWNERS) {
        const id = newShortId(ids);
        this.ownerId.set(o.alias, id);
        this.ownerAlias.set(id, o.alias);
        this.books.set(o.alias, new OwnerBook(id, o.label));
      }
      this.sessionKey0 = newKey(ids);
      this.lookup = lookupFor(this.sessionKey0);
      const kim = this.books.get("kim");
      kim.sessionKeys.set(0, this.sessionKey0);
      kim.autoFailover = this.opts.autoFailover;
      kim.scopeSecrets.set("show", newKey(ids));
      kim.scopeSecrets.set(ownerScope(kim.owner), newKey(ids));
      const ari = this.books.get("ari");
      ari.scopeSecrets.set(ownerScope(ari.owner), newKey(ids));
      for (const f of ["kim_cam", "ari_cam"]) {
        const id = newShortId(ids);
        this.feeds.set(f, id);
        this.feedOwner.set(id, f.split("_")[0]);
      }
      kim.feeds.set(this.feeds.get("kim_cam"), { feed: this.feeds.get("kim_cam"), owner: kim.owner, ingest: "kim-main", label: "Kim cam" });
      kim.feeds.set(this.feeds.get("ari_cam"), { feed: this.feeds.get("ari_cam"), owner: ari.owner, ingest: "kim-guest-1" });
      ari.feeds.set(this.feeds.get("ari_cam"), { feed: this.feeds.get("ari_cam"), owner: ari.owner });
      const server = DEVICES.find((d) => d.kind === "server");
      for (const d of DEVICES) {
        if (d.kind === "server" && !this.opts.witness)
          continue;
        if (d.owner === "ari" && !this.opts.coStreamer)
          continue;
        if (d.owner === "gus" && !this.opts.guest)
          continue;
        if (d.owner === "mo" && !this.opts.moderator)
          continue;
        const id = newShortId(ids);
        const owner = d.owner ? this.ownerId.get(d.owner) : null;
        const book = d.owner ? this.books.get(d.owner) : null;
        const install = `inst-${d.alias}-${newShortId(ids).slice(0, 8)}`;
        this.secrets.installIds.add(install);
        this.secrets.wifiNames.add(`WLAN-${d.alias}-home`);
        if (book)
          book.addDevice({ member: id, kind: d.kind, source: install, ...d.caps ? { caps: d.caps } : {}, label: d.label });
        const m = new Member({
          session: this.session,
          member: id,
          owner,
          kind: d.kind,
          host: this.ownerId.get("kim"),
          book,
          label: d.label,
          clock: { now: () => this.t, wall: () => new Date(BASE_TIME + this.t).toISOString() },
          rand: this.rand.fork(`member:${d.alias}`),
          media: this,
          validForMs: this.opts.validForMs,
          lockDelayMs: this.opts.lockDelayMs,
          ...d.kind === "server" ? { serves: ["witness", "relay"] } : {},
          ...this.opts.witness ? { witness: { server: "", lookup: this.lookup } } : {}
        });
        this.members.set(d.alias, m);
        this.alias.set(id, d.alias);
        this.specs.set(d.alias, d);
        this.uplink.set(d.alias, true);
        this.net.attach(m);
        m.onKeyRotated = (gen, key) => this.handOutKey(gen, key);
      }
      if (this.opts.witness) {
        const srv = this.members.get(server.alias);
        for (const m of this.members.values())
          if (m.witness)
            m.witness.server = srv.id;
        for (const b of this.books.values()) {
          for (const [scope, secret] of b.scopeSecrets) {
            srv.witnessCore.register(this.lookup, scope, { claimKey: claimKey(secret, scope), validForMs: this.opts.validForMs, lockDelayMs: this.opts.lockDelayMs });
          }
        }
      }
      for (const d of DEVICES)
        if (d.owner === "kim")
          this.joinedAliases.add(d.alias);
      this.secrets.places.add("Leipzig Südvorstadt");
      this.secrets.coords.add("51.3201");
      this.secrets.coords.add("12.3788");
    }
    m(alias) {
      const x = this.members.get(alias);
      if (!x)
        throw new Error(`no member ${alias}`);
      return x;
    }
    has(alias) {
      return this.members.has(alias);
    }
    aliases(owner) {
      return [...this.members.keys()].filter((a) => owner === undefined || this.specs.get(a).owner === owner);
    }
    id(alias) {
      return this.m(alias).id;
    }
    owner(alias) {
      return this.ownerId.get(alias);
    }
    fail(rule, detail) {
      this.failures.push({ t: this.t, rule, detail });
    }
    note(text) {
      this.log.push(`${(this.t / 1000).toFixed(1)}s ${text}`);
    }
    carrierOf(ownerAlias) {
      for (const a of this.aliases(ownerAlias)) {
        const m = this.m(a);
        if (m.powered && m.leads(ownerScope(this.owner(ownerAlias))))
          return a;
      }
      return null;
    }
    ingest() {
      const out = [];
      for (const [fa, fid] of this.feeds) {
        const oa = this.feedOwner.get(fid);
        if (!this.aliases(oa).length)
          continue;
        const c = this.carrierOf(oa);
        const up = c !== null && this.m(c).powered && this.uplink.get(c) === true;
        out.push({ feed: fid, owner: this.owner(oa), carrier: c ? this.id(c) : null, arriving: up ? "up" : "down", ingest: fa === "kim_cam" ? "kim-main" : "kim-guest-1" });
      }
      return out;
    }
    readyToCarry(member) {
      const a = this.alias.get(member);
      return this.m(a).powered && this.uplink.get(a) === true;
    }
    carrierStatus(member, feed) {
      const a = this.alias.get(member);
      if (!a)
        return null;
      const spec = this.specs.get(a);
      const m = this.m(a);
      const book = this.books.get(spec.owner);
      const up = m.powered && this.uplink.get(a) === true;
      const wall = new Date(BASE_TIME + this.t).toISOString();
      return {
        state: up ? "up" : "down",
        picture: "camera",
        installId: book.devices.get(member).source,
        boot: "b00t" + a.length,
        statusSeq: Math.floor(this.t / 1000),
        kind: spec.kind,
        generated: wall,
        live: { state: "live" },
        findings: [{
          code: "link.idle_connected",
          subject: { kind: "link", id: "wwan1", label: `WLAN-${a}-home` },
          status: "active",
          severity: up ? "info" : "warning",
          confidence: "measured",
          since: wall,
          still_live: true,
          evidence: [{ key: "link.tx_rate", value: 640, unit: "bit/s", window_ms: 20000 }]
        }],
        checked: [{ subject: { kind: "link", id: "wlan0", label: `WLAN-${a}-home` }, state: "ok", as_of: wall }],
        ingest: feed === this.feeds.get("kim_cam") ? "kim-main" : "kim-guest-1",
        media: { codec: "hevc", width: 1920, height: 1080, fps: 30, bitrate_bps: 6000000 },
        expectedGapMs: 800,
        location: { area: "Leipzig Südvorstadt", lat: 51.3201, lon: 12.3788, accuracy_m: 25, as_of: wall }
      };
    }
    handOutKey(gen, key) {
      const kim = this.books.get("kim");
      for (const [alias, b] of this.books) {
        if (alias === "kim")
          continue;
        if (kim.removedOwners.has(b.owner))
          continue;
        const stillIn = this.aliases(alias).some((a) => this.joinedAliases.has(a) && !kim.left.has(this.id(a)));
        if (stillIn)
          b.sessionKeys.set(gen, key);
      }
    }
    onDelivered(t, from, to, msg) {
      if (this.record) {
        this.steps.push({ t, from: this.alias.get(from), to: to.map((x) => this.alias.get(x)), msg: structuredClone(msg) });
      }
      if (msg.type === "record" || msg.type === "owner_state") {
        const key = `${msg.lease.scope}|${msg.lease.epoch}`;
        let h = this.holders.get(key);
        if (!h)
          this.holders.set(key, h = new Set);
        h.add(msg.lease.holder);
        let c = this.holderClaims.get(key);
        if (!c)
          this.holderClaims.set(key, c = new Set);
        c.add(msg.lease.claimed);
        if (h.size > 1 && !(c.size === 1 && c.has("manual"))) {
          this.fail("two-holders", `${key} held by ${[...h].map((x) => this.alias.get(x)).join(", ")} (${[...c].join("/")})`);
        }
      }
      this.checkLeaks(from, to, msg);
    }
    checkLeaks(from, to, msg) {
      const fromOwner = this.specs.get(this.alias.get(from)).owner;
      const text = JSON.stringify(msg);
      if (text.includes("sst0_"))
        this.fail("leak", `${msg.type} carries an invite token`);
      for (const r of to) {
        const ra = this.alias.get(r);
        const rOwner = this.specs.get(ra).owner;
        if (rOwner === fromOwner)
          continue;
        for (const s of this.secrets.installIds)
          if (text.includes(s))
            this.fail("leak", `${msg.type} to ${ra} carries an install id`);
        for (const s of this.secrets.wifiNames)
          if (text.includes(s))
            this.fail("leak", `${msg.type} to ${ra} carries a network name`);
        if (msg.type !== "projection") {
          for (const s of [...this.secrets.places, ...this.secrets.coords])
            if (text.includes(s))
              this.fail("leak", `${msg.type} to ${ra} carries location`);
          continue;
        }
        this.checkProjection(msg, ra);
      }
    }
    checkProjection(p, ra) {
      const issuerAlias = this.ownerAlias.get(p.from);
      const holderAlias = this.ownerAlias.get(p.to);
      if (this.specs.get(ra).owner !== holderAlias)
        this.fail("leak", `projection for ${holderAlias} delivered to ${ra}`);
      const g = this.books.get(issuerAlias).grants.get(p.grant);
      if (!g) {
        this.fail("leak", `projection under a grant its issuer doesn't know`);
        return;
      }
      if (levelRank(p.level) > levelRank(g.msg.level))
        this.fail("leak", `projection to ${ra} above its grant's level`);
      if (locationRank(p.shares_location) > locationRank(g.msg.location))
        this.fail("leak", `projection to ${ra} shares more location than granted`);
      const bad = forbiddenPaths(p);
      if (bad.length)
        this.fail("leak", `projection to ${ra} at ${p.level} carries ${bad.join(", ")}`);
      const text = JSON.stringify(p);
      if (p.shares_location !== "live") {
        for (const c of this.secrets.coords)
          if (text.includes(c))
            this.fail("leak", `projection to ${ra} carries coordinates`);
      }
      if (p.shares_location === "off") {
        for (const c of this.secrets.places)
          if (text.includes(c))
            this.fail("leak", `projection to ${ra} carries a place`);
      }
    }
    run(ms) {
      const until = this.t + ms;
      while (this.t < until) {
        const next = Math.min(until, this.lastTick + TICK_MS);
        this.net.deliverUntil(next);
        this.t = next;
        if (next >= this.lastTick + TICK_MS) {
          this.lastTick = next;
          for (const m of this.members.values())
            if (m.powered)
              m.tick();
          this.net.deliverUntil(this.t);
          this.checkLeaders();
        }
      }
    }
    checkLeaders() {
      const byKey = new Map;
      for (const [a, m] of this.members) {
        if (!m.powered)
          continue;
        for (const [scope, s] of m.scopes) {
          if (!m.leads(scope) || s.leads === null)
            continue;
          const k = `${scope}|${s.leads}`;
          const l = byKey.get(k) ?? [];
          l.push(a);
          byKey.set(k, l);
        }
      }
      for (const [k, l] of byKey) {
        if (l.length < 2)
          continue;
        const manual = l.every((a) => this.m(a).scopes.get(k.split("|")[0]).claimed === "manual");
        if (!manual)
          this.fail("two-coordinators", `${k} coordinated by ${l.join(" and ")}`);
      }
    }
    maxEpoch(scope) {
      let e = 0;
      for (const m of this.members.values())
        e = Math.max(e, m.scopes.get(scope)?.epoch ?? 0);
      return e;
    }
    leaderOf(scope) {
      const e = this.maxEpoch(scope);
      for (const [a, m] of this.members)
        if (m.powered && m.leads(scope) && m.scopes.get(scope).leads === e)
          return a;
      return null;
    }
    transferInProgress(scope) {
      for (const m of this.members.values()) {
        const s = m.scopes.get(scope);
        if (s && (s.transferOut && !s.transferOut.handedSent || s.transferIn && !s.transferIn.handed))
          return true;
      }
      return false;
    }
    hostScopes() {
      return ["show", ownerScope(this.owner("kim"))];
    }
    start(at = "pc") {
      const m = this.m(at);
      for (const s of this.hostScopes())
        m.start(s);
      if (this.has("ari_phone"))
        this.m("ari_phone").start(ownerScope(this.owner("ari")));
      this.net.deliverUntil(this.t);
    }
    move(target) {
      let moved = false;
      for (const scope of this.hostScopes()) {
        const from = this.leaderOf(scope);
        if (!from || from === target || this.transferInProgress(scope))
          continue;
        try {
          this.m(from).moveTo(scope, this.id(target));
          moved = true;
        } catch {}
      }
      if (moved)
        this.note(`move to ${target}`);
      this.net.deliverUntil(this.t);
      return moved;
    }
    moveOwner(ownerAlias, target) {
      const scope = ownerScope(this.owner(ownerAlias));
      const from = this.leaderOf(scope);
      if (!from || from === target || this.transferInProgress(scope))
        return false;
      try {
        this.m(from).moveTo(scope, this.id(target));
      } catch {
        return false;
      }
      this.net.deliverUntil(this.t);
      return true;
    }
    tap(alias, scopes) {
      const m = this.m(alias);
      let any = false;
      for (const scope of scopes ?? (this.specs.get(alias).owner === "kim" ? this.hostScopes() : [ownerScope(m.owner)])) {
        if (!m.takeoverOffer(scope))
          continue;
        this.taps.push({ alias, scope, t: this.t });
        if (this.record)
          this.steps.push({ t: this.t, at: alias, tap: "take_over", scope });
        m.tap(scope);
        any = true;
      }
      if (any)
        this.note(`tap on ${alias}`);
      this.net.deliverUntil(this.t);
      return any;
    }
    hide(by, action, feedAlias) {
      const m = this.m(by);
      const feed = feedAlias ? this.feeds.get(feedAlias) : undefined;
      if (!m.mayOrder(action, feed ?? null, "show"))
        return;
      m.order(action, feed);
      this.inForce.add(hideKey(action === "brb_on" ? "brb" : "off_air", feed ?? null));
      this.note(`${by} ${action}${feedAlias ? " " + feedAlias : ""}`);
      this.net.deliverUntil(this.t);
    }
    showMore(action, feedAlias) {
      const leader = this.leaderOf("show");
      if (!leader)
        return false;
      const m = this.m(leader);
      const before = m.applied.length;
      const feed = feedAlias ? this.feeds.get(feedAlias) : undefined;
      m.order(action, feed);
      this.net.deliverUntil(this.t);
      const done = m.applied.length > before && m.applied[m.applied.length - 1].action === action;
      if (done) {
        this.inForce.delete(hideKey(action === "brb_off" ? "brb" : "off_air", feed ?? null));
        this.note(`${leader} ${action}${feedAlias ? " " + feedAlias : ""}`);
      }
      return done;
    }
    privacy(by, on) {
      const feed = this.feeds.get("ari_cam");
      const m = this.m(by);
      m.order(on ? "privacy_on" : "privacy_off", feed, { scope: ownerScope(this.owner("ari")) });
      this.net.deliverUntil(this.t);
    }
    partition(groups) {
      this.net.partition(groups.map((g) => g.map((a) => this.id(a))));
      this.note(`partition ${groups.map((g) => g.join(",")).join(" | ")}`);
    }
    powerOff(alias) {
      this.m(alias).powerOff();
      this.note(`power pulled on ${alias}`);
    }
    powerOn(alias) {
      const m = this.m(alias);
      if (m.powered)
        return;
      m.wake();
      this.note(`${alias} back on`);
      this.net.deliverUntil(this.t);
    }
    hostIssuer() {
      const l = this.leaderOf("show");
      return l ? this.m(l) : null;
    }
    invite(ownerAlias, role, offers) {
      const link = this.createInvite(ownerAlias, role, offers);
      return link !== null && this.scanInvite(ownerAlias, link);
    }
    createInvite(ownerAlias, role, offers) {
      const issuer = this.hostIssuer();
      if (!issuer)
        return null;
      const { link, token } = issuer.invite(role, offers, { uses: this.aliases(ownerAlias).length, ttlMs: 300000 });
      this.secrets.tokens.add(token);
      this.pendingInvites.set(link, { issuer: issuer.id, role });
      this.net.deliverUntil(this.t);
      return link;
    }
    scanInvite(ownerAlias, link) {
      const pending = this.pendingInvites.get(link);
      if (!pending)
        return false;
      const issuer = this.m(this.alias.get(pending.issuer));
      const parsed = parseInviteLink(link);
      const inv = issuer.inviteLinks.get(parsed.invite)?.invite;
      if (!inv)
        return false;
      let any = false;
      for (const a of this.aliases(ownerAlias)) {
        const m = this.m(a);
        if (!m.powered || this.joinedAliases.has(a))
          continue;
        m.join(inv, parsed.token, [issuer.id], this.specs.get(a).label);
        this.joinedAliases.add(a);
        any = true;
        this.net.deliverUntil(this.t);
      }
      if (!any)
        return false;
      const kim = this.books.get("kim");
      for (const g of kim.grants.grants.values())
        if (g.msg.invite === inv.invite)
          this.grantsByHolder.set(ownerAlias, g.msg.grant);
      const b = this.books.get(ownerAlias);
      for (const [gen, key] of kim.sessionKeys)
        b.sessionKeys.set(gen, key);
      this.note(`${ownerAlias} joined as ${pending.role}`);
      return true;
    }
    consent(ownerAlias, caps, level, location) {
      const scope = ownerScope(this.owner(ownerAlias));
      const issuerAlias = this.leaderOf(scope) ?? this.aliases(ownerAlias).find((a) => this.m(a).powered);
      if (!issuerAlias)
        return false;
      const issuer = this.m(issuerAlias);
      const to = this.aliases("kim").filter((a) => this.m(a).powered).map((a) => this.id(a));
      issuer.grant(this.owner("kim"), caps, level, location, to);
      this.net.deliverUntil(this.t);
      return true;
    }
    remove(ownerAlias) {
      const issuer = this.hostIssuer();
      const g = this.grantsByHolder.get(ownerAlias);
      if (!issuer || !g)
        return false;
      const to = [...this.members.values()].filter((m) => m.powered && m.id !== issuer.id && m.kind !== "server").map((m) => m.id);
      issuer.revoke(g, to, "removed");
      this.net.deliverUntil(this.t);
      this.note(`${ownerAlias} removed`);
      return true;
    }
    leave(alias) {
      const m = this.m(alias);
      if (!m.powered || m.left)
        return false;
      const to = [...this.members.values()].filter((x) => x.powered && x.id !== m.id && x.kind !== "server" && !x.left).map((x) => x.id);
      m.leave(to);
      this.net.deliverUntil(this.t);
      this.note(`${alias} left`);
      return true;
    }
    checkSettled() {
      for (const scope of this.hostScopes()) {
        const leader = this.leaderOf(scope);
        if (!leader) {
          this.fail("settle", `no coordinator for ${scope} after healing`);
          continue;
        }
        const lm = this.m(leader);
        const e = lm.scopes.get(scope).leads;
        for (const [a, m] of this.members) {
          if (!m.powered || m.left || m.kind === "server" || !this.joinedAliases.has(a))
            continue;
          if (scope !== "show" && this.specs.get(a).owner !== "kim")
            continue;
          if (this.removedAlias(a))
            continue;
          const v = m.view(scope);
          if (v.epoch !== e || v.holder !== lm.id)
            this.fail("settle", `${a} sees ${scope} at ${v.epoch}/${this.alias.get(v.holder ?? "") ?? v.holder}, coordinator is ${leader} at ${e}`);
          if (v.conflict)
            this.fail("settle", `${a} still flags a conflict on ${scope}`);
        }
      }
      const leader = this.leaderOf("show");
      if (leader) {
        const rec = this.m(leader).record;
        const hides = new Set((rec.hides ?? []).filter((h) => h.kind !== "privacy").map((h) => hideKey(h.kind, h.feed)));
        for (const h of this.inForce) {
          const { kind, feed } = parseHideKey(h);
          if (kind === "off_air" && feed && !rec.feeds.some((f) => f.feed === feed))
            continue;
          if (!hides.has(h))
            this.fail("hide-lost", `${h} is in force but the coordinator's record dropped it`);
          for (const [a, m] of this.members) {
            if (!m.powered || m.left || m.kind === "server" || !this.joinedAliases.has(a) || this.removedAlias(a))
              continue;
            if (!m.hides.has(h))
              this.fail("hide-lost", `${a} lost ${h}`);
          }
        }
        if (hides.has(hideKey("brb")) && rec.output.showing === "program")
          this.fail("hide-lost", "BRB on but the output shows the program");
      }
    }
    removedAlias(a) {
      const o = this.specs.get(a).owner;
      return o !== null && this.books.get("kim").removedOwners.has(this.owner(o));
    }
    addExpectations() {
      if (!this.record)
        return;
      for (const [a, m] of this.members) {
        if (!m.powered || m.left || m.kind === "server" || !this.joinedAliases.has(a) || this.removedAlias(a))
          continue;
        const scopes = ["show"];
        const o = this.specs.get(a).owner;
        if (o === "kim" || o === "ari")
          scopes.push(ownerScope(this.owner(o)));
        for (const scope of scopes) {
          const v = m.view(scope);
          if (v.epoch === null)
            continue;
          const expect = {
            epoch: v.epoch,
            holder: this.alias.get(v.holder) ?? null,
            leads: v.leads,
            standby: v.standby,
            conflict: v.conflict,
            coordinator_unknown: v.coordinator_unknown
          };
          if (scope !== "show")
            expect.scope = scope;
          else if (!m.sticky.size) {
            expect.hides = [...m.hides].map((k) => {
              const { kind, feed } = parseHideKey(k);
              return feed ? `${kind}:${[...this.feeds].find(([, id]) => id === feed)?.[0] ?? feed}` : kind;
            }).sort();
          }
          this.steps.push({ t: this.t, at: a, expect });
        }
      }
    }
    fixture(description) {
      const owners = {};
      for (const o of OWNERS) {
        if (!this.aliases(o.alias).length)
          continue;
        owners[o.alias] = { id: this.owner(o.alias), role: o.role, label: o.label };
      }
      const members = {};
      for (const [a, m] of this.members) {
        const spec = this.specs.get(a);
        members[a] = { id: m.id, ...spec.owner ? { owner: spec.owner } : {}, kind: spec.kind, ...m.serves.length ? { serves: [...m.serves] } : {} };
      }
      return {
        description,
        session: this.session,
        ...this.opts.witness ? { lookup: this.lookup, witness: { valid_for_ms: this.opts.validForMs, lock_delay_ms: this.opts.lockDelayMs } } : {},
        owners,
        members,
        feeds: Object.fromEntries(this.feeds),
        steps: this.steps,
        expect: "ok"
      };
    }
  }

  // packages/typescript/src/replay.ts
  class HolderLedger {
    holders = new Map;
    started = new Set;
    clashes = [];
    check(scope, epoch, member, claimed) {
      if (claimed === "start" && epoch === 0)
        return this.started.has(scope) ? "start claimed for a scope that already started" : null;
      const existing = this.holders.get(`${scope}|${epoch}`);
      if (existing && existing.member !== member && !(existing.claimed === "manual" && claimed === "manual")) {
        return `two holders for ${scope} epoch ${epoch}`;
      }
      return null;
    }
    hold(scope, epoch, member, claimed) {
      this.started.add(scope);
      const key = `${scope}|${epoch}`;
      const existing = this.holders.get(key);
      if (!existing)
        this.holders.set(key, { member, claimed });
      else if (existing.member !== member)
        this.clashes.push({ scope, epoch, members: [existing.member, member], claimed: [existing.claimed, claimed] });
    }
  }
  function pyRepr(v) {
    if (v === null || v === undefined)
      return "None";
    if (v === true)
      return "True";
    if (v === false)
      return "False";
    if (typeof v === "number")
      return String(v);
    if (typeof v === "string")
      return v.includes("'") && !v.includes('"') ? `"${v}"` : `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
    if (Array.isArray(v))
      return `[${v.map(pyRepr).join(", ")}]`;
    return JSON.stringify(v);
  }
  function pyEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  function replayFixture(fx, opts = {}) {
    const ownerAlias = new Map(Object.entries(fx.owners).map(([a, o]) => [a, o.id]));
    const hostEntry = Object.values(fx.owners).find((o) => o.role === "host");
    if (!hostEntry)
      throw new Error("fixture has no host owner");
    const host = hostEntry.id;
    const memberAlias = new Map(Object.entries(fx.members).map(([a, m]) => [m.id, a]));
    const feedAlias = new Map(Object.entries(fx.feeds ?? {}).map(([a, id]) => [id, a]));
    const witnessCfg = fx.witness ?? { valid_for_ms: 15000, lock_delay_ms: 1e4 };
    const server = Object.values(fx.members).find((m) => m.serves?.includes("witness"));
    const books = new Map;
    for (const o of Object.values(fx.owners))
      books.set(o.id, new OwnerBook(o.id, o.label));
    const directory = new Map;
    for (const m of Object.values(fx.members))
      directory.set(m.id, m.owner ? ownerAlias.get(m.owner) : null);
    let now = 0;
    const clock = { now: () => now, wall: () => new Date(Date.UTC(2026, 10, 15, 14, 0, 0) + now).toISOString() };
    const ledger = new HolderLedger;
    const members = new Map;
    for (const [alias, m] of Object.entries(fx.members)) {
      const owner = m.owner ? ownerAlias.get(m.owner) : null;
      const book = owner ? books.get(owner) : null;
      book?.addDevice({ member: m.id, kind: m.kind, source: "" });
      members.set(alias, new Member({
        session: fx.session,
        member: m.id,
        owner,
        kind: m.kind,
        host,
        book,
        clock,
        rand: new SeededRand(`replay:${alias}`),
        replay: true,
        serves: m.serves ?? [],
        validForMs: witnessCfg.valid_for_ms,
        lockDelayMs: witnessCfg.lock_delay_ms,
        ...fx.lookup && server ? { witness: { server: server.id, lookup: fx.lookup } } : {},
        observer: ledger,
        directory: new Map(directory)
      }));
    }
    for (const b of books.values())
      for (const d of b.devices.values())
        d.source = "";
    const label = (kind, feed) => feed === null ? kind : `${kind}:${feedAlias.get(feed) ?? feed}`;
    const aliasOf = (id) => id === null ? null : memberAlias.get(id) ?? id;
    const pictureOf = (member, scope, t) => {
      const v = member.view(scope, t);
      return {
        epoch: v.epoch,
        holder: aliasOf(v.holder),
        leads: v.leads,
        standby: v.standby,
        conflict: v.conflict,
        hides: [...member.hides].map((k) => {
          const { kind, feed } = parseHideKey(k);
          return label(kind, feed);
        }).sort(),
        applied: member.applied.map((a) => label(a.action, a.feed)),
        refused: member.refused.map((r) => r.split(":").map((p) => feedAlias.get(p) ?? p).join(":")),
        moved_to: aliasOf(v.moved_to),
        told_unknown: v.told_unknown,
        coordinator_unknown: v.coordinator_unknown
      };
    };
    const views = [];
    const scopes = ["show", ...Object.values(fx.owners).map((o) => `owner:${o.id}`)];
    let lastT = -1;
    let verdict = null;
    for (const [index, step] of fx.steps.entries()) {
      try {
        if (step.t < lastT)
          throw new RuleViolation("time goes backwards");
        lastT = step.t;
        now = step.t;
        if ("tap" in step) {
          const m = members.get(step.at);
          m.taps.push({ scope: step.scope ?? "show", t: step.t });
        } else if ("expect" in step) {
          const m = members.get(step.at);
          const scope = step.expect.scope ?? "show";
          const got = pictureOf(m, scope, step.t);
          for (const [key, want] of Object.entries(step.expect)) {
            if (key === "scope")
              continue;
            if (!(key in got))
              throw new RuleViolation(`unknown expectation '${key}'`);
            const value = key === "hides" ? [...want].sort() : want;
            if (!pyEqual(got[key], value))
              throw new RuleViolation(`expected ${step.at}.${key} = ${pyRepr(value)}, got ${pyRepr(got[key])}`);
          }
        } else {
          const sender = members.get(step.from);
          const to = step.to ?? "all";
          const recipients = to === "all" ? [...members.keys()].filter((a) => a !== step.from && !members.get(a).left) : [...to];
          const ids = recipients.map((a) => members.get(a).id);
          const broken = sender.guardSend(step.msg, ids);
          if (broken)
            throw new RuleViolation(broken);
          sender.commitSend(step.msg, ids);
          for (const r of recipients) {
            const peer = members.get(r).deliver(sender.id, step.msg);
            if (peer)
              throw new RuleViolation(peer);
          }
        }
        if (opts.recordViews) {
          const snap = {};
          for (const [alias, m] of members) {
            snap[alias] = {};
            for (const scope of scopes)
              snap[alias][scope] = pictureOf(m, scope, step.t);
          }
          views.push(snap);
        }
      } catch (e) {
        if (!(e instanceof RuleViolation))
          throw e;
        verdict = `step ${index}: ${e.rule}`;
        break;
      }
    }
    return { verdict, members, ledger, views };
  }
  function verdictLine(verdict) {
    return verdict === null ? "follows the rules" : `breaks a rule: ${verdict}`;
  }

  // simulator/src/qr.ts
  var ECC_PER_BLOCK_M = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26];
  var BLOCKS_M = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16];
  var MAX_VERSION = 20;
  function rawDataModules(ver) {
    let n = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const align = Math.floor(ver / 7) + 2;
      n -= (25 * align - 10) * align - 55;
      if (ver >= 7)
        n -= 36;
    }
    return n;
  }
  function dataCodewords(ver) {
    return Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK_M[ver] * BLOCKS_M[ver];
  }
  function alignmentPositions(ver) {
    if (ver === 1)
      return [];
    const n = Math.floor(ver / 7) + 2;
    const step = Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
    const out = [6];
    for (let pos = ver * 4 + 10;out.length < n; pos -= step)
      out.splice(1, 0, pos);
    return out;
  }
  function gfMul(x, y) {
    let z = 0;
    for (let i = 7;i >= 0; i--) {
      z = z << 1 ^ (z >>> 7) * 285;
      z ^= (y >>> i & 1) * x;
    }
    return z & 255;
  }
  function rsDivisor(degree) {
    const out = new Array(degree).fill(0);
    out[degree - 1] = 1;
    let root = 1;
    for (let i = 0;i < degree; i++) {
      for (let j = 0;j < degree; j++) {
        out[j] = gfMul(out[j], root);
        if (j + 1 < degree)
          out[j] = out[j] ^ out[j + 1];
      }
      root = gfMul(root, 2);
    }
    return out;
  }
  function rsRemainder(data, divisor) {
    const out = new Array(divisor.length).fill(0);
    for (const b of data) {
      const factor = b ^ out.shift();
      out.push(0);
      divisor.forEach((c, i) => {
        out[i] = out[i] ^ gfMul(c, factor);
      });
    }
    return out;
  }
  function formatBits(mask) {
    const data = 0 << 3 | mask;
    let rem = data;
    for (let i = 0;i < 10; i++)
      rem = rem << 1 ^ (rem >>> 9) * 1335;
    return (data << 10 | rem) ^ 21522;
  }
  function versionBits(ver) {
    let rem = ver;
    for (let i = 0;i < 12; i++)
      rem = rem << 1 ^ (rem >>> 11) * 7973;
    return ver << 12 | rem;
  }
  function addEccAndInterleave(data, ver) {
    const blocks = BLOCKS_M[ver], eccLen = ECC_PER_BLOCK_M[ver];
    const raw = Math.floor(rawDataModules(ver) / 8);
    const short = blocks - raw % blocks;
    const shortLen = Math.floor(raw / blocks);
    const div = rsDivisor(eccLen);
    const out = [];
    for (let i = 0, k = 0;i < blocks; i++) {
      const dat = data.slice(k, k + shortLen - eccLen + (i < short ? 0 : 1));
      k += dat.length;
      const ecc = rsRemainder(dat, div);
      if (i < short)
        dat.push(0);
      out.push([...dat, ...ecc]);
    }
    const result = [];
    for (let i = 0;i < out[0].length; i++) {
      out.forEach((b, j) => {
        if (i !== shortLen - eccLen || j >= short)
          result.push(b[i]);
      });
    }
    return result;
  }
  var MASKS = [
    (x, y) => (x + y) % 2 === 0,
    (_x, y) => y % 2 === 0,
    (x) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => x * y % 2 + x * y % 3 === 0,
    (x, y) => (x * y % 2 + x * y % 3) % 2 === 0,
    (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0
  ];
  var maskAt = (mask, x, y) => MASKS[mask](x, y);
  function functionModules(ver) {
    const size = ver * 4 + 17;
    const f = Array.from({ length: size }, () => new Array(size).fill(false));
    const mark = (x, y) => {
      if (x >= 0 && y >= 0 && x < size && y < size)
        f[y][x] = true;
    };
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]])
      for (let dy = -4;dy <= 4; dy++)
        for (let dx = -4;dx <= 4; dx++)
          mark(cx + dx, cy + dy);
    for (let i = 0;i < size; i++) {
      mark(6, i);
      mark(i, 6);
    }
    const al = alignmentPositions(ver);
    for (const [i, ax] of al.entries())
      for (const [j, ay] of al.entries()) {
        if (i === 0 && j === 0 || i === 0 && j === al.length - 1 || i === al.length - 1 && j === 0)
          continue;
        for (let dy = -2;dy <= 2; dy++)
          for (let dx = -2;dx <= 2; dx++)
            mark(ax + dx, ay + dy);
      }
    for (let i = 0;i <= 8; i++) {
      mark(8, i);
      mark(i, 8);
    }
    for (let i = 0;i < 8; i++) {
      mark(size - 1 - i, 8);
      mark(8, size - 1 - i);
    }
    if (ver >= 7)
      for (let i = 0;i < 18; i++) {
        mark(size - 11 + i % 3, Math.floor(i / 3));
        mark(Math.floor(i / 3), size - 11 + i % 3);
      }
    return f;
  }
  function dataPositions(ver) {
    const size = ver * 4 + 17;
    const f = functionModules(ver);
    const out = [];
    for (let right = size - 1;right >= 1; right -= 2) {
      if (right === 6)
        right = 5;
      for (let vert = 0;vert < size; vert++) {
        for (let j = 0;j < 2; j++) {
          const x = right - j;
          const upward = (right + 1 & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (!f[y][x])
            out.push([x, y]);
        }
      }
    }
    return out;
  }
  function drawFunctionPatterns(m, ver, mask) {
    const size = m.length;
    const set = (x, y, dark) => {
      if (x >= 0 && y >= 0 && x < size && y < size)
        m[y][x] = dark;
    };
    for (let i = 0;i < size; i++) {
      set(6, i, i % 2 === 0);
      set(i, 6, i % 2 === 0);
    }
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
      for (let dy = -4;dy <= 4; dy++)
        for (let dx = -4;dx <= 4; dx++) {
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          set(cx + dx, cy + dy, d !== 2 && d !== 4);
        }
    }
    const al = alignmentPositions(ver);
    for (const [i, ax] of al.entries())
      for (const [j, ay] of al.entries()) {
        if (i === 0 && j === 0 || i === 0 && j === al.length - 1 || i === al.length - 1 && j === 0)
          continue;
        for (let dy = -2;dy <= 2; dy++)
          for (let dx = -2;dx <= 2; dx++)
            set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    const bits = formatBits(mask);
    const bit = (i) => (bits >>> i & 1) === 1;
    for (let i = 0;i <= 5; i++)
      set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9;i < 15; i++)
      set(14 - i, 8, bit(i));
    for (let i = 0;i < 8; i++)
      set(size - 1 - i, 8, bit(i));
    for (let i = 8;i < 15; i++)
      set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
    if (ver >= 7) {
      const vb = versionBits(ver);
      for (let i = 0;i < 18; i++) {
        const d = (vb >>> i & 1) === 1;
        set(size - 11 + i % 3, Math.floor(i / 3), d);
        set(Math.floor(i / 3), size - 11 + i % 3, d);
      }
    }
  }
  function penalty(m) {
    const size = m.length;
    let p = 0, dark = 0;
    const runs = (get) => {
      for (let i = 0;i < size; i++) {
        let run = 1;
        for (let j = 1;j <= size; j++) {
          if (j < size && get(i, j) === get(i, j - 1))
            run++;
          else {
            if (run >= 5)
              p += run - 2;
            run = 1;
          }
        }
        for (let j = 0;j + 7 <= size; j++) {
          const s = [0, 1, 2, 3, 4, 5, 6].map((k) => get(i, j + k));
          if (s.join() === "true,false,true,true,true,false,true") {
            const before = j >= 4 && [1, 2, 3, 4].every((k) => !get(i, j - k));
            const after = j + 11 <= size && [7, 8, 9, 10].every((k) => !get(i, j + k));
            if (before || after)
              p += 40;
          }
        }
      }
    };
    runs((i, j) => m[i][j]);
    runs((i, j) => m[j][i]);
    for (let y = 0;y + 1 < size; y++)
      for (let x = 0;x + 1 < size; x++) {
        const c = m[y][x];
        if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1])
          p += 3;
      }
    for (const row of m)
      for (const c of row)
        if (c)
          dark++;
    const total = size * size;
    p += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
    return p;
  }
  function encodeQr(text, fixedMask) {
    const bytes = [...new TextEncoder().encode(text)];
    let ver = 1;
    for (;ver <= MAX_VERSION; ver++)
      if (4 + (ver < 10 ? 8 : 16) + bytes.length * 8 <= dataCodewords(ver) * 8)
        break;
    if (ver > MAX_VERSION)
      throw new Error("text too long for a QR code here");
    const cap = dataCodewords(ver) * 8;
    const bits = [];
    const put = (v, n) => {
      for (let i = n - 1;i >= 0; i--)
        bits.push(v >>> i & 1);
    };
    put(4, 4);
    put(bytes.length, ver < 10 ? 8 : 16);
    for (const b of bytes)
      put(b, 8);
    put(0, Math.min(4, cap - bits.length));
    put(0, (8 - bits.length % 8) % 8);
    for (let pad = 236;bits.length < cap; pad ^= 236 ^ 17)
      put(pad, 8);
    const data = [];
    for (let i = 0;i < bits.length; i += 8)
      data.push(bits.slice(i, i + 8).reduce((a, b) => a << 1 | b, 0));
    const all = addEccAndInterleave(data, ver);
    const size = ver * 4 + 17;
    const positions = dataPositions(ver);
    let best = null, bestScore = Infinity;
    for (let mask = 0;mask < 8; mask++) {
      if (fixedMask !== undefined && mask !== fixedMask)
        continue;
      const m = Array.from({ length: size }, () => new Array(size).fill(false));
      positions.forEach(([x, y], i) => {
        const b = i < all.length * 8 ? (all[i >>> 3] >>> 7 - (i & 7) & 1) === 1 : false;
        m[y][x] = b !== maskAt(mask, x, y);
      });
      drawFunctionPatterns(m, ver, mask);
      const score = penalty(m);
      if (score < bestScore) {
        best = { version: ver, size, mask, modules: m };
        bestScore = score;
      }
    }
    return best;
  }
  function qrSvg(q, px = 4) {
    const n = q.size + 8;
    let d = "";
    q.modules.forEach((row, y) => row.forEach((dark, x) => {
      if (dark)
        d += `M${x + 4} ${y + 4}h1v1h-1z`;
    }));
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${n * px}" height="${n * px}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }

  // simulator/src/main.ts
  var LABEL = new Map(DEVICES.map((d) => [d.alias, d.label]));
  var HOST = ["pc", "phone", "box"];
  var NOISE = /(^|\.)(seq|generated|as_of|since|issued|status_seq|boot)$/;
  var world;
  var setup = "none";
  var seed = "demo";
  var paused = false;
  var speed = 1;
  var log = [];
  var leaseEvents = [];
  var leaseSeen = new Set;
  var lastVersion = new Map;
  var projections = new Map;
  var checked = 0;
  var invalid = [];
  var cut = new Set;
  var invite = null;
  var exportNote = "";
  var lastFixture = null;
  var changedAt = new Map;
  var prevValue = new Map;
  var showAll = false;
  var netQuality = "good";
  var $ = (sel) => document.querySelector(sel);
  var esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  var name = (id) => id ? LABEL.get(world.alias.get(id) ?? "") ?? world.alias.get(id) ?? id.slice(0, 6) : "nobody";
  var secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
  function scopeLabel(scope) {
    if (scope === "show")
      return "Show";
    for (const [alias, id] of world.ownerId)
      if (scope === ownerScope(id))
        return `${alias === "kim" ? "Kim" : alias === "ari" ? "Ari" : alias}'s devices`;
    return scope;
  }
  function tracked(key, value) {
    const before = prevValue.get(key);
    if (before !== undefined && before !== value)
      changedAt.set(key, performance.now());
    prevValue.set(key, value);
    const at = changedAt.get(key);
    const hot = at !== undefined && performance.now() - at < 2500;
    return `<span class="v${hot ? " changed" : ""}">${esc(value)}</span>`;
  }
  function newWorld() {
    world = new World({ seed: `sim:${seed}`, witness: setup !== "none", autoFailover: setup === "af" });
    log = [];
    leaseEvents = [];
    leaseSeen.clear();
    lastVersion.clear();
    projections = new Map;
    checked = 0;
    invalid = [];
    cut = new Set;
    invite = null;
    exportNote = "";
    lastFixture = null;
    changedAt.clear();
    prevValue.clear();
    const inner = world.net.onDeliver;
    world.net.onDeliver = (e) => {
      inner(e);
      observe(e.t, e.from, e.to, e.msg);
    };
    applyNetwork();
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
  function observe(t, from, to, msg) {
    const f = world.alias.get(from) ?? from;
    const toA = to.map((x) => world.alias.get(x) ?? x);
    checked++;
    const errors = validate(msg);
    if (errors.length)
      invalid.push(`${msg.type} from ${f}: ${errors[0]}`);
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
        if (msg.type === "record" && msg.hides?.length)
          text += ` hides: ${msg.hides.map((h) => h.kind + (h.feed ? ` ${feedName(h.feed)}` : "")).join(", ")}`;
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
        for (const r of toA)
          noteProjection(r, msg, t);
        break;
      case "sealed":
        text = `${scopeLabel(msg.scope)} epoch ${msg.epoch} (sealed, to the server)`;
        key = false;
        break;
      default:
        text = "";
    }
    log.push({ t, from: f, to: toA, type: msg.type, text, key });
    if (log.length > 600)
      log.splice(0, log.length - 600);
  }
  function feedName(feed) {
    for (const [alias, id] of world.feeds)
      if (id === feed)
        return alias === "kim_cam" ? "Kim's cam" : alias === "ari_cam" ? "Ari's cam" : alias;
    return feed.slice(0, 6);
  }
  function flatten(v, prefix, out) {
    if (v && typeof v === "object") {
      const entries = Array.isArray(v) ? v.map((x, i) => [String(i), x]) : Object.entries(v);
      if (!entries.length)
        out.set(prefix, Array.isArray(v) ? "[]" : "{}");
      for (const [k, x] of entries)
        flatten(x, prefix ? `${prefix}.${k}` : k, out);
    } else
      out.set(prefix, JSON.stringify(v));
  }
  function noteProjection(alias, p, t) {
    const owner = world.specs.get(alias)?.owner;
    if (!owner)
      return;
    const key = owner === "kim" ? "kim" : alias;
    const flat = new Map;
    const shown = { level: p.level, shares_location: p.shares_location, feeds: p.feeds.map((f) => ({ ...f, feed: feedName(f.feed) })), ...p.location ? { location: p.location } : {} };
    flatten(shown, "", flat);
    const prev = projections.get(key);
    const changed = new Set;
    const removed = [];
    if (prev) {
      for (const [k, v] of flat)
        if (!NOISE.test(k) && prev.flat.get(k) !== v)
          changed.add(k);
      for (const k of prev.flat.keys())
        if (!flat.has(k) && !NOISE.test(k))
          removed.push(k);
      if (!changed.size && !removed.length) {
        prev.flat = flat;
        prev.count++;
        return;
      }
    }
    projections.set(key, { t, flat, changed, removed, level: p.level, location: p.shares_location, count: (prev?.count ?? 0) + 1 });
  }
  function applyNetwork() {
    const q = { good: { drop: 0, maxDelay: 120 }, flaky: { drop: 0.05, maxDelay: 400 }, bad: { drop: 0.15, maxDelay: 900 } }[netQuality];
    world.net.defaults = { up: true, drop: q.drop, minDelay: 20, maxDelay: q.maxDelay, dup: 0 };
    world.net.healAll();
    const aliases = world.aliases();
    for (const a of aliases)
      for (const b of aliases) {
        if (a === b)
          continue;
        if (cut.has(a) || cut.has(b))
          world.net.setLink(world.id(a), world.id(b), { up: false });
      }
  }
  var ACTIONS = {
    move: (target) => {
      if (!world.move(target))
        flash(`Can't move to ${LABEL.get(target)} now (no coordinator reachable, or a handover is already running).`);
    },
    tap: (alias) => {
      if (!world.tap(alias))
        flash(`${LABEL.get(alias)} has nothing to take over.`);
    },
    power: (alias) => {
      if (world.m(alias).powered)
        world.powerOff(alias);
      else
        world.powerOn(alias);
    },
    cut: (alias) => {
      if (cut.has(alias))
        cut.delete(alias);
      else
        cut.add(alias);
      applyNetwork();
    },
    modHide: () => world.hide("mo_pc", "brb_on"),
    modHideAri: () => world.hide("mo_pc", "off_air", "ari_cam"),
    brbOff: () => {
      if (!world.showMore("brb_off"))
        flash("No coordinator took the show-more order (or nothing to show).");
    },
    ariOnAir: () => {
      if (!world.showMore("on_air", "ari_cam"))
        flash("No coordinator took the order.");
    },
    privacy: (on) => {
      const by = ["ari_phone", "ari_box"].find((a) => world.m(a).powered);
      if (by)
        world.privacy(by, on === "on");
    },
    ariMove: () => {
      const scope = ownerScope(world.owner("ari"));
      const leader = world.leaderOf(scope);
      world.moveOwner("ari", leader === "ari_phone" ? "ari_box" : "ari_phone");
    },
    invite: () => {
      const link = world.createInvite("gus", "guest", { caps: ["show.view"], level: "minimal", location: "off" });
      if (!link)
        return flash("Nobody coordinates the show right now: no invite.");
      invite = { link, svg: qrSvg(encodeQr(link), 3), scanned: false };
    },
    scan: () => {
      if (!invite)
        return;
      invite.scanned = world.scanInvite("gus", invite.link);
      if (!invite.scanned)
        flash("The guest phone couldn't join (powered off, cut off, or already in).");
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
      setup = s;
      newWorld();
    },
    net: (q) => {
      netQuality = q;
      applyNetwork();
    },
    reset: () => newWorld(),
    export: () => {
      const fx = exportFixture();
      const blob = new Blob([JSON.stringify(fx, null, 2) + `
`], { type: "application/json" });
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
    }
  };
  var flashText = "";
  var flashUntil = 0;
  function flash(text) {
    flashText = text;
    flashUntil = performance.now() + 5000;
  }
  function exportFixture() {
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
    const bad = fx.steps.filter((s) => ("msg" in s)).map((s) => validate(s.msg)).filter((e) => e.length).length;
    const msgs = fx.steps.filter((s) => ("msg" in s)).length;
    exportNote = `${fx.steps.length} steps, ${msgs} messages (${bad ? `${bad} invalid` : "all valid"}), ${note}. Re-enacted here: ${verdict}. ` + "Check it with: python3 tools/stream_session.py sequence FILE";
    lastFixture = fx;
    return fx;
  }
  function deviceStatus(alias) {
    const m = world.m(alias);
    const parts = [];
    const net = cut.has(alias) ? "cut off" : "connected";
    parts.push(`<div class="row"><span class="dot ${m.powered ? "on" : "off"}"></span>${m.powered ? "powered" : "power pulled"} · network ${tracked(`${alias}.net`, net)}</div>`);
    if (!m.powered)
      return parts.join("");
    const scopes = world.specs.get(alias).owner === "kim" ? world.hostScopes() : alias.startsWith("ari") ? ["show", ownerScope(world.owner("ari"))] : ["show"];
    for (const scope of scopes) {
      const s = m.scopes.get(scope);
      const v = m.view(scope);
      if (!s || v.epoch === null) {
        parts.push(`<div class="row dim">${scopeLabel(scope)}: not in the show yet</div>`);
        continue;
      }
      const role = m.leads(scope) ? "coordinating" : v.standby ? "standby" : s.leads !== null && s.suspended ? "woke up: lease expired" : "following";
      const lease = s.lease;
      let timer = "";
      if (m.leads(scope))
        timer = `renews every 4 s · lease ${secs(lease.valid_for_ms)} + lock-delay ${secs(lease.lock_delay_ms)}`;
      else if (s.rxT !== null) {
        const silent = world.t - s.rxT;
        const wait = lease.valid_for_ms + lease.lock_delay_ms;
        const pct = Math.min(100, silent / wait * 100);
        timer = `<span class="bar" title="silence vs. lease + lock-delay"><i style="width:${pct.toFixed(0)}%" class="${pct >= 100 ? "full" : pct > 60 ? "warn" : ""}"></i></span> last heard ${secs(silent)} ago`;
      }
      parts.push(`<div class="scope"><div class="row"><b>${scopeLabel(scope)}</b> ${role === "coordinating" ? '<span class="badge coord">coordinator</span>' : `<span class="badge">${role}</span>`}${v.conflict ? ' <span class="badge bad">two holders: conflict</span>' : ""}</div>` + `<div class="row mono">epoch ${tracked(`${alias}.${scope}.epoch`, String(v.epoch))} · holder ${tracked(`${alias}.${scope}.holder`, name(v.holder))} · ${tracked(`${alias}.${scope}.claimed`, lease.claimed)} · v${tracked(`${alias}.${scope}.version`, String(m.leads(scope) ? s.version : scope === "show" ? m.record?.version ?? 0 : m.ownerStates.get(scope)?.version ?? 0))}</div>` + `<div class="row small">${timer}</div>`);
      if (s.transferOut && !s.transferOut.handedSent)
        parts.push(`<div class="row small warn">handing over to ${name(s.transferOut.to)}: ${s.transferOut.ready ? "ready, handing" : "waiting for ready"}…</div>`);
      if (s.transferIn && !s.transferIn.handed)
        parts.push(`<div class="row small warn">taking over from ${name(s.transferIn.from)}: getting ready…</div>`);
      if (s.claim && !s.claim.granted)
        parts.push(`<div class="row small warn">claimed epoch ${s.claim.epoch} at the server, waiting…</div>`);
      const offer = m.takeoverOffer(scope);
      if (offer && scope === "show")
        parts.push(`<div class="prompt">${esc(offer.prompt.replace("The coordinator", name(offer.holder)))}</div>`);
      parts.push("</div>");
    }
    if (m.leads("show") && m.record) {
      const r = m.record;
      const hides = (r.hides ?? []).map((h) => `<span class="chip hide">${h.kind === "brb" ? "BRB" : h.kind === "off_air" ? `off air: ${feedName(h.feed)}` : `privacy: ${feedName(h.feed)}`}</span>`).join("");
      const feeds = r.feeds.map((f) => `<span class="chip ${f.on_air ? "air" : ""}">${feedName(f.feed)} ${f.on_air ? "on air" : "off air"} · ${f.arriving}</span>`).join("");
      parts.push(`<div class="row">output: ${tracked(`${alias}.showing`, r.output.showing === "program" ? "program" : "cover (BRB)")} ${hides}</div><div class="row">${feeds}</div>`);
    } else if (m.hides.size) {
      parts.push(`<div class="row small">knows hides: ${[...m.hides].map((k) => {
        const h = parseHideKey(k);
        return h.feed ? `${h.kind} ${feedName(h.feed)}` : h.kind;
      }).join(", ")}${m.sticky.size ? " (keeps them sticky)" : ""}</div>`);
    }
    const notes = m.notes.filter((n) => !/projection|^publish/.test(n.text)).slice(-2);
    if (notes.length)
      parts.push(`<div class="notes">${notes.map((n) => `${secs(n.t)} ${esc(n.text.replace(/owner:[0-9a-f]{16}/g, (sc) => scopeLabel(sc)).replace(/\b[0-9a-f]{16}\b/g, (id) => name(id)))}`).join("<br>")}</div>`);
    return parts.join("");
  }
  function deviceButtons(alias) {
    const m = world.m(alias);
    const b = [];
    if (HOST.includes(alias) && m.powered && world.hostScopes().some((s) => m.takeoverOffer(s)))
      b.push(btn("tap", alias, "Take over here", "primary"));
    b.push(btn("power", alias, m.powered ? "Pull power" : "Power on", m.powered ? "" : "primary"));
    b.push(btn("cut", alias, cut.has(alias) ? "Restore network" : "Cut network link", cut.has(alias) ? "primary" : ""));
    return b.join("");
  }
  function btn(act, arg, label, cls = "", disabled = false) {
    return `<button data-act="${act}" data-arg="${esc(arg)}" class="${cls}"${disabled ? " disabled" : ""}>${esc(label)}</button>`;
  }
  function projectionView(key, title) {
    const p = projections.get(key);
    if (!p)
      return `<div class="proj"><div class="row small"><b>${esc(title)}</b></div><div class="row dim small">nothing received yet</div></div>`;
    const hot = performance.now() - (changedAt.get(`proj.${key}.${p.t}`) ?? (changedAt.set(`proj.${key}.${p.t}`, performance.now()), performance.now())) < 4000;
    const lines = [...p.flat].filter(([k]) => !NOISE.test(k)).map(([k, v]) => `<div class="${p.changed.has(k) && hot ? "add" : ""}">${esc(k)}: ${esc(v)}</div>`);
    for (const k of p.removed)
      if (hot)
        lines.push(`<div class="del">${esc(k)}</div>`);
    return `<div class="proj"><div class="row small"><b>${esc(title)}</b> <span class="badge">${esc(p.level)}</span> <span class="badge">location ${esc(p.location)}</span> <span class="dim">#${p.count} at ${secs(p.t)}</span></div><div class="json">${lines.join("")}</div></div>`;
  }
  function invariants() {
    const f = world.failures;
    const by = (r) => f.filter((x) => x.rule === r);
    const two = [...by("two-holders"), ...by("two-coordinators")];
    const leak = by("leak");
    const items = [
      [two.length === 0, two.length ? `two coordinators: ${two[0].detail}` : "one coordinator per scope and epoch"],
      [leak.length === 0, leak.length ? `leak: ${leak[0].detail}` : "nothing secret or ungranted reaches another owner"],
      [invalid.length === 0, invalid.length ? `invalid message: ${invalid[0]}` : `all ${checked} messages valid`],
      [by("peer").length === 0, by("peer").length ? by("peer")[0].detail : "no device saw a peer break a rule"]
    ];
    const inForce = [...world.inForce].map((k) => {
      const h = parseHideKey(k);
      return h.feed ? `${h.kind} ${feedName(h.feed)}` : h.kind;
    });
    return items.map(([ok, text]) => `<span class="inv ${ok ? "ok" : "bad"}">${ok ? "✓" : "✗"} ${esc(text)}</span>`).join("") + `<span class="inv">hides in force: ${inForce.length ? esc(inForce.join(", ")) : "none"}</span>`;
  }
  function leaseTimeline() {
    return leaseEvents.slice(-14).reverse().map((e) => `<div class="${world.t - e.t < 4000 ? "add" : ""}"><span class="mono">${secs(e.t).padStart(7)}</span> ${esc(scopeLabel(e.scope))} <b>epoch ${e.epoch}</b> → ${esc(LABEL.get(e.holder) ?? e.holder)} <span class="dim">(${e.claimed})</span></div>`).join("");
  }
  function messageLog() {
    const rows = log.filter((e) => showAll || e.key).slice(-40).reverse();
    return rows.map((e) => `<div><span class="mono">${secs(e.t).padStart(7)}</span> ${esc(LABEL.get(e.from) ?? e.from)} → ${esc(e.to.length ? e.to.map((x) => LABEL.get(x) ?? x).join(", ") : "(sent)")} <b>${esc(e.type)}</b> <span class="dim">${esc(e.text)}</span></div>`).join("");
  }
  var html = new Map;
  function put(sel, content) {
    if (html.get(sel) === content)
      return;
    html.set(sel, content);
    $(sel).innerHTML = content;
  }
  function render() {
    put("#clock", `t = ${secs(world.t)}${paused ? " · paused" : ""}`);
    put("#controls", [
      btn("pause", "", paused ? "Resume" : "Pause"),
      ...[1, 4, 10].map((s) => btn("speed", String(s), `${s}×`, speed === s ? "on" : "")),
      `<span class="sep"></span>`,
      ...[["none", "No server"], ["witness", "Coordination server"], ["af", "Server + auto failover"]].map(([k, l]) => btn("setup", k, l, setup === k ? "on" : "")),
      `<span class="sep"></span>`,
      ...["good", "flaky", "bad"].map((q) => btn("net", q, `${q} network`, netQuality === q ? "on" : "")),
      `<span class="sep"></span>`,
      btn("reset", "", "Reset"),
      btn("export", "", "Export trace as fixture JSON", "primary")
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
      btn("invite", "", "Invite guest (QR)", "primary")
    ].join(""));
    for (const a of ["pc", "phone", "box"]) {
      put(`#d-${a} .dyn`, deviceStatus(a));
      put(`#d-${a} .acts`, deviceButtons(a));
    }
    put("#d-collab .dyn", ["ari_phone", "ari_box", "gus_phone"].map((a) => `<div class="sub"><div class="row"><b>${esc(LABEL.get(a))}</b>${world.joinedAliases.has(a) ? "" : ' <span class="badge">not invited yet</span>'}</div>${deviceStatus(a)}<div class="acts">${deviceButtons(a)}</div></div>`).join("") + projectionView("ari_phone", "What Ari's phone sees of Kim's show (crew grant)") + projectionView("gus_phone", "What the guest sees (minimal grant)") + projectionView("kim", "What Kim's devices see of Ari (production, live location by Ari's consent)"));
    put("#d-collab .acts.top", [btn("privacy", "on", "Ari: privacy on"), btn("privacy", "off", "Ari: privacy off"), btn("ariMove", "", "Ari switches device")].join(""));
    put("#d-mod .dyn", deviceStatus("mo_pc") + projectionView("mo_pc", "What the moderator sees (crew grant)") + `<div class="row small">applied: ${esc(world.m("mo_pc").applied.slice(-3).map((x) => x.action).join(", ") || "–")}</div>`);
    put("#d-mod .acts", [btn("modHide", "", "Mod hide on incident (BRB)", "warn"), btn("modHideAri", "", "Hide Ari's cam", "warn"), deviceButtons("mo_pc")].join(""));
    const others = ["companion", ...world.has("relay") ? ["relay"] : []];
    put("#others", others.map((a) => `<div class="sub"><div class="row"><b>${esc(LABEL.get(a))}</b>${a === "relay" ? ` <span class="dim">witness: ${esc(world.m(a).witnessCore.snapshot().map((l) => `${scopeLabel(l.scope)} epoch ${l.epoch} → ${name(l.holder)}`).join("; ") || "no lease yet")}</span>` : ""}</div>${a === "relay" ? `<div class="row">${world.m(a).powered ? "running" : "down"} · network ${cut.has(a) ? "cut off" : "connected"}</div>` : deviceStatus(a)}<div class="acts">${deviceButtons(a)}</div></div>`).join(""));
    put("#leases", leaseTimeline());
    put("#log-head", `Messages ${btn("showAll", "", showAll ? "key messages only" : "show renewals, projections, sealed")}`);
    put("#log", messageLog());
    put("#invite", invite ? `<div class="qr">${invite.svg}</div><div><p><b>Invite for a guest</b>: minimal level, no location. The link carries a one-time token; it never goes into a message.</p><p class="mono small break">${esc(invite.link)}</p>${invite.scanned ? '<p class="ok">The guest phone joined.</p>' : btn("scan", "", "Guest phone scans the code", "primary")} ${btn("closeInvite", "", "Close")}</div>` : "");
    $("#invite").hidden = !invite;
    put("#export-note", exportNote ? esc(exportNote) : "");
    put("#flash", performance.now() < flashUntil ? esc(flashText) : "");
  }
  var last = performance.now();
  var acc = 0;
  function loop() {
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
  function act(a, arg = "") {
    const f = ACTIONS[a];
    if (!f)
      throw new Error(`no action ${a}`);
    f(arg);
    render();
  }
  function boot() {
    newWorld();
    document.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-act]");
      if (!b || b.disabled)
        return;
      act(b.dataset.act, b.dataset.arg ?? "");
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
      projections: () => Object.fromEntries([...projections].map(([k, p]) => [k, { level: p.level, location: p.location, lines: [...p.flat].map(([a, b]) => `${a}: ${b}`) }]))
    };
    render();
    setInterval(loop, 100);
  }
  boot();
})();

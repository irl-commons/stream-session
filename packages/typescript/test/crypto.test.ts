/** Crypto primitives against their RFC vectors and against node:crypto; sealed envelopes and keys. */
import assert from "node:assert/strict";
import * as nodeCrypto from "node:crypto";
import { test } from "node:test";
import { aeadOpen, aeadSeal, fromBase64url, fromHex, hkdfSha256, hmacSha256, sha256, toBase64url, toHex, utf8 } from "../src/crypto.ts";
import { claimKey, claimProof, inviteLink, joinProof, lookupFor, newInviteToken, open, parseInviteLink, seal, verifyClaimProof, verifyJoinProof } from "../src/keys.ts";
import { SeededRand } from "../src/rng.ts";
import type { Message } from "../src/types.ts";
import { validate } from "../src/validate.ts";

test("SHA-256, HMAC-SHA256 (RFC 4231 #2) and HKDF-SHA256 (RFC 5869 #1)", () => {
  assert.equal(toHex(sha256(utf8("abc"))), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(toHex(hmacSha256(utf8("Jefe"), utf8("what do ya want for nothing?"))), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  const okm = hkdfSha256(new Uint8Array(22).fill(0x0b), fromHex("000102030405060708090a0b0c"), fromHex("f0f1f2f3f4f5f6f7f8f9"), 42);
  assert.equal(toHex(okm), "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");
});

test("ChaCha20-Poly1305 AEAD (RFC 8439 2.8.2)", () => {
  const key = Uint8Array.from({ length: 32 }, (_, i) => 0x80 + i);
  const nonce = fromHex("070000004041424344454647");
  const aad = fromHex("50515253c0c1c2c3c4c5c6c7");
  const pt = utf8("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.");
  const sealed = aeadSeal(key, nonce, pt, aad);
  assert.equal(toHex(sealed.slice(0, pt.length)), "d31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d63dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b3692ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc3ff4def08e4b7a9de576d26586cec64b6116");
  assert.equal(toHex(sealed.slice(pt.length)), "1ae10b594f09e26a7e902ecbd0600691");
  assert.deepEqual(aeadOpen(key, nonce, sealed, aad), pt);
});

test("crypto agrees with node:crypto on 200 random inputs, and tampering is caught", () => {
  const r = new SeededRand("crypto-fuzz");
  for (let i = 0; i < 200; i++) {
    const data = r.bytes(r.int(0, 300));
    const key = r.bytes(32);
    assert.equal(toHex(sha256(data)), nodeCrypto.createHash("sha256").update(data).digest("hex"));
    assert.equal(toHex(hmacSha256(key, data)), nodeCrypto.createHmac("sha256", key).update(data).digest("hex"));
    const nonce = r.bytes(12);
    const aad = r.bytes(r.int(0, 40));
    const c = nodeCrypto.createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
    c.setAAD(aad, { plaintextLength: data.length });
    const expect = Buffer.concat([c.update(data), c.final(), c.getAuthTag()]);
    const sealed = aeadSeal(key, nonce, data, aad);
    assert.equal(toHex(sealed), expect.toString("hex"));
    const bad = sealed.slice();
    bad[r.int(0, bad.length - 1)]! ^= 1 << r.int(0, 7);
    assert.equal(aeadOpen(key, nonce, bad, aad), null);
    assert.equal(toHex(fromBase64url(toBase64url(data))), toHex(data));
  }
});

test("sealed envelopes: valid on the wire, open only with the right key, AAD binds the header", () => {
  const r = new SeededRand("seal");
  const sessionKey = r.bytes(32);
  const lookup = lookupFor(sessionKey);
  const msg: Message = { format: "stream-session", v: 0, type: "hello", session: "4bf92f3577b34da6a3ce929d0e0e4736", member: "a1a1b2b2c3c3d4d4", known: [{ scope: "show", epoch: 3 }] };
  const env = seal(msg, { lookup, scope: "show", epoch: 3, keyGen: 1, to: "all", key: sessionKey }, r);
  assert.deepEqual(validate(env), []);
  assert.ok(!JSON.stringify(env).includes("4bf92f35"), "the session id never shows outside");
  assert.deepEqual(open(env, sessionKey), msg);
  assert.equal(open(env, r.bytes(32)), null, "a removed member with an old or wrong key reads nothing");
  assert.equal(open({ ...env, epoch: 4 }, sessionKey), null, "header fields are bound by the AAD");
  const grantKey = r.bytes(32);
  const forOne = seal(msg, { lookup, scope: "show", epoch: 3, keyGen: 1, to: "e4e4d5d5c6c6b7b7", key: grantKey }, r);
  assert.deepEqual(open(forOne, grantKey), msg);
  assert.equal(open(forOne, sessionKey), null);
});

test("claim and join proofs, invite links", () => {
  const r = new SeededRand("proofs");
  const ck = claimKey(r.bytes(32), "show");
  const p = claimProof(ck, "9c1d55e0a7b24f0e8f3a6b2c1d0e9f8a", "show", 5, "a1a1b2b2c3c3d4d4");
  assert.match(p, /^[0-9a-f]{64}$/);
  assert.ok(verifyClaimProof(ck, "9c1d55e0a7b24f0e8f3a6b2c1d0e9f8a", "show", 5, "a1a1b2b2c3c3d4d4", p));
  assert.ok(!verifyClaimProof(ck, "9c1d55e0a7b24f0e8f3a6b2c1d0e9f8a", "show", 6, "a1a1b2b2c3c3d4d4", p), "a proof is for one epoch");
  assert.notDeepEqual(claimKey(r.bytes(32), "show"), claimKey(r.bytes(32), "show"));
  const token = newInviteToken(r);
  assert.match(token, /^sst0_[A-Za-z0-9_-]{43}$/);
  const jp = joinProof(token, "4bf92f3577b34da6a3ce929d0e0e4736", "d4d4c5c5b6b6a7a7", "b1b1c2c2d3d3e4e4");
  assert.ok(verifyJoinProof(token, "4bf92f3577b34da6a3ce929d0e0e4736", "d4d4c5c5b6b6a7a7", "b1b1c2c2d3d3e4e4", jp));
  assert.ok(!verifyJoinProof(token, "4bf92f3577b34da6a3ce929d0e0e4736", "d4d4c5c5b6b6a7a7", "b2b2c2c2d3d3e4e4", jp), "a proof is for one device");
  const link = inviteLink("4bf92f3577b34da6a3ce929d0e0e4736", "d4d4c5c5b6b6a7a7", token, "https://relay.example");
  assert.deepEqual(parseInviteLink(link), { session: "4bf92f3577b34da6a3ce929d0e0e4736", invite: "d4d4c5c5b6b6a7a7", token, server: "https://relay.example" });
});

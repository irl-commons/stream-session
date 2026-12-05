/**
 * Identifiers and key derivation (spec sections 3, 10.2, 10.3, 14).
 */
import { hkdfSha256, hmacSha256, toBase64url, toHex, utf8, fromBase64url, aeadOpen, aeadSeal, fromUtf8, constantTimeEqual, fromHex } from "./crypto.ts";
import type { Rand } from "./rng.ts";
import type { Message, SealedMsg, Scope } from "./types.ts";

/** A random session id: 16 bytes, 32 lowercase hex. */
export function newSessionId(rand: Rand): string {
  return toHex(rand.bytes(16));
}

/** A random 8-byte id (owner, member, feed, grant, invite): 16 lowercase hex. */
export function newShortId(rand: Rand): string {
  return toHex(rand.bytes(8));
}

/** 32 random bytes: a session key generation, a scope secret or a grant key. */
export function newKey(rand: Rand): Uint8Array {
  return rand.bytes(32);
}

/** An invite token: `sst0_` + 43 base64url characters (32 random bytes). Never sent in a message. */
export function newInviteToken(rand: Rand): string {
  return "sst0_" + toBase64url(rand.bytes(32));
}

/** lookup = first 16 bytes (hex) of HKDF-SHA256(session key gen 0, salt empty, "stream-session v0 lookup"). */
export function lookupFor(sessionKeyGen0: Uint8Array): string {
  return toHex(hkdfSha256(sessionKeyGen0, new Uint8Array(0), utf8("stream-session v0 lookup"), 16));
}

/** Seal key for one session key generation. */
export function sealKey(sessionKey: Uint8Array): Uint8Array {
  return hkdfSha256(sessionKey, new Uint8Array(0), utf8("stream-session v0 seal"), 32);
}

/** Claim key for a scope, from that scope's secret. */
export function claimKey(scopeSecret: Uint8Array, scope: Scope): Uint8Array {
  return hkdfSha256(scopeSecret, new Uint8Array(0), utf8("stream-session v0 claim|" + scope), 32);
}

/** Claim proof: HMAC-SHA256(claim key, "stream-session v0 claim|lookup|scope|epoch|member"), hex. */
export function claimProof(key: Uint8Array, lookup: string, scope: Scope, epoch: number, member: string): string {
  return toHex(hmacSha256(key, utf8(`stream-session v0 claim|${lookup}|${scope}|${epoch}|${member}`)));
}

export function verifyClaimProof(key: Uint8Array, lookup: string, scope: Scope, epoch: number, member: string, proof: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(proof)) return false;
  return constantTimeEqual(fromHex(proof), fromHex(claimProof(key, lookup, scope, epoch, member)));
}

/** Join proof: HMAC-SHA256 keyed with the invite token over "stream-session v0 join|session|invite|member", hex. */
export function joinProof(token: string, session: string, invite: string, member: string): string {
  return toHex(hmacSha256(utf8(token), utf8(`stream-session v0 join|${session}|${invite}|${member}`)));
}

export function verifyJoinProof(token: string, session: string, invite: string, member: string, proof: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(proof)) return false;
  return constantTimeEqual(fromHex(proof), fromHex(joinProof(token, session, invite, member)));
}

/** The QR code / link payload of an invite (10.2). The only place the token ever travels. */
export function inviteLink(session: string, invite: string, token: string, server?: string): string {
  const r = server ? `&r=${encodeURIComponent(server)}` : "";
  return `stream-session:0?s=${session}&i=${invite}&t=${token}${r}`;
}

export function parseInviteLink(link: string): { session: string; invite: string; token: string; server?: string } {
  const m = /^stream-session:0\?(.*)$/.exec(link);
  if (!m) throw new Error("not a stream-session invite link");
  const params = new Map<string, string>();
  for (const part of m[1]!.split("&")) {
    const i = part.indexOf("=");
    if (i > 0) params.set(part.slice(0, i), decodeURIComponent(part.slice(i + 1)));
  }
  const session = params.get("s");
  const invite = params.get("i");
  const token = params.get("t");
  if (!session || !invite || !token) throw new Error("invite link misses s, i or t");
  const server = params.get("r");
  return server ? { session, invite, token, server } : { session, invite, token };
}

// ---------------------------------------------------------------------------
// Sealed envelopes (14.2)

/**
 * Associated data: the envelope's other fields, serialised as JSON in schema order.
 * (The spec leaves the serialisation open; this fixed key order is what this
 * implementation uses on both ends.)
 */
export function sealedAad(env: Omit<SealedMsg, "ct">): Uint8Array {
  const { format, v, type, lookup, scope, epoch, key_gen, to, alg, nonce } = env;
  return utf8(JSON.stringify({ format, v, type, lookup, scope, epoch, key_gen, to, alg, nonce }));
}

export interface SealParams {
  lookup: string;
  scope: Scope;
  epoch: number;
  keyGen: number;
  to: "all" | string;
  /** The session key of generation keyGen (to: "all") or the grant key (to: grant id). */
  key: Uint8Array;
}

export function seal(message: Message, p: SealParams, rand: Rand): SealedMsg {
  const k = p.to === "all" ? sealKey(p.key) : p.key;
  const env: Omit<SealedMsg, "ct"> = {
    format: "stream-session", v: 0, type: "sealed",
    lookup: p.lookup, scope: p.scope, epoch: p.epoch, key_gen: p.keyGen, to: p.to,
    alg: "chacha20-poly1305", nonce: toBase64url(rand.bytes(12)),
  };
  const ct = aeadSeal(k, fromBase64url(env.nonce), utf8(JSON.stringify(message)), sealedAad(env));
  return { ...env, ct: toBase64url(ct) };
}

/** Open an envelope; null if the key is wrong or anything was tampered with. */
export function open(env: SealedMsg, key: Uint8Array): Message | null {
  const k = env.to === "all" ? sealKey(key) : key;
  const { ct, ...rest } = env;
  const plain = aeadOpen(k, fromBase64url(env.nonce), fromBase64url(ct), sealedAad(rest));
  if (!plain) return null;
  try {
    return JSON.parse(fromUtf8(plain)) as Message;
  } catch {
    return null;
  }
}

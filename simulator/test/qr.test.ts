/** The QR encoder against published values, and a decode of what it draws. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addEccAndInterleave, alignmentPositions, dataCodewords, dataPositions, encodeQr, formatBits, maskAt, rsDivisor, rsRemainder, versionBits,
} from "../src/qr.ts";

test("Reed-Solomon: 'HELLO WORLD' 1-M error correction codewords", () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(rsRemainder(data, rsDivisor(10)), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test("format and version information words", () => {
  const m = ["101010000010010", "101000100100101", "101111001111100", "101101101001011", "100010111111001", "100000011001110", "100111110010111", "100101010100000"];
  m.forEach((bits, mask) => assert.equal(formatBits(mask).toString(2).padStart(15, "0"), bits, `M mask ${mask}`));
  assert.deepEqual([7, 8, 9, 10, 11].map(versionBits), [0x07c94, 0x085bc, 0x09a99, 0x0a4d3, 0x0bbf6]);
});

test("capacities and alignment pattern positions", () => {
  assert.deepEqual([1, 2, 7, 10].map(dataCodewords), [16, 28, 124, 216]);
  assert.deepEqual(alignmentPositions(1), []);
  assert.deepEqual(alignmentPositions(2), [6, 18]);
  assert.deepEqual(alignmentPositions(7), [6, 22, 38]);
  assert.deepEqual(alignmentPositions(14), [6, 26, 46, 66]);
});

// GF(256) arithmetic written separately from the encoder's, for the syndrome check
const EXP: number[] = [], LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++, x = (x << 1) ^ (x & 0x80 ? 0x11d : 0)) { EXP[i] = x & 0xff; LOG[x & 0xff] = i; }
const mul = (a: number, b: number) => (a && b ? EXP[(LOG[a]! + LOG[b]!) % 255]! : 0);

/** Read a drawn code back: format bits, unmask, de-interleave, check every block's syndromes, parse byte mode. */
function decode(modules: boolean[][]): string {
  const size = modules.length, ver = (size - 17) / 4;
  let fmt = 0;
  const at = (x: number, y: number) => (modules[y]![x] ? 1 : 0);
  const order: [number, number][] = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  order.forEach(([x, y], i) => { fmt |= at(x, y) << i; });
  const mask = [0, 1, 2, 3, 4, 5, 6, 7].find((k) => formatBits(k) === fmt);
  assert.notEqual(mask, undefined, "format bits name level M and a mask");
  let fmt2 = 0;
  for (let i = 0; i < 8; i++) fmt2 |= at(size - 1 - i, 8) << i;
  for (let i = 8; i < 15; i++) fmt2 |= at(8, size - 15 + i) << i;
  assert.equal(fmt2, fmt, "both copies of the format bits agree");
  assert.equal(at(8, size - 8), 1, "the dark module");
  const bits = dataPositions(ver).map(([x, y]) => at(x, y) ^ (maskAt(mask!, x, y) ? 1 : 0));
  const codewords: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) codewords.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  const blocksN = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16][ver]!;
  const ecc = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26][ver]!;
  const total = codewords.length;
  const shortLen = Math.floor(total / blocksN), short = blocksN - (total % blocksN);
  const blocks: number[][] = Array.from({ length: blocksN }, () => []);
  let k = 0;
  for (let i = 0; i < shortLen + 1; i++) for (let j = 0; j < blocksN; j++) {
    if (i === shortLen - ecc && j < short) continue;
    if (k < total) blocks[j]!.push(codewords[k++]!);
  }
  const data: number[] = [];
  for (const b of blocks) {
    for (let r = 0; r < ecc; r++) {
      let s = 0;
      for (const c of b) s = mul(s, EXP[r]!) ^ c;
      assert.equal(s, 0, "every block is a Reed-Solomon codeword (zero syndromes)");
    }
    data.push(...b.slice(0, b.length - ecc));
  }
  const dbits = data.flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (b >>> i) & 1));
  const read = (from: number, n: number) => dbits.slice(from, from + n).reduce((a, b) => (a << 1) | b, 0);
  assert.equal(read(0, 4), 0b0100, "byte mode");
  const cc = ver < 10 ? 8 : 16;
  const len = read(4, cc);
  return new TextDecoder().decode(new Uint8Array(Array.from({ length: len }, (_, i) => read(4 + cc + i * 8, 8))));
}

test("encoded codes decode back to their text, for every mask and many lengths", () => {
  const link = "stream-session://join?s=4bf92f3577b34da6a3ce929d0e0e4736&i=e4e4d5d5c6c6b7b7#t=sst0_Zm9vYmFyYmF6cXV4cXV1eHh5eXp6";
  assert.equal(decode(encodeQr(link).modules), link);
  for (let mask = 0; mask < 8; mask++) assert.equal(decode(encodeQr(link, mask).modules), link);
  for (const n of [1, 10, 14, 15, 26, 60, 106, 107, 200, 330, 600]) {
    const text = "x".repeat(n - 1) + "é".slice(0, n > 1 ? 1 : 0);
    const q = encodeQr(text);
    assert.equal(decode(q.modules), text, `${n} chars, version ${q.version}`);
  }
  assert.equal(encodeQr("HELLO").version, 1);
  // the finder patterns sit in three corners
  const q = encodeQr(link);
  for (const [x, y] of [[0, 0], [q.size - 7, 0], [0, q.size - 7]] as const) assert.deepEqual(q.modules[y]!.slice(x, x + 7), [true, true, true, true, true, true, true]);
  void addEccAndInterleave;
});

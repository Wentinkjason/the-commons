// What: the security review's B-15 (2026-12-06): typed @mentions on a big room cost time linear in the body and the
// names, not the square of the member count. The server hands findMentions a freshly read member list on every post
// (the old per-array cache never hit there), and the old code then compared every name with every other (word-boundary
// prefixes), compiled one Unicode regex per name and scanned the body once per name. Also: the answers are the old
// code's answers, on random bodies and member lists (the old matcher is kept below as the reference).
// Why: one post in a room of thousands of people held the API's event loop for that whole build.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: the mention rule changing on purpose (then the reference below moves with it).
import { describe, expect, it } from "vitest";
import { findMentionSpans, findMentions, isWordPrefix, nameKey, type Mentionable } from "../src/index.js";

const time = (f: () => unknown): number => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

describe("B-15: mentions scale with a fresh member list", () => {
  it("a post naming a few people in a room of 5,000 is matched in well under 100 ms", () => {
    const members = (): Mentionable[] => Array.from({ length: 5_000 }, (_, i) => ({ type: "user", id: `u${i}`, name: `Person ${i}` }));
    const body = "Morning all. @Person 42 and @Person 4200, see @Person 7 too. " + "words ".repeat(600) + "@nobody";
    findMentions("@Person 1", members()); // the first call pays for compiling
    const fresh = members();
    let got: Mentionable[] = [];
    const ms = time(() => { got = findMentions(body, fresh); });
    expect(got.map((m) => m.id)).toEqual(["u7", "u42", "u4200"]);
    expect(ms, `findMentions took ${ms.toFixed(1)} ms`).toBeLessThan(100);
    const spansMs = time(() => findMentionSpans(body, members()));
    expect(spansMs, `findMentionSpans took ${spansMs.toFixed(1)} ms`).toBeLessThan(150);
  });
});

// ---------------------------------------------------------------- the old matcher (int-35), as the reference

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function oldFindMentions<T extends Mentionable>(body: string, members: T[]): T[] {
  const text = nameKey(body);
  if (!text.includes("@")) return [];
  const byKey = new Map<string, T[]>();
  for (const m of members) {
    if (m.type !== "user") continue;
    const k = nameKey(m.name);
    if (!k) continue;
    const g = byKey.get(k);
    if (g) g.push(m); else byKey.set(k, [m]);
  }
  const sorted = [...byKey.keys()].sort((a, b) => b.length - a.length);
  const keys = sorted.map((key) => ({
    key, re: new RegExp(`(?<![\\p{L}\\p{N}_])@${escape(key)}(?![\\p{L}\\p{N}_])`, "gu"), inner: key.indexOf("@"),
    prefixes: sorted.filter((s) => isWordPrefix(s, key)),
  }));
  const hits = new Set<T>();
  const consumed = new Uint8Array(text.length);
  for (const { key, re, inner, prefixes } of keys) {
    for (const match of text.matchAll(re)) {
      const start = match.index!;
      const end = start + match[0].length;
      if (consumed.subarray(start, end).some((c) => c === 1)) continue;
      consumed.fill(1, start, inner >= 0 ? start + 1 + inner : end);
      for (const m of byKey.get(key)!) hits.add(m);
      for (const s of prefixes) for (const m of byKey.get(s)!) hits.add(m);
    }
  }
  return members.filter((m) => hits.has(m));
}

describe("B-15: the same people as the old matcher", () => {
  it("on 20,000 random bodies and rooms", () => {
    const parts = ["@", "@", "a", "b", "ab", " ", "  ", "_", "1", "é", "Σ", "ς", "😀", ".", "-", "x@", "@a b", "​", "Ａ"];
    let seed = 0xb15;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const word = (max: number) => { let s = ""; const n = 1 + rand(max); for (let i = 0; i < n; i++) s += parts[rand(parts.length)]; return s; };
    const wrong: string[] = [];
    for (let k = 0; k < 20_000 && wrong.length < 5; k++) {
      const members: Mentionable[] = Array.from({ length: 1 + rand(6) }, (_, i) => ({ type: rand(5) ? "user" : "agent", id: `m${i}`, name: word(4) }));
      const body = word(10);
      const want = oldFindMentions(body, members).map((m) => m.id);
      const got = findMentions(body, members).map((m) => m.id);
      if (JSON.stringify(want) !== JSON.stringify(got)) wrong.push(JSON.stringify({ body, names: members.map((m) => [m.type, m.name]), want, got }));
    }
    expect(wrong).toEqual([]);
  });
});

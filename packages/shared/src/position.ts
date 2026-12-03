// What: position keys for ordered things (PHASE3-SPEC "Data model": `position textC`): board columns now (B2a), cards
// next (B3a, B4a). keyBetween(a, b) makes a key that sorts strictly between two keys (null = an open end); keysAfter(a,
// n) makes n keys in a row after `a`. Keys are base-62 digit strings with no trailing "0", the fractional-indexing
// scheme without its integer part, written here because these slices take no new dependency.
// Why: a move writes one row (the moved thing's key) instead of renumbering its neighbours, so two moves at once touch
// different rows and the board lock (apps/api boards/service.ts) only has to order them. The digits are ASCII-ordered
// (0-9 < A-Z < a-z), which is exactly the byte order `COLLATE "C"` sorts by, and the order JavaScript's `<` gives: the
// database, the API and the web agree on the order without a second sort rule.
// Here in packages/shared (B2b, 2026-12-02) so the web's mock orders columns exactly as the API does; the API's
// core/position.ts re-exports it.
// How to tell it works: apps/api/src/core/position.test.ts (strictly between, both open ends, a long run of inserts at
// one spot, keys stay valid, `<` agrees with the database's C collation in db/phase3-migration.test.ts).
// B4a (2026-12-03): POSITION_KEY_MAX and keysSpread. A card move whose new key would be longer than POSITION_KEY_MAX
// rewrites that column's keys with keysSpread(n): n short keys, evenly apart (apps/api boards/cards.ts moveCard, and
// the web's mock the same). Appends grow a key by one character every five or so, inserts into one gap by one every
// six, so without the rewrite a busy column's keys would grow without end.
// What makes it stale: B3a needing keys that grow slower on appends (fractional-indexing's integer part), or a column
// collation other than "C".

export const POSITION_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const VALID = /^[0-9A-Za-z]*[1-9A-Za-z]$/;

/** A key this module could have made: base-62 digits, at least one, never ending in "0" (it would equal the shorter). */
export const isPositionKey = (k: unknown): k is string => typeof k === "string" && VALID.test(k);

/** A key strictly between `a` and `b` in JavaScript `<` order (= COLLATE "C"); null is the open start or end. */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && !isPositionKey(a)) throw new Error(`keyBetween: bad key ${a}`);
  if (b !== null && !isPositionKey(b)) throw new Error(`keyBetween: bad key ${b}`);
  if (a !== null && b !== null && a >= b) throw new Error(`keyBetween: ${a} is not before ${b}`);
  return midpoint(a ?? "", b);
}

/** A card's key may be this long; a move that would make a longer one rewrites its column's keys (PHASE3-SPEC B4a). */
export const POSITION_KEY_MAX = 40;

/**
 * `n` keys in order, evenly apart over the whole range, as short as leaves a free key between every two neighbours:
 * what a column's cards are given when its keys are rewritten. Each is a base-62 number of one fixed length with its
 * trailing zeros dropped (the same fraction, and a valid key), so the order of the numbers is the order of the keys.
 */
export function keysSpread(n: number): string[] {
  const base = POSITION_DIGITS.length;
  let len = 1;
  let space = base;
  while (space < (n + 1) * 2) { len++; space *= base; }
  const out: string[] = [];
  for (let i = 1; i <= n; i++) {
    let v = Math.floor((i * space) / (n + 1));
    let key = "";
    for (let d = 0; d < len; d++) { key = POSITION_DIGITS[v % base] + key; v = Math.floor(v / base); }
    out.push(key.replace(/0+$/, ""));
  }
  return out;
}

/** `n` keys in a row after `a` (null: from the start), each after the last: appends at a column's end. */
export function keysAfter(a: string | null, n: number): string[] {
  const out: string[] = [];
  let last = a;
  for (let i = 0; i < n; i++) {
    last = keyBetween(last, null);
    out.push(last);
  }
  return out;
}

/**
 * The midpoint of `a` (a fraction's digits, "" for zero) and `b` (null for one). Shares b's common prefix with a, then
 * picks a digit halfway between the first differing digits; when they are adjacent, keeps a's digit and recurses into
 * the next place. Never returns a key ending in "0".
 */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? "0") === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a ? POSITION_DIGITS.indexOf(a[0]) : 0;
  const db = b !== null ? POSITION_DIGITS.indexOf(b[0]) : POSITION_DIGITS.length;
  if (db - da > 1) return POSITION_DIGITS[Math.round((da + db) / 2)];
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return POSITION_DIGITS[da] + midpoint(a.slice(1), null);
}

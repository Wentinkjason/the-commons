// What: the shared turn core's server randomness (SPACES-SPEC 4b.3: "crypto.randomInt behind one function (dice, who
// plays white, hangman's word), injectable in tests only"). playRandomInt(n) is a whole number from 0 to n - 1.
// Why: only the server draws what chance decides, from a cryptographic source, so no player (or agent) can predict or
// steer it; a test may inject a fixed sequence to pin an outcome, and production code has no way to.
// How to tell it works: play/play.test.ts (the range, the injection and its reset).
// What makes it stale: T2a (initiative rolls draw through here too), G3 (hangman's word), a seeded replay of draws.
import { randomInt } from "node:crypto";

type Draw = (n: number) => number;
let injected: Draw | null = null;

/** A whole number from 0 to n - 1 (n from 1 to 2^31), from crypto.randomInt unless a test injected a draw. */
export function playRandomInt(n: number): number {
  if (!Number.isInteger(n) || n < 1 || n > 2 ** 31) throw new Error("playRandomInt: n must be a whole number from 1 to 2^31");
  if (!injected) return randomInt(n);
  const v = injected(n);
  if (!Number.isInteger(v) || v < 0 || v >= n) throw new Error("playRandomInt: the injected draw is out of range");
  return v;
}

/** Tests only: draw from `fn` instead (null puts crypto back). Refused outside a test run. */
export function injectPlayRandom(fn: Draw | null): void {
  if (!process.env.VITEST) throw new Error("injectPlayRandom is for tests only");
  injected = fn;
}

// What: the API's door to the position keys board columns (B2a) and cards (B3a) are ordered by: base-62 keys between
// two others, in the order `COLLATE "C"` and JavaScript `<` agree on. The code lives in packages/shared/src/position.ts
// (moved there by B2b, 2026-12-02) so the web's mock orders columns exactly as the API does.
// How to tell it works: core/position.test.ts. What makes it stale: a second key scheme on either side.
export { POSITION_DIGITS as DIGITS, isPositionKey, keyBetween, keysAfter } from "@commons/shared";

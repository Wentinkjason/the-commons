// What: the hex arena's game, by its old path. Since the 2026-12-07 split the engine lives in src/arena/ (one part a
// file; arena/index.ts carries the header: what, why, how, and the layout); this file re-exports it whole.
// Why: every importer (index.ts, arena-classes.ts, arena-sprites.ts, tables.ts, the tests) names "./arena.js", and a
// pure refactor changes none of them.
// What makes it stale: nothing imports "./arena.js" any more (then delete it and import "./arena/index.js").
export * from "./arena/index.js";

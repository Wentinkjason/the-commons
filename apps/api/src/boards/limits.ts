// What: the boards lane's rate-limit buckets (PHASE3-SPEC "Rate limits and caps", "Board writes"), registered from the
// lane's own file as C0a planned (core/limits.ts registerBuckets). B2a registers the person row: 120 board writes a
// minute per person per room (create, edit, move, archive, and every column write).
// Why: a person's script or a stuck client could otherwise rewrite a board hundreds of times a minute and push a
// board.updated to every open board in the room each time. Agents don't write boards or columns at all (people-only
// routes); their card-write rows (20/30/60 a minute) join here with B3a, the first route an agent may write through.
// How to tell it works: boards/boards.test.ts "the person bucket" (the 121st write in a minute is 429, the window
// slides on the app clock, another room counts alone). X1 compares the spec's table with registeredBuckets().
// What makes it stale: B3a's agent rows, a number changing in the spec's table.
import { registerBuckets } from "../core/limits.js";

export const BOARD_WRITE_PERSON = "board.write.person";
export const BOARD_WRITES_PER_PERSON_ROOM_MIN = 120;

registerBuckets([
  { name: BOARD_WRITE_PERSON, limit: BOARD_WRITES_PER_PERSON_ROOM_MIN, windowMs: 60_000, keys: ["person", "room"] },
]);

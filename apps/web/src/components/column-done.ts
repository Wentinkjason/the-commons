// What: the words on a board column's done switch (in the column's ⋮ menu since Beta card #38: components/ColumnMenu.tsx).
// Why: agent review (2026-12-04): Jason's "new board" (made 2026-12-03) shows To do, Doing and Done all as done. Every
// new board, blank or from a template, is made with only its last column done (apps/api/src/boards/service.ts
// createBoard, the mock the same; mock-boards.test.ts and the API's templates tests pin it), the web draws a column's
// `done` exactly as stored, and only a person's PATCH /columns/:id {done} marks another column (agents can't). The switch
// on every column read just "Done", which looks like a button that finishes something, so pressing it on each column
// left three done columns. The stored board stays as it is (its owner can switch the two back); the switch now says
// what it does.
// How to tell it works: components/column-done.test.ts.
// What makes it stale: a board allowing only one done column (then this is a radio, not a switch).

/** The switch's visible words: what pressing it makes of the column, or that it already is the done column. */
export function doneSwitchText(done: boolean): string {
  return done ? "Done column ✓" : "Make done column";
}

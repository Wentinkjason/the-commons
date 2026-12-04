// What: the words on a board column's done switch (components/column-done.ts).
// Why: agent review (2026-12-04): the switch read just "Done" on every column, like a button that finishes something,
// and Jason's "new board" ended with all three columns done. It must say what pressing it does.
// How to tell it works: `npm test -w apps/web`.
import { describe, expect, it } from "vitest";
import { doneSwitchText } from "./column-done";

describe("a column's done switch", () => {
  it("never reads as a bare Done: it names the done column, and marks the one that is", () => {
    expect(doneSwitchText(false)).not.toBe("Done");
    expect(doneSwitchText(false)).toBe("Make done column");
    expect(doneSwitchText(true)).toBe("Done column ✓");
  });
});

// What: leaveEndedFullscreen (end-fullscreen.ts). Why: the owner's 12/11 photo, the summary drawn inside a full screen
// left over from the fight. How: npm test -w apps/web.
import { describe, expect, it } from "vitest";
import { leaveEndedFullscreen, PANE_CLASS } from "./end-fullscreen";

const el = (cls: string) => ({ classList: { contains: (c: string) => c === cls } }) as unknown as Element;

describe("leaving an arena's full screen when the fight ends", () => {
  it("leaves when the fight is over and the arena's pane is in full screen", () => {
    expect(leaveEndedFullscreen(false, el(PANE_CLASS))).toBe(true);
  });
  it("stays while the fight plays or its finale holds", () => {
    expect(leaveEndedFullscreen(true, el(PANE_CLASS))).toBe(false);
  });
  it("never touches a full screen that isn't the arena's pane (the chess board's, a video) or no full screen at all", () => {
    expect(leaveEndedFullscreen(false, el("chess-box"))).toBe(false);
    expect(leaveEndedFullscreen(false, null)).toBe(false);
  });
});

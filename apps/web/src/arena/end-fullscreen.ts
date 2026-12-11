// What: whether an arena's FULL SCREEN should be left now: the fight is over (not playing, its finale done) and the
// element in full screen is the arena's pane.
// Why: the owner, 2026-12-11 (Telegram, a photo of his laptop): "When the arena ended it defaulted to the phone-size
// summary screen instead of full screen on the laptop"; Escape fixed it. ArenaPanel's playing pane and its summary are
// both a div.arena-pane-body in the same place, so React keeps the SAME node: the full-screen element never leaves the
// page (ArenaBoard's note assumed it would), and the summary drew inside the full-screen grid, an empty board column on
// the left and everything squeezed into the 340 px column on the right.
// How to tell it works: end-fullscreen.test.ts; by hand, FULL SCREEN in a fight, win it: the page is back at its size.
// What makes it stale: the summary getting its own full-screen layout, or the pane no longer being the full-screen host.
export const PANE_CLASS = "arena-pane-body";

export function leaveEndedFullscreen(live: boolean, fullscreenEl: Element | null): boolean {
  return !live && !!fullscreenEl && fullscreenEl.classList.contains(PANE_CLASS);
}

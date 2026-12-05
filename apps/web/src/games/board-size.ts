// What: how big the chess board is on a match page on a wide screen (more than 1100 px, where the moves sit beside the
// board): as big as the window lets it be, bounded by the visible height so the board, its tools above it and the two
// player lines fit without scrolling (1440 x 900: about 680 px; 1920 x 1080: about 860; 1180 x 800: 578, or 534 with
// motion on, where the tools take two lines), never under today's 480 and
// never over BOARD_CAP. At 1100 px and down nothing changes (the column's width, at most 480: 328 at 344 and 374 at 390).
// MatchPage measures its body (useBoardSide) and sets --board-side, which Games.css gives the board's column and the
// board; the 3D board re-measures its canvas from there, and the flat board's pieces follow its squares.
// Why: the owner, 2026-12-04: "on the computer it's fairly small. We really need to have the 3D chessboard have the
// ability to pop out or be resized, or maybe just be a little bigger" (this, and FULL SCREEN on the board).
// Changed 2026-12-04 (repair): the tool row above the board (3D | FLAT, SLOW TURN, FROM ABOVE, FULL SCREEN, then MAKE
// PUBLIC / MAKE PRIVATE) needs about 600 px on one line with motion on, so on a narrower board it wraps to two (84 px,
// not 36); the size assumed one line, and at 1250 x 800 the bottom player line ended 24 px below the window. The hook
// now measures the row as it lays out at a given width (toolsAt) and boardSide takes the biggest side that fits with
// it; Games.css gives the board's column exactly this side (it gave the moves their 300 px first: 431 px at 1101).
// How to tell it works: board-size.test.ts; e2e/games.mjs step 9 (1440 x 900 and 1920 x 1080: the board and both
// player lines on screen with nothing scrolled; 344 and 390 unchanged; 1101, 1180 and 1250 x 800 in 3D, motion on
// and reduced: the bottom player line wholly on screen with nothing scrolled) and 10b (the same in mock mode).
// What makes it stale: the match page's column (what sits above or below the board: AROUND_BOARD), the 1100 px
// breakpoint (Games.css), the moves column's least width, the tool row's place (toolsAt finds `.board-tools` in the
// match body).
import { useCallback, useEffect, useRef, useState } from "react";

/** Wider than this, the moves sit beside the board (Games.css's 1100 px breakpoint). */
export const WIDE_FROM = 1101;
/** Today's desktop board: a wide screen never gets a smaller one (a short window scrolls, as before). */
export const BOARD_FLOOR = 480;
/** Past this a bigger board is no easier to play; FULL SCREEN is there for more. */
export const BOARD_CAP = 1100;
/** The moves column's least width beside the board, and the gap between them (Games.css .match-body). */
export const MOVES_MIN = 220;
export const COLUMN_GAP = 28;
/** The board's tool row on one line, as AROUND_BOARD counts it. */
export const TOOLS_LINE = 36;
/**
 * The height in the board's column that must fit with it: the top player line (32) and its gap (8), the board's tools
 * (one line, TOOLS_LINE) and gap (8), the flat board's frame (7 above, 7 below), the gap and the bottom player line
 * (8 + 32), and 8 to spare, so the bottom line isn't flush with the window's edge.
 */
export const AROUND_BOARD = 32 + 8 + TOOLS_LINE + 8 + 14 + 8 + 32 + 8;

export interface BoardSpace {
  /** The window's width (decides wide or not, as the CSS breakpoint does). */
  windowWidth: number;
  /** The match body's inner width (inside its padding and scrollbar gutter). */
  width: number;
  /** The match body's visible height below its top padding. */
  height: number;
  /**
   * 2026-12-04 repair: the tool row's real height when it is `w` px wide (it is as wide as the board). Given, the board
   * leaves room for the row as it really lays out at the board's width: one line, or two when it wraps (3D with motion
   * on and MAKE PUBLIC / MAKE PRIVATE at its end needs about 600 px). Not given, one line (TOOLS_LINE).
   */
  toolsAt?: (w: number) => number;
}

/**
 * The board's side in px on a wide screen, or undefined (1100 px and down: the CSS's own sizes). With `toolsAt`, the
 * biggest side that fits with the tool row as it lays out at that side: start from the widest the space allows and step
 * down while the row (wrapping as the board narrows) doesn't fit; the row only grows as the board shrinks, so the first
 * side that fits is the biggest (at most a few steps: one per extra line).
 */
export function boardSide({ windowWidth, width, height, toolsAt }: BoardSpace): number | undefined {
  if (!(windowWidth >= WIDE_FROM) || !(width > 0) || !(height > 0)) return undefined;
  const byWidth = width - COLUMN_GAP - MOVES_MIN;
  const most = Math.min(byWidth, BOARD_CAP);
  if (!toolsAt) return Math.floor(Math.max(BOARD_FLOOR, Math.min(most, height - AROUND_BOARD)));
  const rest = height - (AROUND_BOARD - TOOLS_LINE);
  const fits = (s: number) => Math.min(most, rest - toolsAt(Math.floor(Math.max(BOARD_FLOOR, s))));
  let side = fits(most);
  for (let i = 0; i < 8; i++) {
    const next = fits(side);
    if (!(next < side)) break;
    side = next;
  }
  return Math.floor(Math.max(BOARD_FLOOR, side));
}

/**
 * The tool row's height laid out `w` px wide: its width set for the read and put back at once (no frame is drawn in
 * between, and a ResizeObserver sees no change). Undefined where there is no row.
 */
function toolsAtOf(tools: HTMLElement | null): ((w: number) => number) | undefined {
  if (!tools) return undefined;
  return (w) => {
    const was = tools.style.width;
    tools.style.width = `${w}px`;
    const h = tools.getBoundingClientRect().height;
    tools.style.width = was;
    return h;
  };
}

/**
 * The match body's ref and the board's side for it, kept current as the window changes (a ResizeObserver on the body;
 * its scrollbar gutter is stable, so a board that grows never changes the width it was measured from). 2026-12-04
 * repair: the board's tool row is measured too (toolsAt), and watched (its size, and what it holds: SLOW TURN comes and
 * goes with the 3D view), so a row that wraps takes its real height from the board, never from the bottom player line.
 */
export function useBoardSide(): [(el: HTMLElement | null) => void, number | undefined] {
  const [side, setSide] = useState<number>();
  const ro = useRef<ResizeObserver>();
  const mo = useRef<MutationObserver>();
  const ref = useCallback((el: HTMLElement | null) => {
    ro.current?.disconnect();
    mo.current?.disconnect();
    ro.current = undefined;
    mo.current = undefined;
    if (!el || typeof ResizeObserver !== "function") return;
    let watched: HTMLElement | null = null;
    const measure = () => {
      const tools = el.querySelector<HTMLElement>(".chess-board .board-tools");
      if (tools !== watched) {
        if (watched) ro.current?.unobserve(watched);
        mo.current?.disconnect();
        watched = tools;
        if (tools) {
          ro.current?.observe(tools);
          mo.current?.observe(tools, { childList: true, subtree: true, characterData: true });
        }
      }
      const cs = getComputedStyle(el);
      const px = (v: string) => parseFloat(v) || 0;
      setSide(boardSide({
        windowWidth: window.innerWidth,
        width: el.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight),
        height: el.clientHeight - px(cs.paddingTop),
        toolsAt: toolsAtOf(tools),
      }));
    };
    ro.current = new ResizeObserver(measure);
    if (typeof MutationObserver === "function") mo.current = new MutationObserver(measure);
    ro.current.observe(el);
  }, []);
  useEffect(() => () => { ro.current?.disconnect(); mo.current?.disconnect(); }, []);
  return [ref, side];
}

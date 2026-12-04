// What: how big the chess board is on a match page on a wide screen (more than 1100 px, where the moves sit beside the
// board): as big as the window lets it be, bounded by the visible height so the board, its tools above it and the two
// player lines fit without scrolling (1440 x 900: about 680 px; 1920 x 1080: about 860), never under today's 480 and
// never over BOARD_CAP. At 1100 px and down nothing changes (the column's width, at most 480: 328 at 344 and 374 at 390).
// MatchPage measures its body (useBoardSide) and sets --board-side, which Games.css gives the board's column and the
// board; the 3D board re-measures its canvas from there, and the flat board's pieces follow its squares.
// Why: the owner, 2026-12-04: "on the computer it's fairly small. We really need to have the 3D chessboard have the
// ability to pop out or be resized, or maybe just be a little bigger" (this, and FULL SCREEN on the board).
// How to tell it works: board-size.test.ts; e2e/games.mjs step 9 (1440 x 900 and 1920 x 1080: the board and both
// player lines on screen with nothing scrolled; 344 and 390 unchanged).
// What makes it stale: the match page's column (what sits above or below the board: AROUND_BOARD), the 1100 px
// breakpoint (Games.css), the moves column's least width.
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
/**
 * The height in the board's column that must fit with it: the top player line (32) and its gap (8), the board's tools
 * (36) and gap (8), the flat board's frame (7 above, 7 below), the gap and the bottom player line (8 + 32), and 8 to
 * spare, so the bottom line isn't flush with the window's edge.
 */
export const AROUND_BOARD = 32 + 8 + 36 + 8 + 14 + 8 + 32 + 8;

export interface BoardSpace {
  /** The window's width (decides wide or not, as the CSS breakpoint does). */
  windowWidth: number;
  /** The match body's inner width (inside its padding and scrollbar gutter). */
  width: number;
  /** The match body's visible height below its top padding. */
  height: number;
}

/** The board's side in px on a wide screen, or undefined (1100 px and down: the CSS's own sizes). */
export function boardSide({ windowWidth, width, height }: BoardSpace): number | undefined {
  if (!(windowWidth >= WIDE_FROM) || !(width > 0) || !(height > 0)) return undefined;
  const byWidth = width - COLUMN_GAP - MOVES_MIN;
  const byHeight = height - AROUND_BOARD;
  return Math.floor(Math.max(BOARD_FLOOR, Math.min(byWidth, byHeight, BOARD_CAP)));
}

/**
 * The match body's ref and the board's side for it, kept current as the window changes (a ResizeObserver on the body;
 * its scrollbar gutter is stable, so a board that grows never changes the width it was measured from).
 */
export function useBoardSide(): [(el: HTMLElement | null) => void, number | undefined] {
  const [side, setSide] = useState<number>();
  const ro = useRef<ResizeObserver>();
  const ref = useCallback((el: HTMLElement | null) => {
    ro.current?.disconnect();
    ro.current = undefined;
    if (!el || typeof ResizeObserver !== "function") return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const px = (v: string) => parseFloat(v) || 0;
      setSide(boardSide({
        windowWidth: window.innerWidth,
        width: el.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight),
        height: el.clientHeight - px(cs.paddingTop),
      }));
    };
    ro.current = new ResizeObserver(measure);
    ro.current.observe(el);
  }, []);
  useEffect(() => () => ro.current?.disconnect(), []);
  return [ref, side];
}

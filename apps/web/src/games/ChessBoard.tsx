// What: SPACES-SPEC G2 (4b.5), the chess board on a match page: the 3D voxel board (games/board3d.ts, loaded by import()
// only here) or the flat pixel board, "3D | FLAT" one tap apart and remembered per device (view-pref.ts); the flat board
// whenever this browser can't start WebGL 2. Moving is tap the piece, then the square, on either board (in 3D the tap is
// raycast to a square); the legal targets show (dots, captures outlined); on a coarse pointer the move then waits for
// the CONFIRM bar (`Move knight to f3? CONFIRM · UNDO`), because a 41 px square at 344 is under the house's 44 px and a
// correspondence move can't be taken back; a promotion always asks which piece. The last move is outlined; the king in
// check gets a border (the page says CHECK in words). The board is also a grid of 64 buttons for a screen reader and the
// keyboard (`e4, white pawn`; arrow keys move, Enter taps): it IS the flat board, and under the 3D board it is there but
// visually hidden, its focused square outlined in the 3D view. The typed-move box lives on the match page.
// FULL SCREEN (2026-12-04, the owner: "the ability to pop out or be resized"): the board with its tools fills the screen
// (the Fullscreen API on this box, games/fullscreen.ts); Escape or the button again leaves; the 3D board re-measures its
// canvas and draws sharp at the new size. Not drawn where the browser can't (iPhone Safari), nor on a phone's width,
// where a full-screen board is no bigger (Games.css).
// Changed 2026-12-04 (Jason, TG 37198 round): the tool row takes the page's own control at its end (`aside`: the match
// page's MAKE PUBLIC / MAKE PRIVATE), outside the "Board view" group and hidden in FULL SCREEN.
// Why: the owner approved the 3D look (TG 37052) with the flat board one tap away; tap-tap-confirm and the grid are the
// spec's way for touch, keyboard and screen readers.
// How to tell it works: e2e/games.mjs (3D draws and a tap moves; FLAT is one tap and sticks; coarse-pointer CONFIRM;
// FULL SCREEN at 1440); games/move-input.test.ts, board-math.test.ts and fullscreen.test.ts for the rules under it.
// What makes it stale: G4's clocks (a running clock beside the board), an earnable set (the `set` prop), hangman's board.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Move } from "chess.js";
import { webgl2Available } from "../model/rules";
import type { Board3D } from "./board3d";
import { isLightSquare, squaresInOrder, stepSquare } from "./board-math";
import { checkSquare, lastMoveOf, piecesOf, squareWords } from "./chess-view";
import { confirmWords, movesBetween, promotionWord, targetsFrom } from "./move-input";
import { CLASSIC_SET, type PieceSet, type Side } from "./pieces";
import { PieceSprite } from "./PieceSprite";
import { browserStore, readBoardMode, writeBoardMode, type BoardMode } from "./view-pref";
import { enterFullscreen, exitFullscreen, fullscreenAvailable, fullscreenElement, onFullscreenChange } from "./fullscreen";

/** What the board tells the browser check (and nothing in the app reads). */
export interface ChessBoardHook {
  mode: BoardMode;
  view3d: View3D;
  screenPoint(square: string): { x: number; y: number } | undefined;
  stats(): ReturnType<Board3D["stats"]> | undefined;
}
declare global { interface Window { __commonsChess?: ChessBoardHook } }

type View3D = "off" | "starting" | "ready" | "none" | "lost";

export interface ChessBoardProps {
  fen: string;
  moves: readonly string[];
  check: boolean;
  bottom: Side;
  /** The side I move for, only while it's my move in a match being played; otherwise the board only shows. */
  moveAs?: Side;
  /** Send a move (SAN); true when the server took it. */
  onMove: (san: string) => Promise<boolean>;
  set?: PieceSet;
  /**
   * The page's own control at the end of the tool row, outside the "Board view" group (2026-12-04: the match page's
   * MAKE PUBLIC / MAKE PRIVATE, so it is on screen beside the bigger board). Not shown in FULL SCREEN (Games.css).
   */
  aside?: ReactNode;
}

function useMedia(query: string): boolean {
  const q = typeof window !== "undefined" && window.matchMedia ? window.matchMedia(query) : undefined;
  const [v, setV] = useState(() => !!q?.matches);
  useEffect(() => {
    if (!q) return;
    const on = () => setV(q.matches);
    q.addEventListener?.("change", on);
    return () => q.removeEventListener?.("change", on);
  }, [q]);
  return v;
}

export function ChessBoard({ fen, moves, check, bottom, moveAs, onMove, set = CLASSIC_SET, aside }: ChessBoardProps) {
  const webgl = useMemo(() => (typeof document === "undefined" ? false : webgl2Available()), []);
  const [mode, setMode] = useState<BoardMode>(() => readBoardMode(browserStore(), webgl));
  const reduced = useMedia("(prefers-reduced-motion: reduce)");
  const coarse = useMedia("(pointer: coarse)");
  const [view3d, setView3d] = useState<View3D>("off");
  const [viewKey, setViewKey] = useState(0);
  const [autoTurn, setAutoTurn] = useState(false);
  const [top, setTop] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [pending, setPending] = useState<Move[]>();
  const [sending, setSending] = useState(false);
  const [cursor, setCursor] = useState("e2");
  const [gridFocus, setGridFocus] = useState(false);
  const [pieceSize, setPieceSize] = useState(32);

  const pieces = useMemo(() => piecesOf(fen), [fen]);
  const movesKey = moves.join(" ");
  const last = useMemo(() => lastMoveOf(moves), [movesKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const checkSq = checkSquare(fen, check);
  const targets = useMemo(() => (selected && moveAs ? targetsFrom(fen, selected) : []), [fen, selected, moveAs]);
  const order = useMemo(() => squaresInOrder(bottom), [bottom]);

  // A new position, or the move passing to the other side, clears a half-made move.
  useEffect(() => { setSelected(undefined); setPending(undefined); }, [fen, moveAs]);
  useEffect(() => { if (last) setCursor(last.to); }, [last?.to]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = useCallback(async (san: string) => {
    setSending(true);
    try {
      await onMove(san);
    } finally {
      setSending(false);
      setSelected(undefined);
      setPending(undefined);
    }
  }, [onMove]);

  /** A tap on a square (either board, or Enter on the grid). */
  const tap = useCallback((sq: string) => {
    if (!moveAs || sending || pending) return;
    if (selected && targets.includes(sq)) {
      const ms = movesBetween(fen, selected, sq);
      if (!ms.length) return;
      if (ms.length > 1 || coarse) setPending(ms);
      else void send(ms[0].san);
      return;
    }
    const p = pieces[sq];
    if (p && p.side === moveAs && sq !== selected && targetsFrom(fen, sq).length) { setSelected(sq); return; }
    setSelected(undefined);
  }, [moveAs, sending, pending, selected, targets, fen, coarse, send, pieces]);
  const tapRef = useRef(tap);
  tapRef.current = tap;

  function choose(m: BoardMode) {
    if (m === "3d" && !webgl) return;
    setMode(m);
    writeBoardMode(browserStore(), m);
  }
  const show3d = mode === "3d" && webgl && view3d !== "none";

  // ---------------------------------------------------------------- the 3D board
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const board = useRef<Board3D>();
  useEffect(() => {
    if (!show3d) { setView3d((v) => (v === "none" ? v : "off")); return; }
    const canvas = canvasRef.current;
    if (!canvas) return;
    let gone = false;
    setView3d("starting");
    import("./board3d").then(({ createBoard3D }) => {
      if (gone) return;
      try {
        board.current = createBoard3D(canvas, {
          set, reducedMotion: reduced,
          onPick: (sq) => tapRef.current(sq),
          onContextLost: () => setView3d("lost"),
          onAutoTurn: setAutoTurn,
        });
        setAutoTurn(board.current.autoTurning());
        setTop(false);
        setView3d("ready");
      } catch {
        setView3d("none"); // WebGL wouldn't start after all: the flat board, this page only
      }
    }, () => { if (!gone) setView3d("none"); });
    return () => {
      gone = true;
      board.current?.dispose();
      board.current = undefined;
    };
  }, [show3d, viewKey, reduced, set]);

  useEffect(() => {
    board.current?.show({
      pieces, bottom, lastMove: last, selected, targets, check: checkSq, cursor: gridFocus ? cursor : undefined,
    });
  }, [view3d, pieces, bottom, last, selected, targets, checkSq, cursor, gridFocus]);

  useEffect(() => {
    window.__commonsChess = {
      mode: show3d ? "3d" : "flat",
      view3d,
      screenPoint: (sq) => board.current?.screenPoint(sq),
      stats: () => board.current?.stats(),
    };
    return () => { delete window.__commonsChess; };
  }, [show3d, view3d]);

  // ---------------------------------------------------------------- FULL SCREEN
  const boxRef = useRef<HTMLDivElement>(null);
  const canFull = useMemo(() => fullscreenAvailable(), []);
  const [full, setFull] = useState(false);
  useEffect(() => onFullscreenChange(document, () => {
    setFull(!!boxRef.current && fullscreenElement() === boxRef.current);
    board.current?.resize(); // its ResizeObserver will too; this one doesn't wait for it
  }), []);
  // (Leaving the page while full screen needs nothing here: a full-screen element taken out of the page leaves it.)
  function toggleFull() {
    if (full) void exitFullscreen();
    else if (boxRef.current) void enterFullscreen(boxRef.current);
  }

  // ---------------------------------------------------------------- the grid (flat board, or the 3D board's text twin)
  const gridRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = gridRef.current;
    if (!el || show3d || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(() => {
      const sq = el.clientWidth / 8;
      setPieceSize(16 * Math.max(1, Math.floor((sq * 0.86) / 16)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [show3d]);

  function onGridKey(e: KeyboardEvent) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown" && e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = stepSquare(cursor, e.key, bottom);
    setCursor(next);
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-square="${next}"]`)?.focus();
  }

  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (pending) confirmRef.current?.focus(); }, [pending]);

  const grid = (
    <div
      ref={gridRef}
      className={show3d ? "board-sr" : "flat-board"}
      role="grid"
      aria-label={`Chess board, ${bottom} at the bottom${moveAs ? ". Your move: pick a piece, then a square" : ""}`}
      onKeyDown={onGridKey}
      onFocus={() => setGridFocus(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setGridFocus(false); }}
    >
      {[0, 1, 2, 3, 4, 5, 6, 7].map((r) => (
        <div role="row" className="fb-row" key={r}>
          {order.slice(r * 8, r * 8 + 8).map((sq, c) => {
            const p = pieces[sq];
            const isTarget = targets.includes(sq);
            const isLast = last && (last.from === sq || last.to === sq);
            const words = [
              squareWords(sq, p),
              sq === selected ? "selected" : "",
              isTarget ? (p ? "you can take it" : "you can move here") : "",
              isLast ? "last move" : "",
              sq === checkSq ? "in check" : "",
            ].filter(Boolean).join(", ");
            const cls = ["fb-sq", isLightSquare(sq) ? "light" : "dark", isLast ? "last" : "", sq === selected ? "sel" : "",
              isTarget ? (p ? "target take" : "target") : "", sq === checkSq ? "check" : ""].filter(Boolean).join(" ");
            return (
              <div role="gridcell" className="fb-cell" key={sq}>
                <button
                  type="button"
                  className={cls}
                  data-square={sq}
                  tabIndex={sq === cursor ? 0 : -1}
                  aria-label={words}
                  onFocus={() => setCursor(sq)}
                  onClick={() => tap(sq)}
                >
                  {!show3d && p && <PieceSprite kind={p.kind} side={p.side} set={set} size={pieceSize} />}
                  {!show3d && c === 0 && <span className="fb-rank pix" aria-hidden="true">{sq[1]}</span>}
                  {!show3d && r === 7 && <span className="fb-file pix" aria-hidden="true">{sq[0]}</span>}
                </button>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );

  return (
    <div ref={boxRef} className={`chess-board${show3d ? " is-3d" : " is-flat"}${full ? " is-full" : ""}`} data-mode={show3d ? "3d" : "flat"}>
      <div className="board-tools">
        <span className="board-view" role="group" aria-label="Board view">
          <span className="seg">
            <button type="button" className="pix" aria-pressed={show3d} disabled={!webgl} onClick={() => choose("3d")}
              title={webgl ? "The board in 3D: drag to turn it, pinch or scroll to zoom" : "This device can't draw 3D here"}>3D</button>
            <button type="button" className="pix" aria-pressed={!show3d} onClick={() => choose("flat")} title="The flat pixel board">FLAT</button>
          </span>
          {show3d && view3d === "ready" && !reduced && (
            <button type="button" className="pix tool" aria-pressed={autoTurn} onClick={() => board.current?.setAutoTurn(!autoTurn)}>SLOW TURN</button>
          )}
          {show3d && view3d === "ready" && (
            <button type="button" className="pix tool" aria-pressed={top} onClick={() => { const t = !top; setTop(t); board.current?.view(t ? "top" : "player"); }}>FROM ABOVE</button>
          )}
          {canFull && (
            <button type="button" className="pix tool fs-btn" aria-pressed={full} onClick={toggleFull}
              title={full ? "Leave full screen (Esc)" : "The board fills the screen (Esc leaves)"}>FULL SCREEN</button>
          )}
        </span>
        {aside && <span className="board-aside">{aside}</span>}
      </div>
      {!webgl && <p className="muted small board-note">This device can't draw 3D here, so the board is flat.</p>}
      {mode === "3d" && webgl && view3d === "none" && <p className="muted small board-note">The 3D board wouldn't start here, so it's flat for now.</p>}
      {show3d ? (
        <div className="board3d">
          <canvas ref={canvasRef} className="board3d-canvas" aria-hidden="true" key={viewKey} />
          {view3d === "starting" && <p className="board3d-wait pix">SETTING UP THE BOARD…</p>}
          {view3d === "lost" && (
            <button type="button" className="board3d-lost pix" onClick={() => setViewKey((k) => k + 1)}>THE 3D VIEW STOPPED. TAP TO DRAW AGAIN</button>
          )}
          {grid}
        </div>
      ) : grid}
      {pending && (
        <div className="confirm-bar" role="group" aria-label="Confirm your move">
          {pending.length === 1 ? (
            <>
              <span className="confirm-q">{confirmWords(pending[0])}</span>
              <button ref={confirmRef} type="button" className="btn pix" disabled={sending} onClick={() => void send(pending[0].san)}>CONFIRM</button>
              <button type="button" className="btn btn-ghost pix" disabled={sending} onClick={() => { setPending(undefined); setSelected(undefined); }}>UNDO</button>
            </>
          ) : (
            <>
              <span className="confirm-q">Promote the pawn on {pending[0].to} to:</span>
              {pending.map((m, i) => (
                <button key={m.san} ref={i === 0 ? confirmRef : undefined} type="button" className="btn pix" disabled={sending} onClick={() => void send(m.san)}>
                  {promotionWord(m.promotion)}
                </button>
              ))}
              <button type="button" className="btn btn-ghost pix" disabled={sending} onClick={() => { setPending(undefined); setSelected(undefined); }}>UNDO</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

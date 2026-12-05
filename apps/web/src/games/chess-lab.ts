// What: the chess pieces' picture page (2026-12-05): the REAL 3D board (board3d.ts) on its own page, drawing the set
// (Lamplight, games/pieces.ts) or one of the other candidates (pieces-candidates.ts) in a lineup, the opening or a Ruy
// Lopez middle game, at the board's default camera, at a given size; and (pos=flat) the REAL flat board (ChessBoard in
// FLAT) at 328 px, the phone's 41 px squares, with every sprite on both colours of square at 41 px and at the captured
// strip's 16 px. Served by `vite` from apps/web as /e2e/chess-lab.html?set=C|A|B&pos=lineup|opening|ruy|flat&side=<px>
// &motion=0|1; never part of the app's build (nothing in the app imports it; vite.config.ts builds index.html and
// avatar.html only).
// Why: the owner picks and checks pieces from pictures drawn by the boards the site really uses.
// How to tell it works: e2e/chess-candidates.mjs loads it, waits for window.__lab.ready and screenshots it, and reads
// window.__lab.geometry() and, with motion=1, window.__lab.frames() (each drawn frame's time, the GPU waited for).
// What makes it stale: ship (the page can go once nobody needs pictures of a switch), board3d.ts's options.
import { Chess } from "chess.js";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { createBoard3D, type Board3D } from "./board3d";
import { ChessBoard } from "./ChessBoard";
import { lastMoveOf, piecesOf, type Position } from "./chess-view";
import { PIECE_KINDS, type PieceKind, type Side } from "./pieces";
import { CANDIDATE_BY_ID } from "./pieces-candidates";
import { PieceSprite } from "./PieceSprite";
import { BOARD_MODE_KEY } from "./view-pref";
import { buildModel, geometryOf } from "./voxels";

declare global {
  interface Window {
    __lab?: {
      ready: boolean;
      error?: string;
      geometry(): { cubes: number; triangles: number; mergedTriangles: number };
      frames(): { draw: number[]; total: number[] };
      board?: Board3D;
    };
  }
}

const q = new URLSearchParams(location.search);
const setId = q.get("set") ?? "C";
const posName = q.get("pos") ?? "opening";
const side = Number(q.get("side") ?? 680);
const motion = q.get("motion") === "1";
const caption = q.get("caption") ?? "";

/** The Closed Ruy Lopez seven moves in: 1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6 5.O-O Be7 6.Re1 b5 7.Bb3 d6. */
export const RUY_LOPEZ = ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O", "Be7", "Re1", "b5", "Bb3", "d6"];
/** The lineup, shortest to tallest: White on the third rank, Black on the sixth (clear of White's shadows). */
const LINEUP_ORDER: PieceKind[] = ["P", "N", "B", "R", "Q", "K"];

function position(): { pieces: Position; lastMove?: { from: string; to: string } } {
  if (posName === "lineup") {
    const pieces: Position = {};
    LINEUP_ORDER.forEach((kind, i) => {
      const file = "bcdefg"[i];
      pieces[`${file}3`] = { kind, side: "white" };
      pieces[`${file}6`] = { kind, side: "black" };
    });
    return { pieces };
  }
  if (posName === "ruy") {
    const c = new Chess();
    for (const m of RUY_LOPEZ) c.move(m);
    const last = lastMoveOf(RUY_LOPEZ);
    return { pieces: piecesOf(c.fen()), lastMove: last && { from: last.from, to: last.to } };
  }
  return { pieces: piecesOf(new Chess().fen()) };
}

const draws: number[] = [];
const totals: number[] = [];
const done = () => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => { window.__lab!.ready = true; })));

function addCaption(wrap: HTMLElement) {
  if (!caption) return;
  const cap = document.createElement("p");
  cap.className = "cap";
  cap.textContent = caption;
  wrap.append(cap);
}

/** The flat board as the phone shows it (328 px: 41 px squares), then every sprite on both square colours. */
async function startFlat() {
  // The app's own styles, for the flat board only (the 3D pictures keep the page's plain frame).
  await Promise.all([import("@fontsource/press-start-2p/400.css"), import("../styles.css"), import("./Games.css")]);
  try { localStorage.setItem(BOARD_MODE_KEY, "flat"); } catch { /* storage blocked: the page still says FLAT below */ }
  document.body.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "lab flat-lab";
  addCaption(wrap);
  const boardBox = document.createElement("div");
  boardBox.style.width = "328px";
  wrap.append(boardBox);
  const grid = document.createElement("div");
  grid.className = "sprite-grid";
  wrap.append(grid);
  document.body.append(wrap);
  const fen = new Chess().fen();
  createRoot(boardBox).render(createElement(ChessBoard, { fen, moves: [], check: false, bottom: "white", onMove: async () => false }));
  const kinds: PieceKind[] = ["K", "Q", "R", "B", "N", "P"];
  const rows: { side: Side; startLight: boolean }[] = [
    { side: "white", startLight: true }, { side: "white", startLight: false },
    { side: "black", startLight: true }, { side: "black", startLight: false },
  ];
  const cells = rows.flatMap((r) => kinds.map((kind, i) => ({ ...r, kind, light: (i % 2 === 0) === r.startLight })));
  const small = (["white", "black"] as Side[]).flatMap((s) => kinds.map((kind) => ({ side: s, kind })));
  createRoot(grid).render(createElement("div", null,
    createElement("div", { className: "sq41" }, cells.map((c, i) => createElement("div", {
      key: i, className: `fb-sq ${c.light ? "light" : "dark"}`, style: { width: 41, height: 41 },
    }, createElement(PieceSprite, { kind: c.kind, side: c.side, size: 32 })))),
    createElement("p", { className: "cap" }, "and at 16 px, as the captured strip shows them:"),
    createElement("div", { className: "sq16" }, small.map((c, i) => createElement(PieceSprite, { key: i, kind: c.kind, side: c.side, size: 16 }))),
  ));
  done();
}

function start3d() {
  document.body.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "lab";
  const box = document.createElement("div");
  box.className = "box";
  box.style.width = `${side}px`;
  box.style.height = `${side}px`;
  const canvas = document.createElement("canvas");
  box.append(canvas);
  if (caption && q.get("capin") === "1") {
    // The label sits inside the board, at the top left of the band the lineup's picture is cut to.
    const cap = document.createElement("p");
    cap.className = "cap cap-in";
    cap.textContent = caption;
    Object.assign(cap.style, { left: `${0.12 * side + 10}px`, top: `${0.235 * side + 8}px` });
    box.append(cap);
  } else addCaption(wrap);
  wrap.append(box);
  document.body.append(wrap);

  const found = CANDIDATE_BY_ID[setId];
  if (!found) throw new Error(`no set ${setId}`);
  // knight=<degrees>: try a knight's turn toward the board's middle other than the set's own.
  const set = q.has("knight") ? { ...found, knightAngle: Number(q.get("knight")) } : found;

  // Each drawn frame timed, the GPU waited for (a 1 px read), when motion=1 (the slow turn draws up to 30 a second).
  if (motion) {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((t) => {
      const before = board?.stats().frames ?? 0;
      const s = performance.now();
      cb(t);
      const mid = performance.now();
      if ((board?.stats().frames ?? 0) > before) {
        const gl = canvas.getContext("webgl2");
        gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        draws.push(mid - s);
        totals.push(performance.now() - s);
      }
    });
  }

  let board: Board3D | undefined;
  board = createBoard3D(canvas, {
    set,
    reducedMotion: !motion,
    onPick: () => {},
    onContextLost: () => { window.__lab!.error = "context lost"; },
  });
  const { pieces, lastMove } = position();
  board.show({ pieces, bottom: "white", lastMove });

  const perKind = new Map<string, { cubes: number; triangles: number; mergedTriangles: number }>();
  for (const k of PIECE_KINDS) perKind.set(k, geometryOf(buildModel(k, set.models[k])));
  window.__lab = {
    ready: false,
    board,
    geometry() {
      let cubes = 0, triangles = 0, mergedTriangles = 0;
      for (const p of Object.values(pieces)) {
        const g = perKind.get(p.kind)!;
        cubes += g.cubes; triangles += g.triangles; mergedTriangles += g.mergedTriangles;
      }
      return { cubes, triangles, mergedTriangles };
    },
    frames: () => ({ draw: draws.slice(), total: totals.slice() }),
  };
  done();
}

try {
  window.__lab = { ready: false, geometry: () => ({ cubes: 0, triangles: 0, mergedTriangles: 0 }), frames: () => ({ draw: [], total: [] }) };
  if (posName === "flat") void startFlat().catch((e) => { window.__lab = { ...window.__lab!, ready: true, error: String(e) }; });
  else start3d();
} catch (e) {
  window.__lab = { ready: true, error: String(e), geometry: () => ({ cubes: 0, triangles: 0, mergedTriangles: 0 }), frames: () => ({ draw: [], total: [] }) };
}

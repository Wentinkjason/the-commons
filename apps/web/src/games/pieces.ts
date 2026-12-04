// What: SPACES-SPEC G2, the chess piece set as DATA: the six 16x16 pixel sprites (K Q R B N P) drawn as text maps, the
// two sides' palettes for the flat board (cream and walnut in the site palette, the amber accent on the king's cross,
// the queen's and bishop's jewel and the knight's eye), the 3D colours, and the voxel rules the 3D board's lathe reads
// (which rows are cut out flat instead of spun, which rows are notched). Plus the board's own colours.
// Why: the owner approved this look (TG 37036 "attractive... keeps with the motif"; TG 37052 "that's dead sexy" for the
// 3D board) and wants earnable sets later (TG 37054): a new set is a new entry in PIECE_SETS, never new code. The maps
// are copied from the research folder's `art/chess-pieces/draw.py` (draft 2, the one Jason saw) and the voxel rules
// from `art/chess-pieces/chess3d.html`; from G2 on this file is the source of truth (that README says so).
// How to tell it works: games/pieces.test.ts (every map 16 x 16, every letter in the palette); the flat board and the
// 3D board draw from nothing else (games/FlatBoard.tsx, games/voxels.ts).
// What makes it stale: an earnable set (add one entry), the knight and rook getting more shape (PLAN: "Knights and rooks
// still want more shape"), or the site palette changing (styles.css --navy, --cream, --accent, --photo-a/b).

export type PieceKind = "K" | "Q" | "R" | "B" | "N" | "P";
export type Side = "white" | "black";
/** A sprite letter: o outline, b body, h highlight, s shade, a amber accent, d the soft shadow under the base. */
export type Tone = "o" | "b" | "h" | "s" | "a" | "d";
export const PIECE_KINDS: readonly PieceKind[] = ["K", "Q", "R", "B", "N", "P"];
export const PIECE_NAMES: Record<PieceKind, string> = { K: "king", Q: "queen", R: "rook", B: "bishop", N: "knight", P: "pawn" };

/** Rules the voxel lathe reads (games/voxels.ts): rows cut out flat and how thick, rows with notches. */
export interface VoxelRules {
  /** Rows (inclusive) drawn as a flat cut-out instead of spun: the knight's head, the king's cross. */
  flat: Partial<Record<PieceKind, { from: number; to: number; layers: number; narrowLayers?: number; narrowColMax?: number; narrowRowMax?: number }>>;
  /** Rows whose outer ring is cut into `n` notches: the rook's battlements, the queen's crown points. */
  notch: Partial<Record<PieceKind, { rows: readonly number[]; n: number }>>;
}

export interface PieceSet {
  id: string;
  name: string;
  sprites: Record<PieceKind, readonly string[]>;
  /** Flat board colours per side and letter (CSS colours; `d` carries its own alpha). */
  flat: Record<Side, Record<Tone, string>>;
  /** 3D colours per side: the body and the accent (hex numbers for three). */
  solid: Record<Side, { body: number; accent: number }>;
  voxel: VoxelRules;
}

/** Draft 2 of draw.py, verbatim (rows 0-15; row 15 is the shadow, which the 3D board leaves to its lamp). */
const CLASSIC_SPRITES: Record<PieceKind, readonly string[]> = {
  P: ["................",
      "................",
      "................",
      "......oooo......",
      ".....obhbbo.....",
      ".....obbbso.....",
      "......obso......",
      ".....oobboo.....",
      "......obso......",
      "......obso......",
      ".....obbbso.....",
      "....obbbbbso....",
      "...obbbbbbbso...",
      "..obhbbbbbbbso..",
      "..oooooooooooo..",
      "...dddddddddd..."],
  R: ["................",
      "................",
      "..ooo.oooo.ooo..",
      "..obo.obbo.oso..",
      "..obbobbbbobso..",
      "...obbbbbbbso...",
      "....obhbbbso....",
      "....obhbbbso....",
      "....obhbbbso....",
      "....obhbbbso....",
      "....obhbbbso....",
      "...obbbbbbbso...",
      "...obbbbbbbso...",
      "..obhbbbbbbbso..",
      "..oooooooooooo..",
      "...dddddddddd..."],
  N: ["................",
      "......oooo......",
      ".....obbbbo.....",
      "....obhbbbbo....",
      "...obbbabbbso...",
      "..obbbbbbbbso...",
      ".obbbbbbbbbso...",
      ".oooobbbbbbso...",
      ".....obbbbbso...",
      ".....obbbbso....",
      "....obbbbbso....",
      "....obbbbbso....",
      "...obbbbbbbso...",
      "..obhbbbbbbbso..",
      "..oooooooooooo..",
      "...dddddddddd..."],
  B: ["................",
      ".......oo.......",
      "......oaao......",
      ".......oo.......",
      "......obbo......",
      ".....obbbbo.....",
      "....obbbobso....",
      "....obhobbso....",
      "....obbbbbso....",
      ".....obbbso.....",
      "......obso......",
      ".....obbbso.....",
      "...obbbbbbbso...",
      "..obhbbbbbbbso..",
      "..oooooooooooo..",
      "...dddddddddd..."],
  Q: ["................",
      "...o...oo...o...",
      "...oo.oaao.oo...",
      "...obobbbbobo...",
      "...obbbbbbbso...",
      "....obhbbbso....",
      ".....obbbso.....",
      ".....obhbso.....",
      "......obso......",
      "......obso......",
      ".....obbbso.....",
      "....obbbbbso....",
      "...obbbbbbbso...",
      "..obhbbbbbbbso..",
      "..oooooooooooo..",
      "...dddddddddd..."],
  K: ["......oaao......",
      ".....oaaaao.....",
      "......oaao......",
      "....oooooooo....",
      "....obhbbbso....",
      "...obbbbbbbso...",
      "....obbbbbso....",
      ".....obbbso.....",
      "......obso......",
      "......obso......",
      ".....obbbso.....",
      "....obbbbbso....",
      "...obbbbbbbso...",
      "..obhbbbbbbbso..",
      "..oooooooooooo..",
      "...dddddddddd..."],
};

/** The set every match uses today (cream for White, walnut for Black). */
export const CLASSIC_SET: PieceSet = {
  id: "classic",
  name: "Cream and walnut",
  sprites: CLASSIC_SPRITES,
  flat: {
    white: { o: "#14183a", b: "#f3e9d2", h: "#fffaf0", s: "#cdb791", a: "#f2a541", d: "#14183a6e" },
    black: { o: "#0d0f24", b: "#5f3a22", h: "#9a6338", s: "#3d2414", a: "#f2a541", d: "#14183a6e" },
  },
  solid: {
    white: { body: 0xf3e9d2, accent: 0xf2a541 },
    black: { body: 0x6a4127, accent: 0xf2a541 },
  },
  voxel: {
    // chess3d.html FLAT and the knight's depth: thick at the neck (5 layers), 3 at the muzzle and the ears.
    flat: { N: { from: 0, to: 8, layers: 5, narrowLayers: 3, narrowColMax: 4, narrowRowMax: 1 }, K: { from: 0, to: 2, layers: 2 } },
    notch: { R: { rows: [2, 3], n: 4 }, Q: { rows: [1, 2], n: 8 } },
  },
};

/** Every set by id (earnable sets join here: TG 37054). */
export const PIECE_SETS: Readonly<Record<string, PieceSet>> = { classic: CLASSIC_SET };

/** The board: wood squares on a navy frame (styles.css --photo-b / --photo-a, --navy, --line, --panel). */
export const BOARD_COLOURS = {
  light: "#c9a27e",
  dark: "#8a6d55",
  frame: "#14183a",
  line: "#3b4489",
  /** The 3D frame and the table under it (chess3d.html). */
  frame3d: 0x232a5e,
  table3d: 0x24160e,
  light3d: 0xc9a27e,
  dark3d: 0x8a6d55,
} as const;

/** One SVG path per tone for a sprite (1 x 1 cells, so a viewBox of 0 0 16 16 draws it), skipping `.`. */
export function spritePaths(rows: readonly string[]): Partial<Record<Tone, string>> {
  const out: Partial<Record<Tone, string[]>> = {};
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const c = row[x] as Tone | ".";
      if (c === ".") continue;
      (out[c] ??= []).push(`M${x} ${y}h1v1h-1z`);
    }
  });
  const joined: Partial<Record<Tone, string>> = {};
  for (const [k, v] of Object.entries(out)) joined[k as Tone] = v!.join("");
  return joined;
}

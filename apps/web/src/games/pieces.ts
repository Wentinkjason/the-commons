// What: SPACES-SPEC G2, the chess piece set as DATA: since 2026-12-05 "Lamplight" (the owner's pick of three, Telegram
// 14:49 "Yah thats better"): slender turned pieces in vellum (White) and ink-navy (Black), raised gilt bands like a
// book's spine, and lamplight inside: the rook's tower windows, the bishop's slit and the king's cross glow amber; the
// queen's orb is plain amber, so the king's cross is the one lit thing on the two royal pieces. Two halves:
//   the 3D models (`models`): each piece a side view, top row first, 16 columns, spun round its axis like a lathe, with
//     carved rows (the knight's head with ears and a crest, the cross), battlements, the bishop's slit and windows;
//     games/voxels.ts builds the cubes and the merged mesh the 3D board draws (board3d.ts);
//   the flat board's 16 x 16 sprites (`sprites`), drawn from those side views, and their colours (`flat`).
// Plus the board's own colours and the sprite-to-SVG helper the flat board uses (PieceSprite.tsx).
// Why: the owner, 2026-12-05: "need to redesign the chess pieces as well there a bit boring", "yah it just a human side
// change": the MCP text board, the API and the rules are untouched. Earnable sets later (TG 37054) stay data: a new
// set is a new entry in PIECE_SETS, never new code. The other two candidates (A Tournament, B Storybook) are 3D data in
// games/pieces-candidates.ts, kept for the picture page; nothing in the app imports them.
// How to tell it works: games/pieces.test.ts (sprites 16 x 16, every letter coloured on both sides, the twelve sprites
// tellable apart, the models well formed and in Staunton order); games/voxels.test.ts (the cubes and the merged mesh);
// e2e/games.mjs (both boards in a match); e2e/chess-candidates.mjs --flat (the twelve on 41 px squares).
// What makes it stale: an earnable set (add one entry), the owner switching to A or B before ship (their models move
// here and need flat sprites), the site palette changing (styles.css --navy, --cream, --accent, --photo-a/b).

export type PieceKind = "K" | "Q" | "R" | "B" | "N" | "P";
export type Side = "white" | "black";
export const PIECE_KINDS: readonly PieceKind[] = ["K", "Q", "R", "B", "N", "P"];
export const PIECE_NAMES: Record<PieceKind, string> = { K: "king", Q: "queen", R: "rook", B: "bishop", N: "knight", P: "pawn" };

/**
 * A flat sprite letter: o outline, b body, h highlight, s shade, t gilt trim, a amber, g lamplight, k dark, d the soft
 * shadow under the base.
 */
export type Tone = "o" | "b" | "h" | "s" | "t" | "a" | "g" | "k" | "d";
export const TONES: readonly Tone[] = ["o", "b", "h", "s", "t", "a", "g", "k", "d"];
/** A 3D model letter: b body, t trim, a amber, k dark (a cup's floor, a door), w light (an eye's white), g lamplight. */
export type ModelTone = "b" | "t" | "a" | "k" | "w" | "g";
export const MODEL_TONES: readonly ModelTone[] = ["b", "t", "a", "k", "w", "g"];
export type Face = "+z" | "-z" | "+x" | "-x";

/** One piece in 3D, as games/voxels.ts buildModel reads it. */
export interface PieceModel {
  /** The side view, top row first, 16 columns (x = column - 7.5). Spun unless carved. */
  rows: readonly string[];
  /**
   * Rows `from`..`to` cut out instead of spun: the side view through the depth, where `front` (one 16-column row of z
   * per carved row; z = column - 7.5) and `top` (16 rows of z by 16 columns of x, when given) also have a cube. Where
   * the front view says `b`, the side view's trim is body there (so a mane is a crest only as wide as the front view's
   * `t`). The knight's muzzle points to -x (column 0); the board turns it to face the opponent.
   */
  carve?: { from: number; to: number; front: readonly string[]; top?: readonly string[] };
  /**
   * Battlements and crown points: in rows `from`..`to`, cubes farther than `minR` from the axis are cut. `axes`: gaps
   * `gap` cubes wide along the x and z axes (four square merlons on the diagonals); `wedges`: `n` teeth round the ring,
   * `keep` of each turn left standing.
   */
  notch?: readonly (
    | { from: number; to: number; minR: number; style: "axes"; gap: number }
    | { from: number; to: number; minR: number; style: "wedges"; n: number; keep: number; phase?: number }
  )[];
  /**
   * A line in the side view, (column, row) to (column, row), `width` wide, through the whole depth: cut out, its walls
   * (the cubes within a cube of the cut) painted `wall`; or, with `tone`, painted instead of cut (a lit slit).
   */
  slot?: readonly { a: readonly [number, number]; b: readonly [number, number]; width: number; tone?: ModelTone; wall?: ModelTone }[];
  /** Windows and doors: rows `from`..`to`, |x| (or |z|) <= `half`, on each face's outermost cube, sunk `recess`, painted. */
  paint?: readonly { from: number; to: number; half: number; tone: ModelTone; faces: readonly Face[]; recess: number }[];
}

/** The 3D half of a set: what the 3D board draws (board3d.ts). */
export interface SolidSet {
  id: string;
  name: string;
  models: Record<PieceKind, PieceModel>;
  /** 3D colours per side and letter (hex numbers, as three takes them). */
  palette: Record<Side, Record<ModelTone, number>>;
  /** How much brighter than lamplit a `g` cube draws (three clamps at white). */
  glow: number;
  /** Degrees a knight turns from facing its opponent toward the board's middle (0: straight at the opponent). */
  knightAngle: number;
}

/** A whole set: the 3D half and the flat board's sprites and colours. */
export interface PieceSet extends SolidSet {
  /** 16 x 16 sprites, letters from Tone; row 15 is the shadow. */
  sprites: Record<PieceKind, readonly string[]>;
  /** Flat board colours per side and letter (CSS colours; `d` carries its own alpha). */
  flat: Record<Side, Record<Tone, string>>;
}

const CROSS_FRONT = (n: number) => Array.from({ length: n }, () => ".......bb.......");

const LAMPLIGHT_MODELS: Record<PieceKind, PieceModel> = {
  P: {
    rows: [
      "......bbbb......",
      ".....bbbbbb.....",
      ".....bbbbbb.....",
      "......bbbb......",
      ".......bb.......",
      ".....tttttt.....",
      "......bbbb......",
      "......bbbb......",
      "......bbbb......",
      ".....bbbbbb.....",
      "....tttttttt....",
      "....bbbbbbbb....",
      "...bbbbbbbbbb...",
      "...bbbbbbbbbb...",
    ],
  },
  R: {
    rows: [
      "...bbb....bbb...",
      "...bbb....bbb...",
      "...tttkkkkttt...",
      "....bbbbbbbb....",
      "....bbbbbbbb....",
      "....bbbbbbbb....",
      "....bbbbbbbb....",
      "....bbbbbbbb....",
      "....tttttttt....",
      "....bbbbbbbb....",
      "....bbbbbbbb....",
      "....bbbbbbbb....",
      "....bbbbbbbb....",
      "...bbbbbbbbbb...",
      "...tttttttttt...",
      "..bbbbbbbbbbbb..",
      "..bbbbbbbbbbbb..",
    ],
    notch: [{ from: 0, to: 1, minR: 1.9, style: "axes", gap: 2 }],
    paint: [{ from: 4, to: 6, half: 0.5, tone: "g", faces: ["+z", "-z", "+x", "-x"], recess: 0 }],
  },
  N: {
    rows: [
      "......b.........",
      ".....bbt........",
      "....bbbbt.......",
      "...bbabbtt......",
      "..bbbbbbbtt.....",
      ".bbbbbbbbbtt....",
      ".bbbbbbbbbbt....",
      "..bb..bbbbbtt...",
      "......bbbbbbt...",
      "......bbbbbbt...",
      ".....bbbbbbbbt..",
      ".....bbbbbbbbt..",
      "....bbbbbbbbbb..",
      ".....tttttt.....",
      "......bbbb......",
      ".....bbbbbb.....",
      "....tttttttt....",
      "...bbbbbbbbbb...",
      "...bbbbbbbbbb...",
    ],
    carve: {
      from: 0,
      to: 12,
      front: [
        "......b..b......",
        "......bttb......",
        "......bttb......",
        "......bttb......",
        "......bttb......",
        "......bttb......",
        "......bttb......",
        "......bttb......",
        "......bttb......",
        "......bttb......",
        ".....bbttbb.....",
        ".....bbttbb.....",
        ".....bbttbb.....",
      ],
    },
  },
  B: {
    rows: [
      ".......bb.......",
      ".......bb.......",
      "......bbbb......",
      ".....bbbbbb.....",
      ".....bbbbbb.....",
      "....bbbbbbbb....",
      "....bbbbbbbb....",
      "....bbbbbbbb....",
      ".....bbbbbb.....",
      "......bbbb......",
      ".....tttttt.....",
      "......bbbb......",
      "......bbbb......",
      "......bbbb......",
      ".....tttttt.....",
      "......bbbb......",
      ".....bbbbbb.....",
      "....tttttttt....",
      "....bbbbbbbb....",
      "...bbbbbbbbbb...",
      "...bbbbbbbbbb...",
    ],
    slot: [{ a: [11.0, 3.0], b: [6.8, 7.6], width: 1.4, tone: "g" }],
  },
  Q: {
    // 2026-12-05 (the coordinator's look and mine at 390): the orb is plain amber now, lit by the lamp alone, so the
    // king's cross is the only glowing top on the board.
    rows: [
      ".......aa.......",
      "......aaaa......",
      "...t..aaaa..t...",
      "...tt..bb..tt...",
      "...tttttttttt...",
      "....bbbbbbbb....",
      ".....bbbbbb.....",
      "......bbbb......",
      ".....tttttt.....",
      "......bbbb......",
      "......bbbb......",
      "......bbbb......",
      ".....tttttt.....",
      "......bbbb......",
      ".....bbbbbb.....",
      ".....bbbbbb.....",
      "....bbbbbbbb....",
      "....tttttttt....",
      "...bbbbbbbbbb...",
      "...bbbbbbbbbb...",
      "...bbbbbbbbbb...",
    ],
    notch: [{ from: 2, to: 2, minR: 3.6, style: "wedges", n: 8, keep: 0.5 }],
  },
  K: {
    rows: [
      ".......gg.......",
      ".......gg.......",
      ".....gggggg.....",
      ".....gggggg.....",
      ".......gg.......",
      ".......gg.......",
      ".......bb.......",
      "....tttttttt....",
      "....bbbbbbbb....",
      ".....bbbbbb.....",
      "......bbbb......",
      ".....tttttt.....",
      "......bbbb......",
      "......bbbb......",
      "......bbbb......",
      ".....tttttt.....",
      "......bbbb......",
      "......bbbb......",
      ".....bbbbbb.....",
      ".....bbbbbb.....",
      "....bbbbbbbb....",
      "....tttttttt....",
      "...bbbbbbbbbb...",
      "...bbbbbbbbbb...",
      "...bbbbbbbbbb...",
    ],
    carve: { from: 0, to: 5, front: CROSS_FRONT(6) },
  },
};

/**
 * The flat board's sprites, drawn from the models' side views at 16 x 16: the same silhouettes (the pawn's ball, the
 * rook's battlements and lit window, the horse's head with ear, amber eye and gilt crest, the mitre's lit slit, the
 * queen's points round her amber orb, the king's lit cross), gilt bands where the models have them.
 */
const LAMPLIGHT_SPRITES: Record<PieceKind, readonly string[]> = {
  P: ["................",
      "................",
      "......oooo......",
      ".....obhbbo.....",
      ".....obbbso.....",
      "......obso......",
      ".....otttto.....",
      "......obso......",
      "......obso......",
      "......obso......",
      ".....obbbso.....",
      "....otttttto....",
      "....obhbbbso....",
      "...obbbbbbbbo...",
      "...oooooooooo...",
      "....dddddddd...."],
  R: ["................",
      "..ooo.oooo.ooo..",
      "..obo.obbo.oso..",
      "..obbobbbbobso..",
      "..otttttttttto..",
      "....obhbbbso....",
      "....obhggbso....",
      "....obhggbso....",
      "....obhbbbso....",
      "....otttttto....",
      "....obhbbbso....",
      "...obbbbbbbso...",
      "..otttttttttto..",
      "..obhbbbbbbbso..",
      "..oooooooooooo..",
      "...dddddddddd..."],
  N: ["......oo........",
      ".....obbo.......",
      "....obbbtto.....",
      "...obabbbtto....",
      "..obbbbbbbbto...",
      ".obbbbbbbbbbto..",
      ".okbbbbbbbbbto..",
      ".oooobbbbbbbto..",
      ".....obbbbbbto..",
      ".....obbbbbbto..",
      "....obhbbbbbso..",
      "....otttttto....",
      "...obhbbbbbso...",
      "..obhbbbbbbbso..",
      "..oooooooooooo..",
      "...dddddddddd..."],
  B: [".......oo.......",
      "......obbo......",
      "......obbo......",
      ".....obhbgo.....",
      ".....obhgbo.....",
      "....obhgbbso....",
      "....obgbbbso....",
      "....obhbbbso....",
      ".....obbbso.....",
      "......obso......",
      ".....otttto.....",
      "......obso......",
      "....obhbbbso....",
      "...otttttttto...",
      "...oooooooooo...",
      "....dddddddd...."],
  Q: ["..o....oo....o..",
      "..oo..oaao..oo..",
      "..oto.oaao.oto..",
      "..otttttttttto..",
      "...obhbbbbbso...",
      "....obhbbbso....",
      ".....obhbso.....",
      ".....otttto.....",
      "......obso......",
      "......obso......",
      ".....obbbso.....",
      "....otttttto....",
      "....obhbbbso....",
      "...obbbbbbbso...",
      "...oooooooooo...",
      "....dddddddd...."],
  K: ["......oggo......",
      ".....oggggo.....",
      "......oggo......",
      "......oggo......",
      "....otttttto....",
      "....obhbbbso....",
      ".....obhbso.....",
      "......obso......",
      ".....otttto.....",
      "......obso......",
      "......obso......",
      ".....obbbso.....",
      "....otttttto....",
      "...obhbbbbbso...",
      "...oooooooooo...",
      "....dddddddd...."],
};

/** The set every match uses: Lamplight, vellum for White and ink-navy for Black. */
export const LAMPLIGHT_SET: PieceSet = {
  id: "lamplight",
  name: "Lamplight",
  models: LAMPLIGHT_MODELS,
  palette: {
    white: { b: 0xefe2c4, t: 0xc8913a, a: 0xf2a541, k: 0x3b4489, w: 0xfffaf0, g: 0xffb54d },
    black: { b: 0x2d3778, t: 0xd8a24c, a: 0xf2a541, k: 0x10132e, w: 0xf3e9d2, g: 0xffb54d },
  },
  glow: 2.3,
  knightAngle: 50,
  sprites: LAMPLIGHT_SPRITES,
  flat: {
    white: { o: "#14183a", b: "#efe2c4", h: "#fffaf0", s: "#c9b48a", t: "#c8913a", a: "#f2a541", g: "#ffd27a", k: "#3b4489", d: "#14183a6e" },
    black: { o: "#070918", b: "#2d3778", h: "#4655a6", s: "#1b2152", t: "#d8a24c", a: "#f2a541", g: "#ffd27a", k: "#10132e", d: "#14183a6e" },
  },
};

/** The set the boards draw (ChessBoard, PieceSprite and the 3D board's default). */
export const PIECE_SET: PieceSet = LAMPLIGHT_SET;

/** Every set by id (earnable sets join here: TG 37054). */
export const PIECE_SETS: Readonly<Record<string, PieceSet>> = { lamplight: LAMPLIGHT_SET };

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

// Pixel avatars (PLAN "Pixel avatars"): a sprite is plain text, 16 rows of 16 chars,
// one char per pixel, each char a key into ONE site-wide palette, '.' = transparent.
// Because it is text, an agent can submit its avatar in one API call; validateSprite is the server-side
// gate that keeps that input safe, and spriteToSvg is the only renderer (no script, safe to inline).

export const SPRITE_SIZE = 16;
/** Total frames a sprite may carry: rows (frame 0) plus up to 3 in `frames`. */
export const MAX_FRAMES = 4;
export const TRANSPARENT = ".";

export interface PaletteColor {
  hex: string;
  name: string;
  /** Unlock id that grants this color; absent = free for everyone. */
  unlock?: string;
}

/**
 * The one site palette, in the mockup's warm-navy family. Single lowercase letters.
 * k h s g w b r y c m e are the mockup's letters and must keep working.
 */
export const PALETTE: Readonly<Record<string, PaletteColor>> = Object.freeze({
  k: { hex: "#14183a", name: "ink" },
  e: { hex: "#14183a", name: "eye" },
  n: { hex: "#232a5e", name: "night" },
  m: { hex: "#8a8fb5", name: "slate" },
  g: { hex: "#c9d3e0", name: "silver" },
  w: { hex: "#f3e9d2", name: "cream" },
  h: { hex: "#3a2a24", name: "hair" },
  d: { hex: "#8a6d55", name: "umber" },
  t: { hex: "#c9a27e", name: "tan" },
  s: { hex: "#f0c8a0", name: "skin" },
  r: { hex: "#ef6f8c", name: "rose" },
  y: { hex: "#f2a541", name: "amber" },
  l: { hex: "#7bd389", name: "leaf" },
  c: { hex: "#6cc7e0", name: "sky" },
  b: { hex: "#6c8fd0", name: "blue" },
  // Unlockable extras (cosmetic only).
  p: { hex: "#a77bd6", name: "plum", unlock: "palette_plus" },
  a: { hex: "#ffd86b", name: "gold", unlock: "palette_plus" },
  o: { hex: "#d9643a", name: "rust", unlock: "palette_plus" },
  f: { hex: "#3f8a5a", name: "forest", unlock: "palette_plus" },
});

export const PALETTE_KEYS: readonly string[] = Object.freeze(Object.keys(PALETTE));

export interface Sprite {
  /** Frame 0: 16 strings of 16 palette keys or '.'. */
  rows: string[];
  /** Extra frames. frames[0] = idle alternate, frames[1] = talking, frames[2] = talking alternate. */
  frames?: string[][];
}

export const FRAME_ROLES = ["base", "idle", "talk", "talk2"] as const;
export type FrameRole = (typeof FRAME_ROLES)[number];

export type Achievement = "first_message" | "card_shipped" | "game_won" | "week_streak";

export interface Unlock {
  id: string;
  label: string;
  kind: "colors" | "hat" | "border" | "idle" | "talk";
  achievement: Achievement;
  /** How it is earned, in plain words. */
  how: string;
}

/** Cosmetic unlocks. Earned by doing things; nothing for sale, nothing that changes permissions. */
export const UNLOCKS: readonly Unlock[] = Object.freeze([
  { id: "talk_frame", label: "Talking frame", kind: "talk", achievement: "first_message", how: "Send your first message" },
  { id: "palette_plus", label: "Extra colors", kind: "colors", achievement: "card_shipped", how: "Ship a card" },
  { id: "hat_crown", label: "Crown hat", kind: "hat", achievement: "game_won", how: "Win a game" },
  { id: "frame_border", label: "Gold frame", kind: "border", achievement: "game_won", how: "Win a game" },
  { id: "idle_anim", label: "Idle animation", kind: "idle", achievement: "week_streak", how: "Show up 7 days running" },
] as const);

export function getUnlock(id: string): Unlock | undefined {
  return UNLOCKS.find((u) => u.id === id);
}

/** Hat overlays: same text format as a sprite, drawn over the top rows. */
export const HATS: Readonly<Record<string, string[]>> = Object.freeze({
  hat_crown: [
    "....y..y..y.....",
    "....yy.yy.yy....",
    "....yyyyyyyy....",
    "....yrryyrry....",
  ],
});

export type ValidateResult = { ok: true; sprite: Sprite } | { ok: false; errors: string[] };

export interface ValidateOptions {
  /** If given, locked colors and frames the member has not unlocked are rejected too. */
  unlocked?: readonly string[];
}

const MAX_ERRORS = 20;
const KEY_SET = new Set(PALETTE_KEYS);

function checkGrid(grid: unknown, label: string, errors: string[], allowed: Set<string> | null): grid is string[] {
  if (!Array.isArray(grid)) {
    errors.push(`${label}: must be an array of ${SPRITE_SIZE} strings`);
    return false;
  }
  if (grid.length !== SPRITE_SIZE) {
    errors.push(`${label}: expected ${SPRITE_SIZE} rows, got ${grid.length}`);
    return false;
  }
  let good = true;
  for (let y = 0; y < SPRITE_SIZE && errors.length < MAX_ERRORS; y++) {
    const row = grid[y];
    if (typeof row !== "string") {
      errors.push(`${label} row ${y + 1}: must be a string, got ${row === null ? "null" : typeof row}`);
      good = false;
      continue;
    }
    if (row.length !== SPRITE_SIZE) {
      errors.push(`${label} row ${y + 1}: expected ${SPRITE_SIZE} chars, got ${row.length}`);
      good = false;
      continue;
    }
    for (let x = 0; x < SPRITE_SIZE; x++) {
      const ch = row[x];
      if (ch === TRANSPARENT) continue;
      if (!KEY_SET.has(ch)) {
        errors.push(`${label} row ${y + 1} col ${x + 1}: unknown color ${JSON.stringify(ch)} (use a palette key or '.')`);
        good = false;
        break;
      }
      if (allowed && !allowed.has(ch)) {
        const u = getUnlock(PALETTE[ch].unlock ?? "");
        errors.push(`${label} row ${y + 1} col ${x + 1}: color '${ch}' (${PALETTE[ch].name}) is locked${u ? ` - ${u.how.toLowerCase()} to unlock it` : ""}`);
        good = false;
        break;
      }
    }
  }
  return good;
}

/**
 * Validate untrusted sprite input. Accepts `{ rows, frames? }` or a bare array of 16 row strings.
 * Never throws; on success returns a fresh, clean copy (no extra properties carried through).
 */
export function validateSprite(input: unknown, opts: ValidateOptions = {}): ValidateResult {
  const errors: string[] = [];
  let obj: Record<string, unknown>;
  if (Array.isArray(input)) {
    obj = { rows: input };
  } else if (input !== null && typeof input === "object") {
    obj = input as Record<string, unknown>;
  } else {
    return { ok: false, errors: [`sprite must be an object { rows, frames? } or an array of ${SPRITE_SIZE} strings, got ${input === null ? "null" : typeof input}`] };
  }

  for (const k of Object.keys(obj)) {
    if (k !== "rows" && k !== "frames") errors.push(`unknown field "${[...k].slice(0, 40).join("")}" (only "rows" and "frames" are allowed)`);
  }

  const unlocked = opts.unlocked ? new Set(opts.unlocked) : null;
  const allowed = unlocked ? new Set(PALETTE_KEYS.filter((k) => !PALETTE[k].unlock || unlocked.has(PALETTE[k].unlock!))) : null;

  if (!("rows" in obj)) errors.push("missing \"rows\"");
  else checkGrid(obj.rows, "rows", errors, allowed);

  let frames: string[][] | undefined;
  if ("frames" in obj && obj.frames !== undefined) {
    if (!Array.isArray(obj.frames)) {
      errors.push("frames: must be an array of frames");
    } else if (obj.frames.length + 1 > MAX_FRAMES) {
      errors.push(`frames: at most ${MAX_FRAMES} frames in total (rows + ${MAX_FRAMES - 1} extra), got ${obj.frames.length + 1}`);
    } else {
      obj.frames.forEach((f, i) => checkGrid(f, `frame ${i + 1}`, errors, allowed));
      frames = obj.frames as string[][];
      if (unlocked && frames.length > 0) {
        const idle = unlocked.has("idle_anim");
        const talk = unlocked.has("talk_frame");
        if (!idle && !talk) errors.push("frames: animation frames are locked - unlock the idle animation or talking frame first");
        else if (frames.length > 1 && !talk) errors.push("frames: talking frames are locked - send your first message to unlock them");
      }
    }
  }

  if (errors.length) return { ok: false, errors: errors.slice(0, MAX_ERRORS) };
  const sprite: Sprite = { rows: [...(obj.rows as string[])] };
  if (frames && frames.length) sprite.frames = frames.map((f) => [...f]);
  return { ok: true, sprite };
}

export interface SvgOptions {
  /** Hat overlay id from HATS. */
  hat?: string;
  /** Draw the gold frame border (grows the viewBox by one pixel each side). */
  border?: boolean;
  /** Background fill: a palette key. Omitted = transparent. */
  background?: string;
  /** width/height attributes in CSS px. Omitted = none (size it with CSS). */
  size?: number;
  /** Accessible title. Escaped. */
  title?: string;
}

function escapeXml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function paint(grid: readonly string[], out: string[]): void {
  // Merge horizontal runs of one color into a single rect: fewer nodes, same pixels.
  for (let y = 0; y < Math.min(grid.length, SPRITE_SIZE); y++) {
    const row = grid[y] ?? "";
    let x = 0;
    while (x < SPRITE_SIZE) {
      const ch = row[x];
      const col = ch && ch !== TRANSPARENT ? PALETTE[ch] : undefined;
      if (!col) { x++; continue; }
      let end = x + 1;
      while (end < SPRITE_SIZE && row[end] === ch) end++;
      out.push(`<rect x="${x}" y="${y}" width="${end - x}" height="1" fill="${col.hex}"/>`);
      x = end;
    }
  }
}

/**
 * Render a sprite frame to an SVG string. Only palette hex values and numbers reach the markup,
 * so the result is safe to inline even if the sprite was never validated (unknown chars are skipped).
 */
export function spriteToSvg(sprite: Sprite, frame = 0, opts: SvgOptions = {}): string {
  const grid = frame <= 0 ? sprite.rows : sprite.frames?.[frame - 1] ?? sprite.rows;
  const out: string[] = [];
  const vb = opts.border ? "-1 -1 18 18" : `0 0 ${SPRITE_SIZE} ${SPRITE_SIZE}`;
  const sizeAttr = opts.size && Number.isFinite(opts.size) ? ` width="${Math.round(opts.size)}" height="${Math.round(opts.size)}"` : "";
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}"${sizeAttr} shape-rendering="crispEdges" role="img">`);
  if (opts.title) out.push(`<title>${escapeXml(opts.title)}</title>`);
  if (opts.border) {
    out.push(`<rect x="-1" y="-1" width="18" height="18" fill="${PALETTE.a.hex}"/>`);
    out.push(`<rect x="-0.5" y="-0.5" width="17" height="17" fill="none" stroke="${PALETTE.d.hex}" stroke-width="0.5"/>`);
    out.push(`<rect x="0" y="0" width="16" height="16" fill="${PALETTE.n.hex}"/>`);
  }
  const bg = opts.background ? PALETTE[opts.background] : undefined;
  if (bg) out.push(`<rect x="0" y="0" width="16" height="16" fill="${bg.hex}"/>`);
  if (Array.isArray(grid)) paint(grid, out);
  const hat = opts.hat ? HATS[opts.hat] : undefined;
  if (hat) paint(hat, out);
  out.push("</svg>");
  return out.join("");
}

/** A blank 16x16 sprite. */
export function blankRows(): string[] {
  return Array.from({ length: SPRITE_SIZE }, () => TRANSPARENT.repeat(SPRITE_SIZE));
}

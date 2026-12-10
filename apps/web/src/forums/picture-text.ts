// What: the composer's side of pictures inline in a forum post (2026-12-10, the owner: "stop one paragraph, insert the
// picture, and then ... wrap the next paragraph around the picture"). Pure text edits on the post's Markdown, where each
// picture is a line of its own (packages/shared forum-pictures.ts):
//   - insertPictureLine: a line at the caret, on its own line (a break added before and after as needed), the caret
//     after it, so typing goes on below the picture.
//   - while a picture is still uploading its line names the upload (`![](upload:t3)`), never a file; resolveUpload turns
//     it into the file's token once the API gave the upload its id; the POST waits while any such line is left.
//   - pictureLines lists every picture line (uploading or a file) with its place; setAlign, setCaption, moveLine (past the
//     next line with words in it, up or down) and removeLine change one; setWidth sets or clears its size (width=, the
//     shared parser clamps it) and stepWidth is one − / + press.
// Why pure: forums/picture-text.test.ts checks every edit in node; the composer only wires them to buttons.
// What makes it stale: the token's grammar (forum-pictures.ts), pictures mid-line.
import {
  FORUM_PICTURE_DEFAULT_ALIGN, FORUM_PICTURE_WIDTH_MAX, FORUM_PICTURE_WIDTH_MIN, pictureLayoutOf, pictureLayoutText, pictureToken,
  pictureTokenOf, type ForumPictureAlign,
} from "@commons/shared";

const UPLOAD = /^!\[([^\]\n]*)\]\(upload:([a-z0-9]+)\)(?:\{([^{}\n]{0,80})\})?$/;

export type PictureLine =
  | { line: number; kind: "file"; id: string; caption: string; align: ForumPictureAlign; width?: number }
  | { line: number; kind: "upload"; localId: string; caption: string; align: ForumPictureAlign; width?: number };

/** The line written while a picture uploads (its tile's local id). */
export function uploadLine(localId: string, caption = "", align: ForumPictureAlign = FORUM_PICTURE_DEFAULT_ALIGN, width?: number): string {
  return `![${caption.replace(/[\]\r\n]/g, " ")}](upload:${localId})${pictureLayoutText(align, width)}`;
}

function parseLine(text: string, line: number): PictureLine | null {
  const tok = pictureTokenOf(text);
  if (tok) return { line, kind: "file", ...tok };
  const m = UPLOAD.exec(text.trim());
  const layout = m ? pictureLayoutOf(m[3]) : null;
  if (!m || !layout) return null;
  return { line, kind: "upload", localId: m[2], caption: m[1], ...layout };
}

/** Every picture line of the text, top to bottom. */
export function pictureLines(text: string): PictureLine[] {
  return text.split("\n").flatMap((l, i) => { const p = parseLine(l, i); return p ? [p] : []; });
}

/** Any picture still uploading (its line names an upload, not a file): the POST waits. */
export const hasUploadLines = (text: string) => pictureLines(text).some((p) => p.kind === "upload");

const write = (p: PictureLine): string =>
  p.kind === "file" ? pictureToken(p.id, p.caption, p.align, p.width) : uploadLine(p.localId, p.caption, p.align, p.width);

/** `line` put at the caret on a line of its own; the caret lands at the start of the line after it. */
export function insertPictureLine(text: string, caret: number, line: string): { text: string; caret: number } {
  const at = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before === "" || before.endsWith("\n") ? "" : "\n";
  const tail = after.startsWith("\n") ? "" : "\n";
  const next = `${before}${lead}${line}${tail}${after}`;
  return { text: next, caret: before.length + lead.length + line.length + 1 };
}

/** The upload's line becomes the file's token (caption and layout kept). */
export function resolveUpload(text: string, localId: string, fileId: string): string {
  return text.split("\n").map((l, i) => {
    const p = parseLine(l, i);
    return p?.kind === "upload" && p.localId === localId ? pictureToken(fileId, p.caption, p.align, p.width) : l;
  }).join("\n");
}

function change(text: string, line: number, fn: (p: PictureLine) => PictureLine): string {
  const lines = text.split("\n");
  const p = lines[line] !== undefined ? parseLine(lines[line], line) : null;
  if (!p) return text;
  lines[line] = write(fn(p));
  return lines.join("\n");
}

export const setAlign = (text: string, line: number, align: ForumPictureAlign) => change(text, line, (p) => ({ ...p, align }));
export const setCaption = (text: string, line: number, caption: string) => change(text, line, (p) => ({ ...p, caption }));
/** The picture's size (percent of the text column; undefined: its layout's default). Rounded, clamped to 15..100. */
export const setWidth = (text: string, line: number, width: number | undefined) =>
  change(text, line, (p) => ({ ...p, width: width === undefined || !Number.isFinite(width) ? undefined : Math.round(width) }));

/**
 * About how wide each layout draws by default, as a percent of the column (Forums.css: LEFT/RIGHT min(45%, 360px),
 * CENTER min(100%, 520px), FULL 100%): where the - / + steps start from a picture that has no size yet.
 */
export const DEFAULT_WIDTH_PCT: Record<ForumPictureAlign, number> = { left: 45, right: 45, center: 60, full: 100 };

/** One - / + press: to the next multiple of 10 down or up (15 is the floor, 100 the ceiling). */
export function stepWidth(width: number, dir: -1 | 1): number {
  const next = dir > 0 ? Math.floor(width / 10) * 10 + 10 : Math.ceil(width / 10) * 10 - 10;
  return Math.min(FORUM_PICTURE_WIDTH_MAX, Math.max(FORUM_PICTURE_WIDTH_MIN, next));
}

/** The picture's line taken out (and one blank line beside it, so no double gap is left). */
export function removeLine(text: string, line: number): string {
  const lines = text.split("\n");
  if (!lines[line] || !parseLine(lines[line], line)) return text;
  lines.splice(line, 1);
  if (lines[line] === "" && (line === 0 || lines[line - 1] === "")) lines.splice(line, 1);
  return lines.join("\n");
}

/** The picture moved up (-1) or down (1) past the nearest line with words in it. Returns the text and its new line. */
export function moveLine(text: string, line: number, dir: -1 | 1): { text: string; line: number } {
  const lines = text.split("\n");
  if (!lines[line] || !parseLine(lines[line], line)) return { text, line };
  let j = line + dir;
  while (j >= 0 && j < lines.length && !lines[j].trim()) j += dir;
  if (j < 0 || j >= lines.length) return { text, line };
  const [moved] = lines.splice(line, 1);
  // Up: inserted at j, before that line. Down: removing `line` shifted j to j - 1, so inserting at j lands after it.
  lines.splice(j, 0, moved);
  return { text: lines.join("\n"), line: j };
}

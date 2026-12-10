// What: a forum post's pictures live IN its body, where the writer put them (the owner, 2026-12-10: "you can insert the
// picture wherever you want inside the post ... stop one paragraph, insert the picture, and then ideally wrap the next
// paragraph around the picture"). A picture is one line of its own in the post's Markdown:
//     ![a caption](file:<the file's uuid>){align=left}
// `align` is left (text wraps on its right), right (text wraps on its left), center (its own line; the default, and what
// a token without `{align=...}` means) or full (the post's width). Anything else on a line, or a token mid-line, is
// plain text (the Markdown renderer never makes an <img>). The API takes the ids of these lines as the post's
// attachments (forums/pictures.ts), so the file rows are chat's exactly; the web draws each line in its place.
// Why one parser here: the API (which files a post carries) and the web (where each is drawn) must read a body alike.
// How to tell it works: forum-pictures.test.ts here; apps/api forums/pictures.test.ts; apps/web forums/forum-pictures.test.tsx.
// SIZE (2026-12-10, the owner: "can the pics be scaled, like grab a corner and make it smaller and bigger"): the braces
// may also carry `width=<percent of the post's text column>`, e.g. `{align=left width=40}` or `{width=60}` (center).
// width is a whole number clamped to 15..100; any other value (40px, 4.5, -3, calc(1), 40;color:red) is dropped and the
// picture keeps its layout's default size, so no text from a post ever reaches the page as CSS. No width = that
// layout's default size, so posts written before sizes existed draw exactly as they did. Unknown keys in the braces are
// ignored; an align that isn't one of the four still makes the whole line plain text, as it always has.
// What makes it stale: tokens mid-paragraph (inline pictures inside a line), more layouts.
export const FORUM_PICTURE_ALIGNS = ["left", "right", "center", "full"] as const;
export type ForumPictureAlign = (typeof FORUM_PICTURE_ALIGNS)[number];
export const FORUM_PICTURE_DEFAULT_ALIGN: ForumPictureAlign = "center";
/** A caption is a picture's description: at most FILE_LIMITS.altMax characters (500). */
export const FORUM_PICTURE_CAPTION_MAX = 500;
/** A picture's size: percent of the post's text column, a whole number in this range. */
export const FORUM_PICTURE_WIDTH_MIN = 15;
export const FORUM_PICTURE_WIDTH_MAX = 100;

const TOKEN = /^!\[([^\]\n]*)\]\(file:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\)(?:\{([^{}\n]{0,80})\})?$/;

export interface ForumPictureLayout { align: ForumPictureAlign; width?: number }
export interface ForumPictureToken extends ForumPictureLayout { id: string; caption: string }
export type ForumBodyPart = { kind: "text"; text: string } | ({ kind: "picture" } & ForumPictureToken);

/** A width from anything: a whole number clamped to 15..100, or undefined (not a whole number). Never throws. */
export function clampPictureWidth(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,6}$/.test(v) ? Number(v) : NaN;
  if (!Number.isInteger(n)) return undefined;
  return Math.min(FORUM_PICTURE_WIDTH_MAX, Math.max(FORUM_PICTURE_WIDTH_MIN, n));
}

/**
 * The inside of a picture line's braces (`align=left width=40`; undefined when there are none) as a layout, or null when
 * the align isn't one of the four (the line is then text). A width that isn't a whole number is dropped; unknown keys too.
 */
export function pictureLayoutOf(braces: string | undefined): ForumPictureLayout | null {
  let align: ForumPictureAlign = FORUM_PICTURE_DEFAULT_ALIGN;
  let width: number | undefined;
  for (const pair of (braces ?? "").split(/\s+/)) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const key = eq < 0 ? pair : pair.slice(0, eq);
    const val = eq < 0 ? "" : pair.slice(eq + 1);
    if (key === "align") {
      if (!(FORUM_PICTURE_ALIGNS as readonly string[]).includes(val)) return null;
      align = val as ForumPictureAlign;
    } else if (key === "width") width = clampPictureWidth(val);
  }
  return width === undefined ? { align } : { align, width };
}

/** The braces a layout is written with ("" for the plain default: center at its default size). */
export function pictureLayoutText(align: ForumPictureAlign = FORUM_PICTURE_DEFAULT_ALIGN, width?: number): string {
  const w = clampPictureWidth(width);
  const parts = [...(align === FORUM_PICTURE_DEFAULT_ALIGN ? [] : [`align=${align}`]), ...(w === undefined ? [] : [`width=${w}`])];
  return parts.length ? `{${parts.join(" ")}}` : "";
}

/** One line as a picture token, or null (surrounding spaces allowed; the id lower-cased). */
export function pictureTokenOf(line: string): ForumPictureToken | null {
  const m = TOKEN.exec(line.trim());
  if (!m || m[1].length > FORUM_PICTURE_CAPTION_MAX) return null;
  const layout = pictureLayoutOf(m[3]);
  if (!layout) return null;
  return { id: m[2].toLowerCase(), caption: m[1], ...layout };
}

/** A picture's line as stored. A caption loses `]` and line breaks (they would end the token). */
export function pictureToken(id: string, caption = "", align: ForumPictureAlign = FORUM_PICTURE_DEFAULT_ALIGN, width?: number): string {
  const c = caption.replace(/[\]\r\n]/g, " ").slice(0, FORUM_PICTURE_CAPTION_MAX);
  return `![${c}](file:${id.toLowerCase()})${pictureLayoutText(align, width)}`;
}

/** The body in order: runs of text lines, and each picture line where it stands. */
export function forumBodyParts(body: string): ForumBodyPart[] {
  const out: ForumBodyPart[] = [];
  let text: string[] = [];
  const flush = () => {
    if (text.length && text.some((l) => l.trim())) out.push({ kind: "text", text: text.join("\n") });
    text = [];
  };
  for (const line of body.split("\n")) {
    const t = pictureTokenOf(line);
    if (t) { flush(); out.push({ kind: "picture", ...t }); } else text.push(line);
  }
  flush();
  return out;
}

/** The ids the body's picture lines name, first appearance order, each once. */
export function forumPictureIds(body: string): string[] {
  const seen = new Set<string>();
  for (const line of body.split("\n")) {
    const t = pictureTokenOf(line);
    if (t) seen.add(t.id);
  }
  return [...seen];
}

/** The body for an excerpt or a quote: each picture line reads "[picture]". */
export function forumPlainText(body: string): string {
  return body.split("\n").map((l) => (pictureTokenOf(l) ? "[picture]" : l)).join("\n");
}

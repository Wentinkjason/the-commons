// What: the full emoji picker's rules, with no emoji list in them (the list is emoji-data.json, which only the picker's
// own chunk imports): reading the list, search by name and keyword, skin tones, the recently used list (this device's
// localStorage, newest first, at most RECENT_MAX), and how the arrow keys move through the grid's sections.
// Why: the owner (Ren's Place, 2026-12-05 23:29): six emoji to pick from "seems antiquated... I don't even get a poop
// emoji." The quick row keeps its six; MORE opens EmojiPicker.tsx, which uses these.
// How to tell it works: src/emoji/emoji-core.test.ts (search, tones, recents, the grid moves, and the generated list:
// every entry and toned variant one whole RGI emoji, as the API's validEmoji needs).
// What makes it stale: the list's row shape changing (scripts/make-emoji-data.mjs writes it), or a second picker layout
// whose rows aren't plain columns.

/** One row of emoji-data.json: the emoji, its CLDR name, its other keywords (space separated), 1 when it takes a tone. */
export type EmojiRow = [string, string, string] | [string, string, string, number];
export interface EmojiDataFile { source: string; groups: { key: string; name: string; emoji: EmojiRow[] }[] }

export interface EmojiItem {
  /** The fully-qualified spelling (what the API stores; no tone). */
  e: string;
  name: string;
  /** Lower-case words of the name. */
  nameWords: string[];
  /** Lower-case keywords that aren't name words. */
  keys: string[];
  /** Takes the five skin tones by withTone. */
  tone: boolean;
  group: number;
  /** Position in Unicode's order (search breaks ties by it). */
  order: number;
}
export interface EmojiGroup { key: string; name: string; items: EmojiItem[] }
export interface EmojiData {
  groups: EmojiGroup[];
  all: EmojiItem[];
  /** Every spelling offered (each toned variant too) to its item and tone. */
  lookup: Map<string, { item: EmojiItem; tone: Tone }>;
}

/** 0 is the default (yellow) look; 1 to 5 are Unicode's skin tones, light to dark. */
export type Tone = 0 | 1 | 2 | 3 | 4 | 5;
export const TONE_MODIFIERS = ["", "\u{1F3FB}", "\u{1F3FC}", "\u{1F3FD}", "\u{1F3FE}", "\u{1F3FF}"] as const;
/** CLDR's words for the tones ("thumbs up: medium skin tone"). */
export const TONE_NAMES = ["default", "light", "medium-light", "medium", "medium-dark", "dark"] as const;

const MODIFIER_BASE = /\p{Emoji_Modifier_Base}/u;

/**
 * The emoji in a skin tone: the tone's modifier after every Emoji_Modifier_Base code point, dropping a VS16 that
 * followed one ("☝️" -> "☝🏽", "🏃‍♀️" -> "🏃🏽‍♀️"). make-emoji-data.mjs flags an emoji only when this gives exactly
 * Unicode's five spellings, so call it only for an item with `tone`.
 */
export function withTone(e: string, tone: Tone): string {
  if (!tone) return e;
  const cps = [...e];
  let out = "";
  for (let i = 0; i < cps.length; i++) {
    out += cps[i];
    if (MODIFIER_BASE.test(cps[i])) {
      out += TONE_MODIFIERS[tone];
      if (cps[i + 1] === "️") i++;
    }
  }
  return out;
}

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}+'’]+/u).filter(Boolean);

export function readEmojiData(file: EmojiDataFile): EmojiData {
  const all: EmojiItem[] = [];
  const lookup = new Map<string, { item: EmojiItem; tone: Tone }>();
  const groups = file.groups.map((g, gi) => ({
    key: g.key,
    name: g.name,
    items: g.emoji.map(([e, name, keys, tone]) => {
      const item: EmojiItem = { e, name, nameWords: words(name), keys: keys ? keys.split(" ") : [], tone: tone === 1, group: gi, order: all.length };
      all.push(item);
      lookup.set(e, { item, tone: 0 });
      if (item.tone) for (let t = 1 as Tone; t <= 5; t = (t + 1) as Tone) lookup.set(withTone(e, t), { item, tone: t });
      return item;
    }),
  }));
  return { groups, all, lookup };
}

/** What a picked spelling is called, for its label: "thumbs up: medium skin tone". */
export function emojiName(item: EmojiItem, tone: Tone): string {
  return item.tone && tone ? `${item.name}: ${TONE_NAMES[tone]} skin tone` : item.name;
}

/** The spelling to offer for an item in the chosen tone (unchanged when it takes none). */
export const shown = (item: EmojiItem, tone: Tone) => (item.tone ? withTone(item.e, tone) : item.e);

/**
 * Search by name and keyword. Lower-case, a leading ":" ignored (":poop"). Every word typed must start a word of the
 * name or a keyword. Ranked: the emoji itself pasted, the whole name, the name's start, every word in the name, a
 * keyword match, then a name that merely contains the text; ties keep Unicode's order. "poop" finds 💩 by keyword,
 * "pile" by name.
 */
export function searchEmoji(data: EmojiData, query: string): EmojiItem[] {
  const q = query.trim().toLowerCase().replace(/^:+|:+$/g, "").replace(/\s+/g, " ");
  if (!q) return [];
  const pasted = data.lookup.get(query.trim());
  if (pasted) return [pasted.item];
  const tokens = words(q);
  if (!tokens.length) return [];
  const scored: { item: EmojiItem; score: number }[] = [];
  for (const item of data.all) {
    const name = item.name.toLowerCase();
    let score = 0;
    if (name === q) score = 1;
    else if (name.startsWith(q)) score = 2;
    else if (tokens.every((t) => item.nameWords.some((w) => w.startsWith(t)))) score = 3;
    else if (tokens.every((t) => item.nameWords.some((w) => w.startsWith(t)) || item.keys.some((k) => k.startsWith(t)))) score = 4;
    else if (q.length >= 3 && name.includes(q)) score = 5;
    if (score) scored.push({ item, score });
  }
  return scored.sort((a, b) => a.score - b.score || a.item.order - b.item.order).map((s) => s.item);
}

// ------------------------------------------------------------------ recently used (this device)

export const RECENT_MAX = 16;
export const RECENT_KEY = "commons.emoji.recent";
export const TONE_KEY = "commons.emoji.tone";
type Store = Pick<Storage, "getItem" | "setItem">;

const storage = (): Store | undefined => {
  try { return typeof localStorage === "undefined" ? undefined : localStorage; } catch { return undefined; }
};

/** The new list after picking `e`: it goes first, once, and the list keeps at most RECENT_MAX. */
export function pushRecent(list: readonly string[], e: string, max = RECENT_MAX): string[] {
  return [e, ...list.filter((x) => x !== e)].slice(0, max);
}

/**
 * The longest stored recents value read at all (card #18). A real one is at most RECENT_MAX entries of at most 64 UTF-16
 * units, JSON-quoted: 16 x 66 + 17 = 1,073. Anything longer was not written by this page, so it is dropped unparsed.
 */
export const RECENT_STORE_MAX = 1100;

/**
 * This device's recently used emoji, newest first. localStorage is anyone's to write (another script on the origin, a
 * person in DevTools), so what is read is checked against the generated list (card #18): an overlong stored value is
 * dropped whole, and an entry that isn't exactly one of the list's spellings (or a toned one the picker makes) is
 * dropped. The picker draws what survives as React text children, never as HTML.
 */
export function readRecents(data: EmojiData, store: Store | undefined = storage()): string[] {
  try {
    const text = store?.getItem(RECENT_KEY) ?? "[]";
    if (text.length > RECENT_STORE_MAX) return [];
    const raw: unknown = JSON.parse(text);
    if (!Array.isArray(raw)) return [];
    const out = raw.filter((x): x is string => typeof x === "string" && x.length <= 64 && data.lookup.has(x));
    return [...new Set(out)].slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

/** Remember a pick (best effort: a full or blocked storage keeps the old list). Returns the new list. */
export function rememberRecent(e: string, data: EmojiData, store: Store | undefined = storage()): string[] {
  const next = pushRecent(readRecents(data, store), e);
  try { store?.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* private mode or full: the list just isn't kept */ }
  return next;
}

/** The stored skin tone: exactly one digit 0 to 5 (card #18: "0x3", " 3", "3e0" or a long string is the default). */
export function readTone(store: Store | undefined = storage()): Tone {
  try {
    const s = store?.getItem(TONE_KEY);
    return (typeof s === "string" && /^[0-5]$/.test(s) ? Number(s) : 0) as Tone;
  } catch {
    return 0;
  }
}

export function saveTone(t: Tone, store: Store | undefined = storage()): void {
  try { store?.setItem(TONE_KEY, String(t)); } catch { /* not kept */ }
}

// ------------------------------------------------------------------ the arrow keys in the grid

/**
 * Where a key moves the grid's focus. The grid is sections (recently used, then each group, or the search results), each
 * starting on a new row of `cols` columns; `at` is the flat index over all sections. Left and Right step through the
 * flat list; Up and Down keep the column, crossing into the next or previous section's nearest row (to its last item
 * when that row is shorter); Home and End go to the first and last. Up from the first row answers "search" (the
 * picker puts focus back in the search box). Any other key answers undefined.
 */
export function moveInGrid(sizes: readonly number[], at: number, key: string, cols: number): number | "search" | undefined {
  const total = sizes.reduce((a, b) => a + b, 0);
  if (!total || cols < 1) return undefined;
  let s = 0;
  let start = 0;
  while (s < sizes.length && at >= start + sizes[s]) { start += sizes[s]; s++; }
  if (s >= sizes.length) return total - 1;
  const i = at - start;
  const col = i % cols;
  const startOf = (k: number) => sizes.slice(0, k).reduce((a, b) => a + b, 0);
  switch (key) {
    case "ArrowLeft": return Math.max(0, at - 1);
    case "ArrowRight": return Math.min(total - 1, at + 1);
    case "Home": return 0;
    case "End": return total - 1;
    case "ArrowDown": {
      if (Math.floor(i / cols) < Math.floor((sizes[s] - 1) / cols)) return start + Math.min(i + cols, sizes[s] - 1);
      let n = s + 1;
      while (n < sizes.length && !sizes[n]) n++;
      return n < sizes.length ? startOf(n) + Math.min(col, sizes[n] - 1) : at;
    }
    case "ArrowUp": {
      if (i >= cols) return at - cols;
      let p = s - 1;
      while (p >= 0 && !sizes[p]) p--;
      if (p < 0) return "search";
      const lastRow = Math.floor((sizes[p] - 1) / cols) * cols;
      return startOf(p) + Math.min(lastRow + col, sizes[p] - 1);
    }
    default: return undefined;
  }
}

// What: TEMPLATES-SPEC T1, the site's board templates: the BoardTemplate shape, SITE_TEMPLATES (Blank, Plan a build,
// Run a campaign, Plan a print, in picker order), checkTemplate (the rules a template meets: a board's own caps and
// character rules), the template caps, the refusal sentence, and the words "Start from" shows (option label, preview).
// Why: a template is text, not code (TEMPLATES-SPEC rule 1). The API lays a template down on the board create
// (apps/api/src/boards/service.ts createBoard), the browser's NewBoardForm previews it and the mock lays it down the same
// way (apps/web/src/api/mock-boards.ts), so the words live once, here. EVERY WORD THE OWNER MAY CHANGE IS IN
// SITE_TEMPLATES BELOW: changing a template's words is an edit to this one file (a key never changes: it is stored in
// card_events as `board.created {template}`; retire a template with `retired: true` instead).
// How to tell it works: packages/shared/test/templates.test.ts (every site template passes checkTemplate),
// apps/api/src/boards/templates.test.ts, apps/web/src/api/mock-boards.test.ts.
// What makes it stale: a board cap or character rule changing (BOARD_NAME_MAX and the rest in index.ts), T3's room
// templates (they are checked here too, on every write).
import {
  BOARD_NAME_MAX, CARD_TITLE_MAX, COLUMN_NAME_MAX, MAX_COLUMNS_PER_BOARD,
} from "./index.js";
import { NAME_BAD_CHARS, NAME_BLANK_CHARS, nameCharsProblem } from "./names.js";
import { isBlankText } from "./text.js";

/** A board template: columns in order, starter cards in board order (`column` indexes `columns`). */
export interface BoardTemplate {
  /** Lowercase letters and hyphens, permanent: stored in card_events as `board.created {template}`. */
  key: string;
  name: string;
  description: string;
  columns: { name: string; done?: true }[];
  cards: { title: string; body?: string; column: number }[];
  /** A retired site template is out of the picker and unknown to the create; its key is never reused. */
  retired?: true;
}

/** Starter cards in one template. */
export const TEMPLATE_CARDS_MAX = 30;
/** One starter card's body: a template is a start, not a document. */
export const TEMPLATE_BODY_MAX = 2000;
export const TEMPLATE_DESCRIPTION_MAX = 140;
/** The key of the template that is today's plain create (no `template` in the body means this one). */
export const BLANK_TEMPLATE = "blank";

/** The answer to a key that names no current site template (unknown, retired, mis-cased or empty: one answer). */
export const UNKNOWN_TEMPLATE = "Unknown template. Pick one from the list.";

const freeze = <T>(t: T): T => {
  if (t && typeof t === "object") {
    for (const v of Object.values(t)) freeze(v);
    Object.freeze(t);
  }
  return t;
};

// ---------------------------------------------------------------- the words (the owner edits these)

export const SITE_TEMPLATES: readonly BoardTemplate[] = freeze([
  {
    key: "blank",
    name: "Blank",
    description: "To do, Doing and Done, and nothing on it yet.",
    columns: [{ name: "To do" }, { name: "Doing" }, { name: "Done", done: true }],
    cards: [],
  },
  {
    key: "plan-a-build",
    name: "Plan a build",
    description: "From an idea to a thing that works: what it must do, parts, build, test.",
    columns: [{ name: "Ideas" }, { name: "Planned" }, { name: "Building" }, { name: "Testing" }, { name: "Done", done: true }],
    cards: [
      { column: 1, title: "Say what it must do, in one or two lines", body: "Who is it for, and what does it have to do for them? Keep it short enough to read aloud." },
      { column: 1, title: "List the parts, tools and what they cost", body: "- [ ] parts\n- [ ] tools we already have\n- [ ] what we need to buy, and where" },
      { column: 1, title: "Sketch it", body: "A drawing, a diagram or a photo of a mock-up. Rough is fine." },
      { column: 1, title: "Decide how we'll know it works", body: "One to three checks anyone could run. Testing uses these." },
      { column: 1, title: "Break the build into steps", body: "Make each step its own card in Planned, then delete this one." },
      { column: 0, title: "Park ideas for later here", body: "Good ideas that aren't for this version. Move one to Planned when it's time." },
    ],
  },
  {
    key: "run-a-campaign",
    name: "Run a campaign",
    description: "Get the word out: who it's for, what to say, where, when, and what worked.",
    columns: [{ name: "Ideas" }, { name: "Drafting" }, { name: "Ready" }, { name: "Live" }, { name: "Done", done: true }],
    cards: [
      { column: 0, title: "Say who it's for and what we want them to do" },
      { column: 0, title: "Pick where it goes (which sites, rooms or lists)" },
      { column: 0, title: "Write the first post", body: "Draft it in this card's text, or in a doc, and move this card to Drafting." },
      { column: 0, title: "Set the dates", body: "- [ ] start\n- [ ] each post\n- [ ] end" },
      { column: 0, title: "Choose one number to watch", body: "Sign-ups, replies, views: one number that says it's working." },
      { column: 0, title: "Look back when it's over", body: "What worked, what didn't, what we'd do again." },
    ],
  },
  {
    key: "plan-a-print",
    name: "Plan a print",
    description: "One 3D print from measuring to a part that fits.",
    columns: [{ name: "To model" }, { name: "To slice" }, { name: "Printing" }, { name: "Check" }, { name: "Done", done: true }],
    cards: [
      { column: 0, title: "Measure what it has to fit", body: "Write the numbers here, with units." },
      { column: 0, title: "Model it, or find a model and check its licence" },
      { column: 0, title: "Slice it: material, layer height, supports" },
      { column: 0, title: "First print: check the fit" },
      { column: 0, title: "Write down the settings that worked" },
    ],
  },
] satisfies BoardTemplate[]);

// ---------------------------------------------------------------- "Start from" (the picker's words)

/** The site templates the picker offers, in order (retired ones left out). `list` is for tests only. */
export const pickableTemplates = (list: readonly BoardTemplate[] = SITE_TEMPLATES): BoardTemplate[] => list.filter((t) => !t.retired);

/**
 * A current site template by its exact key, or undefined (unknown, retired, another case: all the same answer).
 * `list` is for tests only (a retired template can't be shown on the real, frozen list until one is retired).
 */
export const siteTemplate = (key: string, list: readonly BoardTemplate[] = SITE_TEMPLATES): BoardTemplate | undefined =>
  list.find((t) => t.key === key && !t.retired);

/** The option's label: Blank names its columns ("Blank: To do, Doing, Done"), the others their name. */
export const templateOptionLabel = (t: BoardTemplate): string =>
  t.key === BLANK_TEMPLATE ? `${t.name}: ${t.columns.map((c) => c.name).join(", ")}` : t.name;

/** The preview under the picker, in three sentences: the description, the columns, the starter cards. */
export function templatePreview(t: BoardTemplate): string[] {
  const n = t.cards.length;
  return [
    t.description,
    `Columns: ${t.columns.map((c) => c.name).join(", ")}.`,
    n === 0 ? "Starts with no cards." : `Starts with ${n} card${n === 1 ? "" : "s"}. You can change or archive any of them.`,
  ];
}

// ---------------------------------------------------------------- the rules

const KEY = /^[a-z]+(?:-[a-z]+)*$/;

/** The board's name rule for one piece of text: trimmed, visible, 1..max, no line break, control or blank-looking character. */
function textProblem(what: string, s: unknown, max: number): string | null {
  if (typeof s !== "string" || s !== s.trim() || isBlankText(s)) return `${what} can't be empty or start or end with a space`;
  if (s.length > max) return `${what} maxes out at ${max} characters`;
  const p = nameCharsProblem(s);
  if (p === NAME_BAD_CHARS || p === NAME_BLANK_CHARS) return `${what}: ${p}`;
  return null;
}

/**
 * The first problem with a template, as a sentence, or null: a key of lowercase words joined by hyphens; a name with
 * the board name's rule (1..80); a description of at most 140; 1..12 columns, each name with the column name's rule
 * (1..40), any number of them `done` (none included, as a board allows today); 0..30 cards, each title with the card
 * title's rule (1..200, one line), each body at most 2000, each `column` a whole number inside the list.
 */
export function checkTemplate(t: BoardTemplate): string | null {
  if (typeof t.key !== "string" || !KEY.test(t.key)) return "A template key is lowercase words joined by hyphens";
  const name = textProblem("A template name", t.name, BOARD_NAME_MAX);
  if (name) return name;
  if (typeof t.description !== "string" || t.description.length > TEMPLATE_DESCRIPTION_MAX) {
    return `A template description maxes out at ${TEMPLATE_DESCRIPTION_MAX} characters`;
  }
  if (!Array.isArray(t.columns) || t.columns.length < 1 || t.columns.length > MAX_COLUMNS_PER_BOARD) {
    return `A template has 1 to ${MAX_COLUMNS_PER_BOARD} columns`;
  }
  for (const c of t.columns) {
    const p = textProblem("A column name", c.name, COLUMN_NAME_MAX);
    if (p) return p;
    if (c.done !== undefined && c.done !== true) return "A column's done flag is true or left out";
  }
  if (!Array.isArray(t.cards) || t.cards.length > TEMPLATE_CARDS_MAX) return `A template has at most ${TEMPLATE_CARDS_MAX} cards`;
  for (const k of t.cards) {
    const p = textProblem("A card title", k.title, CARD_TITLE_MAX);
    if (p) return p;
    if (k.body !== undefined && (typeof k.body !== "string" || k.body.length > TEMPLATE_BODY_MAX)) {
      return `A starter card's text maxes out at ${TEMPLATE_BODY_MAX} characters`;
    }
    if (!Number.isInteger(k.column) || k.column < 0 || k.column >= t.columns.length) return "A card's column must be one of the template's columns";
  }
  return null;
}

/** Cards in the order a column holds them: the template's cards of column `i`, in the order given. */
export const templateCardsIn = (t: BoardTemplate, i: number) => t.cards.filter((k) => k.column === i);

// What: SPACES-SPEC S1 (research folder `people-and-agents-platform/SPACES-SPEC.md` 1.2-1.4), the spaces registry: the
// site's top-level parts (WORK, LIBRARY, FORUMS, GLOSSARY since 2026-12-06, TABLES, GAMES, in the owner's order), which of them are built (`live`),
// their address roots, their pixel icons, and the one function that says which space a notification belongs to
// (`spaceOfNotification`), plus the pure rules the spine draws from (`spaceOfPath`, `spaceMarks`, `badgeText`).
// Why: the owner (TG 36902/36904/36906/36908, PLAN "Decided 2026-12-03 evening") wants separate spaces instead of every
// feature jammed onto one page, a space shown only when it is built (no dead buttons). One list, read by the web's spine,
// its unread marks and the browser check, so a new space is one entry plus its own pages (spec 1.4).
// How to tell it works: `npm test -w packages/shared` (test/spaces.test.ts); in the browser, apps/web/e2e/spaces.mjs.
// What makes it stale: a space's slice landing (flip its `live` to true and give it a list in the web's rail), or a new
// notification kind (map it in spaceOfNotification: its prefix names its space; anything unmapped is WORK).
// (No import from ./index.js: index re-exports this file, and a cycle would read its constants before they exist.)

export type SpaceId = "work" | "library" | "forums" | "glossary" | "tables" | "games" | "people";

/** How a space's unread mark reads on the spine (spec 1.2): a number for WORK, a word or a dot for the others. */
export type SpaceMarkStyle = { kind: "count" } | { kind: "word"; word: string } | { kind: "dot" };

export interface Space {
  id: SpaceId;
  /** The word on the spine, in pixel font. */
  label: string;
  /** The accessible name's first word ("Work, 3 unread"). */
  name: string;
  /** A 12 x 12 pixel icon: one string per row, "#" drawn in the link's colour, "." empty. */
  icon: readonly string[];
  /** The space's landing address. */
  root: string;
  /** Every address prefix that is this space (the root's own subtree is always included). */
  paths: readonly string[];
  /** The owner's menu order (WORK, LIBRARY, FORUMS, TABLES, GAMES). */
  order: number;
  /** Built and shown on the spine. `false` keeps it off the spine entirely (no "coming soon" buttons). */
  live: boolean;
  mark: SpaceMarkStyle;
}

export const SPACES: readonly Space[] = [
  {
    // The word reads WORKSPACE since 2026-12-08 (Jason TG 37955/37957; the spine stacks it WORK over SPACE); id, routes,
    // name and data-space stay "work".
    id: "work", label: "WORKSPACE", name: "Work", root: "/workspace", paths: ["/workspace", "/r/", "/browse"], order: 1, live: true,
    mark: { kind: "count" },
    icon: [
      "............",
      "....####....",
      "....#..#....",
      "############",
      "#..........#",
      "#..........#",
      "#####..#####",
      "#....##....#",
      "#..........#",
      "#..........#",
      "############",
      "............",
    ],
  },
  {
    id: "library", label: "LIBRARY", name: "Library", root: "/library", paths: ["/library"], order: 2, live: true, // L1b (2026-12-04)
    mark: { kind: "dot" },
    icon: [
      "............",
      ".####..####.",
      ".#..#..#..#.",
      ".#.##..##.#.",
      ".#..#..#..#.",
      ".#.##..##.#.",
      ".#..#..#..#.",
      ".#.##..##.#.",
      ".#..#..#..#.",
      ".##########.",
      ".....##.....",
      "............",
    ],
  },
  {
    // SPACES-SPEC F2 (2026-12-04): live (the categories, a category's threads, a thread, search: apps/web/src/forums/).
    id: "forums", label: "FORUMS", name: "Forums", root: "/forums", paths: ["/forums"], order: 3, live: true,
    mark: { kind: "dot" },
    icon: [
      "............",
      "#######.....",
      "#.....#.....",
      "#.###.#####.",
      "#.....#...#.",
      "###.###.#.#.",
      "..#.#.#...#.",
      "..##..#####.",
      ".......#.#..",
      ".......##...",
      "............",
      "............",
    ],
  },
  {
    // GLOSSARY (2026-12-06, the owner: "a terminology tab"): live (search, A-Z, a term's page, suggestions:
    // apps/web/src/glossary/). Beside LIBRARY and FORUMS, the other places people read. No unread mark: nothing in it
    // notifies (a decided suggestion shows on MY SUGGESTIONS).
    id: "glossary", label: "GLOSSARY", name: "Glossary", root: "/glossary", paths: ["/glossary"], order: 4, live: true,
    mark: { kind: "dot" },
    icon: [
      "............",
      "...####.....",
      "..#....#....",
      ".#..##..#...",
      ".#.#....#...",
      ".#......#...",
      "..#....#....",
      "...####.#...",
      ".........#..",
      "..........#.",
      "...........#",
      "............",
    ],
  },
  {
    // SPACES-SPEC TT1 (2026-12-04): live (the TABLETOP list and the table page, apps/web/src/components/Tabletop*.tsx).
    id: "tables", label: "TABLES", name: "Tables", root: "/tabletop", paths: ["/tabletop"], order: 5, live: true,
    mark: { kind: "word", word: "TURN" },
    icon: [
      ".....##.....",
      "...##..##...",
      ".##......##.",
      "#....##....#",
      "#...#..#...#",
      "#..#....#..#",
      "#.#......#.#",
      "##########.#",
      ".##......##.",
      "...##..##...",
      ".....##.....",
      "............",
    ],
  },
  {
    // SPACES-SPEC G2 (2026-12-04): live (the lobby, NEW GAME and the match page, apps/web/src/games/).
    id: "games", label: "GAMES", name: "Games", root: "/games", paths: ["/games"], order: 6, live: true,
    mark: { kind: "word", word: "MOVE" },
    icon: [
      "............",
      ".....##.....",
      "....####....",
      "....####....",
      ".....##.....",
      "....####....",
      ".....##.....",
      ".....##.....",
      "....####....",
      "...######...",
      "..########..",
      "............",
    ],
  },
  {
    // PEOPLE (2026-12-06, the owner: "There's no listing of people that are on ... A directory or something"): live
    // (the directory, its AGENTS tab and INVITE TO A ROOM, apps/web/src/people/). Last in the menu: the owner's five keep
    // their order.
    id: "people", label: "PEOPLE", name: "People", root: "/people", paths: ["/people"], order: 7, live: true,
    mark: { kind: "dot" },
    icon: [
      "............",
      "..##....##..",
      ".####..####.",
      ".####..####.",
      "..##....##..",
      "............",
      ".####..####.",
      "######.#####",
      "######.#####",
      "######.#####",
      "............",
      "............",
    ],
  },
];

/** The spaces on the spine: built ones only, in the owner's order. */
export function liveSpaces(spaces: readonly Space[] = SPACES): Space[] {
  return spaces.filter((s) => s.live).sort((a, b) => a.order - b.order);
}

/** The space an address belongs to, or undefined (Home "/", personal pages, anything else is no space). */
export function spaceOfPath(pathname: string, spaces: readonly Space[] = SPACES): SpaceId | undefined {
  for (const s of spaces) {
    for (const p of [s.root, ...s.paths]) {
      const bare = p.endsWith("/") ? p.slice(0, -1) : p;
      if (pathname === bare || pathname.startsWith(`${bare}/`)) return s.id;
    }
  }
  return undefined;
}

/**
 * Which space a notification kind belongs to (spec 1.2, the spine's marks). Today's kinds (`NOTIFICATION_KINDS`:
 * mentions, cards, moderation, removed pictures) all happen in rooms, so WORK. The later spaces' kinds are named by a
 * prefix that says their space: `library.review_request`, `forum.reply` / `forum.mention`, `table.turn`,
 * `match.challenge` / `match.turn` / `match.finished`. Anything unknown is WORK (rooms are where everything lived first).
 */
export function spaceOfNotification(kind: string): SpaceId {
  const prefix = kind.split(".")[0];
  if (prefix === "library") return "library";
  if (prefix === "forum") return "forums";
  if (prefix === "table") return "tables";
  if (prefix === "match") return "games";
  return "work";
}

/** "99+" past 99, the room list's rule. */
export function badgeText(n: number): string {
  return n > 99 ? "99+" : String(n);
}

export interface SpaceMark {
  space: SpaceId;
  /** WORK: rooms and DMs unread. */
  count?: number;
  /** The word under the space's own word (TURN, MOVE), or undefined for a dot. */
  word?: string;
  /** The link's whole accessible name ("Work, 3 unread", "Forums, unread", "Tables, your turn"). */
  label: string;
}

/**
 * The spine's marks (spec 1.2), from what the shell already holds: the room list's unread counts (WORK's number) and
 * the kinds of my unread notifications (grouped by spaceOfNotification; WORK's number never counts them, they are
 * already in its rooms). Only live spaces get a mark; a space with nothing unread gets none.
 */
export function spaceMarks(
  input: { roomUnread: readonly number[]; unreadKinds?: readonly string[] },
  spaces: readonly Space[] = SPACES,
): Partial<Record<SpaceId, SpaceMark>> {
  const out: Partial<Record<SpaceId, SpaceMark>> = {};
  const live = liveSpaces(spaces);
  const kinds = new Set((input.unreadKinds ?? []).map(spaceOfNotification));
  for (const s of live) {
    if (s.mark.kind === "count") {
      const n = input.roomUnread.reduce((a, b) => a + (b > 0 ? b : 0), 0);
      if (n > 0) out[s.id] = { space: s.id, count: n, label: `${s.name}, ${badgeText(n)} unread` };
    } else if (kinds.has(s.id)) {
      const word = s.mark.kind === "word" ? s.mark.word : undefined;
      const said = s.id === "tables" ? "your turn" : s.id === "games" ? "your move" : "unread";
      out[s.id] = { space: s.id, word, label: `${s.name}, ${said}` };
    }
  }
  return out;
}

/** The phone's ☰ carries a dot when a live space other than the one whose list the drawer shows has a mark. */
export function otherSpacesUnread(marks: Partial<Record<SpaceId, SpaceMark>>, listSpace: SpaceId): boolean {
  return Object.values(marks).some((m) => m && m.space !== listSpace);
}

/**
 * A tap on a spine entry (spec 1.2). In the phone's drawer, a tap on another space switches the drawer's list to it
 * without closing the drawer (so a person can look in TABLES and pick a table); a tap on the space whose list is
 * already showing, or any tap outside the drawer, follows the link.
 */
export function spineTapAction(input: { inDrawer: boolean; tapped: SpaceId; listSpace: SpaceId }): "switch" | "navigate" {
  return input.inDrawer && input.tapped !== input.listSpace ? "switch" : "navigate";
}

# UX walk: the standing checklist

What: the list a fresh-eyes walk of the web app goes through, page by page, and the one item on it that is measured by a
script (negative space). Why: the owner opened pages on a laptop and found them in a narrow centred column with empty
space either side (2026-12-09), and asked that negative space become a standing item, measured, not eyeballed. How to
tell it works: `apps/web/e2e/fill-walk.mjs` runs to its report and the flagged pages match what the screenshots show.
What makes it stale: a new top-level page the script's `pages()` list doesn't visit, or the shell's classes moving
(`aside.rail-left`, `aside.rail-right`, `main`, `header.roomhead`).

## The checklist (one line each)

Walk every top-level page and its main sub-pages at 390 (phone), 1280, 1440 and 1920 wide, and look for:

1. **Sized wrong**: a control, picture or box too big or too small for what it holds (a 44 px tap target on a phone is the floor).
2. **Missing buttons**: a page you can reach but not leave, or an action the page talks about with no control for it.
3. **Broken interfaces**: a control that does nothing, a form that won't send, a panel that won't close, a page that throws.
4. **Weird load screens**: a picture or LOADING… that hangs, flashes, or covers a page that has already drawn.
5. **Off-design or inconsistent naming**: the same thing called two names (MY AGENTS / YOUR AGENTS), a page without the spine when its neighbours have it, a heading in another voice.
6. **Content spilling off the side**: sideways scroll at any width, or content cut off past the right edge (the script's SPILL).
7. **Console errors**: anything red in the console, page errors, 5xx answers (the script's ERR; a known one is listed below).
8. **Negative space**: the page's content uses too little of a wide screen (the script's FILL and BAND, defined next).

## Negative space, measured

At viewport widths **1280, 1440 and 1920**:

- **Available width** = the screen's width right of the left rail (the spine and its list, `aside.rail-left`). On a page
  with no rail (YOUR AGENTS, PROFILE, a Corner), the whole screen width.
- **Content** = the union of visible content boxes in the app's main area: `<main>`, plus the member panel
  (`aside.rail-right`) where it shows. A content box is text, a control or picture, or a box with its own background,
  border or shadow; plain layout wrappers don't count, nor fixed overlays (a modal, the floating chat), nor what a scroll
  box hides. The centre's header strip (`header.roomhead`: the page's name and the bell, which sits at the far right on
  every page) is chrome like the spine and is left out.
- **fill** = (right edge − left edge of the content) ÷ available width. **Flag fill < 0.70.**
- **Dead band** = the empty px between the rail and the content's left edge, and between the content's right edge and
  the screen's. **Flag a dead band of 200 px or more on either side.**

At **390** only sideways scroll is checked (SPILL: the document scrolls sideways, or content lies past the right edge
without a scroll box clipping it).

Limits of the measure: it measures span, not density. A page with a heading on the left and one button on the far right
reads as full even if the middle is empty (`library-mine` in an empty account). Empty states fill less than full pages,
so the script makes a room, a board with a card, a doc, two messages and an agent first; a page that is still an empty
state (no public rooms, a forum category with no threads) should be read with that in mind.

## Running it

```
npm ci                                  # once per checkout
npm run build -w packages/shared        # once, so the web build can resolve @commons/shared
node apps/web/e2e/fill-walk.mjs         # about 2 minutes plus the build
FILL_WALK_WIDTHS=1440 FILL_WALK_ONLY=home,your-agents node apps/web/e2e/fill-walk.mjs   # a subset
```

It starts its own dev API on PGlite in a temp folder and a `vite preview` on free ports (never a protected one), signs a
fresh person up through the API from inside the page (a generated password, never typed into a field), makes the
content above, then walks every page in one headless Chrome. It writes `apps/web/e2e/out/fill-walk/<width>-<page>.png`
and `report.md` (desktop rows worst fill first, then the 390 rows, console errors, and pages not measured), and prints the
same. It exits 0 whatever it finds (a report, not a gate) and 1 only when the app never loads. Never commit `out/`.

The table's **likely cap** column names the CSS rule (selector and `max-width` / `width`) on the biggest block in `<main>`
that is narrower than its parent: the first place to look. Read every 1440 screenshot before writing notes; a number
without a look is half the item.

## Known noise

- YOUR AGENTS logs one console error on every load: `401 (Unauthorized) (/mcp)`. That is the page's probe of `/mcp` with
  the cookie (401 JSON means the MCP server is up; `agents.mjs` asserts it). Not a bug, but it reads as one in the console.

## Walk of 2026-12-09 (branch `ux-walk`): the flagged pages, eyes on at 1440

| page | fill 1280 / 1440 / 1920 | what the empty space looks like at 1440 | likely cap |
|---|---|---|---|
| profile (`/profile`) | 0.33 / 0.29 / 0.22 | A 420 px form box centred on a bare navy screen, 510 px empty each side; no spine. | `styles.css` `.box { max-width: 420px }` inside `.center-page` (place-items: center) |
| your-corner (`/u/<me>`) | 0.50 / 0.44 / 0.33 | The Corner's banner, card and lists in a 640 px column, 400 px empty each side; no spine. | `components/Profiles.css:62` `.profile-box { max-width: 640px }` on `.box` |
| message-requests (`/requests`) | 0.50 / 0.44 / 0.33 | One 640 px box floating in the middle of the screen, vertically centred, nothing else; no spine. | `components/Profiles.css:159` `.dm-requests { max-width: 640px }` on `.box` |
| your-agents, its PERMISSIONS (`/agents`) | 0.59 / 0.53 / 0.40 | The intro text and the agent card in a 760 px column, 340 px empty each side; no spine. | `pages/Agents.css:5` `.agents-wrap { max-width: 760px; margin: 0 auto }` |
| agents-connect (`/agents/connect`) | 0.59 / 0.53 / 0.40 | Same 760 px column, the guide picker in a box; the lower half of the screen empty. | `pages/Agents.css:5` `.agents-wrap` (the page is `.agents-page.connect-page`) |
| browse-rooms (`/browse`) | 0.48 / 0.42 / 0.29 | One line of empty-state text at top left; the centre and the 240 px member column empty. Partly an empty state (no public rooms). | No max-width: the empty member panel (below) plus a one-line empty state |
| forum-category (`/forums/c/announcements`) | 0.49 / 0.42 / 0.30 | Three lines at top left, 650 px empty to the right. Partly an empty state (no threads). | `forums/Forums.css:29` `.fx-category { max-width: 860px }` |
| forums, glossary, glossary-term | 0.86 / 0.74 / 0.53 (BAND at 1440 and 1920) | The category cards and the glossary's term cards stop at 860 px, left-aligned; a 274 px strip of bare navy on the right at 1440, 754 px at 1920. | `forums/Forums.css:29` `.fx-home … { max-width: 860px }`; `glossary/Glossary.css:13` `.gl-home, .gl-term { max-width: 860px }` |
| home, workspace, tabletop | 0.72 / 0.76 / 0.83 (BAND) | The centre is used, but a 240 px member-panel column stands empty at the right (its background and left border drawn, nothing in it): no room is open. | `pages/HomePage.tsx:680` renders `aside.rail-right` everywhere but library, games, forums, glossary and people; `styles.css:24` `--rail-right: 240px`. Tabletop's form also sits in `components/Tabletop.css:10` `.start-table { max-width: 420px }` |

Passed at every width (fill ≥ 0.70, no band ≥ 200 px, no spill): room, board, card (a modal over the board: the
measure reads the board behind it), docs, doc, polls, library, library-mine, games, people. No page spilled sideways at
390. Not measured: the admin pages (`/admin` shows the not-found page to a person who isn't a site admin).

## Wide pages, 2026-12-09 (branch `wide-pages`): the same pages after

| page | fill 1280 / 1440 / 1920 before → after | what changed |
|---|---|---|
| profile | 0.33 / 0.29 / 0.22 → 0.91 / 0.81 / 0.73 | From 1100 px the box is up to 1160 px (1400 from 1700) in two columns: the card's fields and SAVE, then PASSWORD AND SIGN-IN and the rest. The sign-in card (`.box`) stays 420. |
| your-corner | 0.50 / 0.44 / 0.33 → 0.91 / 0.81 / 0.73 | The card (every profile tab) up to 1160 / 1400 px; ABOUT puts the Corner beside LINKS, ROOMS, AGENTS; the cover strip 220 px tall. |
| message-requests | 0.50 / 0.44 / 0.33 → 0.91 / 0.81 / 0.73 | The box up to 1160 / 1400 px, its sentence kept to 78ch. |
| your-agents (+ PERMISSIONS) | 0.59 / 0.53 / 0.40 → 0.94 / 0.83 / 0.73 | Up to 1200 px (1400 from 1700); each card in two columns, the agent, facts and buttons on the left, PERMISSIONS / HOW TO CONNECT / WEBHOOK on the right; NEW AGENT beside CONNECT AN AGENT. |
| agents-connect | 0.59 / 0.53 / 0.40 → 0.94 / 0.83 / 0.73 | The words in a left column beside the guides. |
| browse-rooms | 0.48 / 0.42 / 0.29 → 0.96 / 0.97 / 0.98 | No member panel with no room open; the empty state is the empty-rooms picture and + NEW ROOM in a framed panel. |
| forum-category | 0.49 / 0.42 / 0.30 → 0.96 / 0.95 / 0.81 | Up to 1100 px (1320 from 1700); an empty category shows the FORUMS picture and + NEW THREAD or ALL CATEGORIES in a framed panel. |
| forums, glossary, glossary-term | 0.86 / 0.74 / 0.53 → 0.96 / 0.95 / 0.81 | Up to 1100 / 1320 px; categories and term rows two across (three from 1700); a term's RELATED and suggestion buttons in a panel beside the meaning (kept to 75ch). A thread keeps 860 px. |
| home, workspace, tabletop | 0.72 / 0.76 / 0.83 → 0.96 / 0.97 / 0.98 | The member panel is left out (`.app.no-right`) when no room is open and it would list nobody. |

Still flagged: BAND only, at 1920 (260 px each side on the no-spine pages, 294 px right of the forums and glossary):
left on purpose, a 1400 / 1320 px column is as wide as these pages read well. No page spills sideways at 390; the phone
layouts are unchanged except the two empty states (picture and button now, as home's).

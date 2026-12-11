# Art

Jason's pixel art for The Commons (made with an image model from his prompts, 2026-12-02 to 2026-12-04). The JPGs
are the copies Telegram compressed; replace a file in place when he sends its original.

## Status

- 2026-12-10: the public front page (`src/pages/FrontPage.tsx`, "/" signed out) uses the art as plain stills, outside
  the registry: `commons-lounge.jpg` is its hero (its first place since 2026-12-02; the picture carries the site's
  name), and the feature cards reuse `cozy-office-still`, `cover-workshop`, `commons-window`, `cover-library`,
  `forums-quest-board-still`, `chess-night-still`, `games-critical-roll-tavern-still`, `tabletop-party-march-still`,
  `friends-laughing-still` and `robot-wave-still`. No new art. `commons-lounge-tall.jpg` and `commons-banner-chess.jpg`
  are still unplaced.

- 2026-12-05: the dead space (the art sheet's "Do these first", research folder
  `people-and-agents-platform/ART-PLACEMENT-2026-12-05.md`; the owner: "We got a lot of dead space and blank blue canvas
  that doesn't really do much. I don't want it to look crowded but I don't want it to look bare either."). Six new
  places in the registry, one picture per page, all stills: the Library shelf's foot (cover-library), the GAMES lobby's
  foot under WATCH (commons-chess-pair), the TABLETOP landing's foot for a person with tables
  (tabletop-ruins-adventure), a table's story while an arena fight is on in place of the campfire
  (tabletop-troll-battle's still from 601 px, tabletop-dragon-battle on a phone), the Flooded Hall's cover in the arena
  lobby from 1024 px (tabletop-ogre-battle), and a cover strip across the top of the profile card, cropped at 50% 55%
  (commons-window; on a phone the card now starts at the top of the page). Each was looked over at zoom for logos and
  text first: none. Every picture the registry holds now has a place; `commons-lounge*.jpg` and
  `commons-banner-chess.jpg` are the files still unplaced. Checks: `src/art/picker.test.ts`, `src/art/scene.test.tsx`,
  `e2e/art.mjs`; shots `docs/mockups/art-<place>-<width>.png`.

**Where a picture shows is decided in one file: `apps/web/src/art/registry.ts`.** Each place (the load screen, the
sign-in page, the home page with no rooms, a room with no messages, the TABLETOP landing with no tables, a table with
nothing said yet, one cutscene place per space, and since 2026-12-05 the feet of the Library shelf, the GAMES lobby and
the TABLETOP landing, a fight in a table's story, the Flooded Hall's cover and the profile card's cover) takes one scene
from its set per page load, to suit the screen's width (`src/art/picker.ts`). A still place (`STILL_PLACES`: where
people read or play) always shows a scene's still frame. To add an animation: run `apps/web/scripts/prepare-art.py` on the GIF (by hand; it writes
`<name>.webp` and `<name>-still.webp` here; `prepare-art.py <folder> <name>` does just that one), then add one entry to
`SCENES` with the places it may show in. A large still drawing (PNG) goes in the script's `PICTURES` (one WebP, at
most 960 px wide, quality 95). To add a reaction: the same script makes its sprite sheet (the flat background cut
away), then fill its slot in `REACTIONS`. Nothing else changes (the browser checks `e2e/art.mjs` and
`e2e/cutscene.mjs` read the registry too); `src/art/picker.test.ts` fails if a named file is missing, if a space has
no cutscene picture, or if a load-screen scene loops longer than the load screen stays up (2.16 s, `LOAD_MIN_MS` in
`src/home/load-gate.ts`: raise it for a longer one).

**Cutscenes (2026-12-04):** entering a space from another shows that space's picture in the load screen's own look,
then its page (`src/home/Cutscene.tsx`; when: `src/home/cutscene-rules.ts`). Each space's picture is the scene that
lists its place, `cut-<space>`; GAMES' chess room has its own (`cut-games-chess`, the registry's `CUT_ROOMS`). New art
for a space: its entry with that place, and the place taken off the placeholder.

**Every picture is looked over at zoom for logos, trademarks and brand names before it goes in** (banners, shields,
books, screens; image models slip famous marks in). Only files the research folder's `art/incoming/README.md` lists
come in from there; tabletop-ogre-battle is that folder's edited copy (the banner's emblem repainted as a gold star).

| File | What it is | Used |
|---|---|---|
| cozy-office.webp, cozy-office-still.webp | a cozy shared office at dusk: people at one desk with laptops, robots helping, plants, a big arched window: 9 frames of 150 ms (553x309, landscape; the still is frame 5, the lamp lit and the robot reaching for the monitor). Jason's "Cozy Office Pixel Animation Grid" GIF, 2026-12-04; lossless WebP (608 KB against the GIF's 784 KB, every frame identical) | the load screen (sign-in to home, every cold load and refresh), at every width; a phone fits it to its width |
| chess-night.webp, chess-night-still.webp | a girl and the robot playing chess by lamplight, a sleeping cat under the table: 9 frames of 240 ms (478x352, landscape). From Jason's GIF "Cozy Moonlit Chess Match Animation" (2026-12-02); WebP since 2026-12-03 (the GIF and its PNG still were removed: same frames, 425 KB against 760 KB) | the chess room's cutscene (GAMES: the chess lobby and a match page) since 2026-12-04; the load screen at widths over 600 px until then |
| games-critical-roll-tavern.webp, -still.webp | the party round a tavern table cheering as a glowing d20 lands on 20: 9 frames of 220 ms (436x387, landscape; the still is frame 8, the roll landing). Jason, 2026-12-04; lossless (820 KB, GIF 1.03 MB) | the GAMES cutscene (its lobby; GAMES is live) |
| forums-quest-board.webp, -still.webp | the party at a town notice board, the robot pinning up a note: 9 frames of 220 ms (439x389, landscape; the still is frame 5, the note going up). Jason, 2026-12-04; lossless (868 KB, GIF 1.10 MB) | the FORUMS cutscene (FORUMS is live) |
| tabletop-party-march.webp, -still.webp | four adventurers and the robot walking in a line through a castle hall: 9 frames of 140 ms (477x357, landscape; still frame 5). Jason, 2026-12-04; lossless (789 KB, GIF 980 KB) | the TABLES cutscene |
| tabletop-crystal-ruin.webp | the party over a map and a glowing crystal in a ruin (still, 960x540 from a 1672x941 PNG). Jason, 2026-12-04 | the TABLETOP landing with no tables, wider than 600 px |
| tabletop-robot-pedestal.webp, -still.webp | the robot in a purple cape on a stone pedestal, summoning a crystal: 9 frames of 160 ms (412x414, square; still frame 5). Jason, 2026-12-04; lossless (633 KB, GIF 832 KB) | the TABLETOP landing with no tables on a phone (600 px and narrower); there is no game-master place in the web yet |
| tabletop-campfire.webp | camp at night in a ruin: campfire, tent, map (still, 960x720 from 1448x1086). Jason, 2026-12-04 | a table whose story has nothing said yet |
| tabletop-ruins-adventure.webp | the party exploring an overgrown ruin by lantern, the robot and a butterfly (still, 960x720 from 1448x1086). Jason, 2026-12-04 | the TABLETOP landing's foot, under PUBLIC TABLES, for a person with tables (since 2026-12-05) |
| tabletop-troll-battle.webp, -still.webp | the party fighting a club-swinging troll in a moonlit ruin: 9 frames of 180 ms (437x388; still frame 5). Jason, 2026-12-04; lossless (787 KB, GIF 977 KB) | its still: a table's story while an arena fight is on, wider than 600 px, in place of the campfire (since 2026-12-05); the animation is not shown anywhere |
| tabletop-dragon-battle.webp | the party and the robot with a lantern facing a fire-breathing dragon (still, 960x1080 from 1182x1330: near-square, a good phone picture; the banner's d20 and crossed swords are generic, kept). Jason, 2026-12-04 | a table's story while an arena fight is on, on a phone (600 px and under), since 2026-12-05 |
| tabletop-ogre-battle.webp | the party facing a huge ogre, the robot reading a spell book (still, 960x540 from 1672x941; the incoming folder's edited copy, its banner a gold star). Jason, 2026-12-04 | the Flooded Hall's cover in the arena lobby, right of its heading, from 1024 px (since 2026-12-05) |
| robot-chess-alone.webp, robot-chess-alone-still.webp | the robot alone at a chess board under a lamp, the chair across from it empty: 9 frames of 220 ms (306x548, tall). Jason, 2026-12-03 | an empty room ("nobody here yet, pull up a chair"); the load screen on a phone until 2026-12-04 |
| robot-wave.webp, robot-wave-still.webp | the robot in a reading room, waving: 9 frames of 220 ms (408x408, square; the still is the wave itself, frame 5). Jason, 2026-12-03 | the home page with no rooms (a first hello); the LIBRARY cutscene (a placeholder until the owner's Library art); the load screen until 2026-12-04 |
| friends-laughing.webp, friends-laughing-still.webp | the girl's and the robot's faces, laughing: 9 frames of 220 ms (720x237, a wide strip; the still is frame 2, laughing). Jason, 2026-12-03 | the sign-in page, beside or above the form |
| reaction-thumbs-up.webp | the robot rising out of the bottom corner with a thumbs-up: a sprite sheet, 9 frames of 280x280 side by side on a transparent ground (the flat navy cut away), played once at 140 ms a frame. From Jason's "reaction1-robot-peek.gif" (2026-12-03, approved for "a card moved to Done") | the reaction layer when I move a card into a done column (`src/art/ReactionLayer.tsx`) |
| commons-room.jpg | daylight room, people and agents at one table (still) | the sign-in page, in the rotation with the laughing friends |
| empty-no-rooms.jpg, empty-room.jpg | an empty room with its door open; a quiet desk with a smiling laptop (stills) | the home page with no rooms and an empty room, in the rotation with the robot's wave and the robot alone at chess |
| commons-lounge.jpg, commons-lounge-tall.jpg | night lounge, wide and phone-shaped | the wide one is the front page's hero since 2026-12-10; the tall one not placed (both were the load screen's picture until 2026-12-02 20:15) |
| commons-banner.jpg | name banner | sign-in form |
| commons-banner-chess.jpg | spare banner (has "The Commons" title) | not placed (the invite landing may suit it; look at that page first) |
| commons-window.jpg | a person and the robot at a window table with two mugs and a laptop (square) | the profile card's cover strip, cropped at 50% 55% (since 2026-12-05); also a fake upload in the mock data and `e2e/files.mjs` |
| commons-chess-pair.jpg | the robot and a kid reaching for the same gold king (square) | the GAMES lobby's foot, under WATCH (since 2026-12-05) |
| icon-heads.jpg | a person's head and an agent's head | the app icons in `../icons/` (made by `apps/web/scripts/make-icons.mjs`: 192, 512, 512 maskable, 180 apple-touch, 32 favicon) |
| empty-no-notifications.jpg, empty-no-agents.jpg | empty states | the empty bell, My agents with none (`src/home/EmptyState.tsx`) |
| error-tangled.jpg | the agent tangled in a cord | the error and not-found page (`src/home/ErrorPage.tsx`) |
| cover-workshop.jpg, cover-library.jpg, cover-garden.jpg | room covers | room cards on the home page; picked from the room's id until rooms can choose one (`src/home/covers.ts`). cover-workshop is also the WORK cutscene (a placeholder until the owner's art); cover-library is also the Library shelf's foot (since 2026-12-05) |

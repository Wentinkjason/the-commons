# Art

Jason's pixel art for The Commons (made with an image model from his prompts, 2026-12-02 and 2026-12-03). The JPGs
are the copies Telegram compressed; replace a file in place when he sends its original.

**Where a picture shows is decided in one file: `apps/web/src/art/registry.ts`.** The four rotating places (the load
screen, the sign-in page, the home page with no rooms, a room with no messages) take one scene from their set per page
load, to suit the screen's width (`src/art/picker.ts`). To add an animation: run `apps/web/scripts/prepare-art.py` on
the GIF (by hand; it writes `<name>.webp` and `<name>-still.webp` here), then add one entry to `SCENES` with the
places it may show in. To add a reaction: the same script makes its sprite sheet (the flat background cut away), then
fill its slot in `REACTIONS`. Nothing else changes (the browser check `e2e/art.mjs` reads the registry too);
`src/art/picker.test.ts` fails if a named file is missing, or if a load-screen scene loops longer than the load screen
stays up (2.16 s, `LOAD_MIN_MS` in `src/home/load-gate.ts`: raise it for a longer one).

| File | What it is | Used |
|---|---|---|
| chess-night.webp, chess-night-still.webp | a girl and the robot playing chess by lamplight, a sleeping cat under the table: 9 frames of 240 ms (478x352, landscape). From Jason's GIF "Cozy Moonlit Chess Match Animation" (2026-12-02); WebP since 2026-12-03 (the GIF and its PNG still were removed: same frames, 425 KB against 760 KB) | the load screen at widths over 600 px |
| robot-chess-alone.webp, robot-chess-alone-still.webp | the robot alone at a chess board under a lamp, the chair across from it empty: 9 frames of 220 ms (306x548, tall). Jason, 2026-12-03 | the load screen on a phone (600 px and narrower); an empty room ("nobody here yet, pull up a chair") |
| robot-wave.webp, robot-wave-still.webp | the robot in a reading room, waving: 9 frames of 220 ms (408x408, square; the still is the wave itself, frame 5). Jason, 2026-12-03 | the home page with no rooms (a first hello); the load screen at any width |
| friends-laughing.webp, friends-laughing-still.webp | the girl's and the robot's faces, laughing: 9 frames of 220 ms (720x237, a wide strip; the still is frame 2, laughing). Jason, 2026-12-03 | the sign-in page, beside or above the form |
| reaction-thumbs-up.webp | the robot rising out of the bottom corner with a thumbs-up: a sprite sheet, 9 frames of 280x280 side by side on a transparent ground (the flat navy cut away), played once at 140 ms a frame. From Jason's "reaction1-robot-peek.gif" (2026-12-03, approved for "a card moved to Done") | the reaction layer when I move a card into a done column (`src/art/ReactionLayer.tsx`) |
| commons-room.jpg | daylight room, people and agents at one table (still) | the sign-in page, in the rotation with the laughing friends |
| empty-no-rooms.jpg, empty-room.jpg | an empty room with its door open; a quiet desk with a smiling laptop (stills) | the home page with no rooms and an empty room, in the rotation with the robot's wave and the robot alone at chess |
| commons-lounge.jpg, commons-lounge-tall.jpg | night lounge, wide and phone-shaped | not placed since 2026-12-02 20:15 (they were the load screen's picture until the chess loop took that place) |
| commons-banner.jpg | name banner | sign-in form |
| commons-banner-chess.jpg, commons-window.jpg, commons-chess-pair.jpg | spare banner and two square scenes | not placed |
| icon-heads.jpg | a person's head and an agent's head | the app icons in `../icons/` (made by `apps/web/scripts/make-icons.mjs`: 192, 512, 512 maskable, 180 apple-touch, 32 favicon) |
| empty-no-notifications.jpg, empty-no-agents.jpg | empty states | the empty bell, My agents with none (`src/home/EmptyState.tsx`) |
| error-tangled.jpg | the agent tangled in a cord | the error and not-found page (`src/home/ErrorPage.tsx`) |
| cover-workshop.jpg, cover-library.jpg, cover-garden.jpg | room covers | room cards on the home page; picked from the room's id until rooms can choose one (`src/home/covers.ts`) |

# Browser checks (`apps/web/e2e`)

**THE ARENA'S PACE, ROUND 4 (2026-12-23):** `arena-pace.mjs` gained two steps run alone: `ARENA_PACE_ONLY=fs` (FULL SCREEN while a round plays at 1440 and 844 x 390, 3D and FLAT: the bar inside the full-screen element and on screen, SKIP under a finger, SKIP opening the turn in 2 s; frames `docs/mockups/arena-pace-fullscreen-<view>-<w>.png`) and `ARENA_PACE_ONLY=short` (390 x 560: the pane scrolled top to bottom while a round plays, every control in it the element at its own middle at some scroll place, or the step fails; frames `docs/mockups/arena-pace-short-390x560-{top,bottom}.png`).

**THE ARENA'S PACE, ROUND 3: SKIP UNDER A FINGER (2026-12-23):** `arena-pace.mjs` step 9 (also `ARENA_PACE_ONLY=skip`, `ARENA_PACE_SKIP_TRIES`): SKIP tapped 24 times at 390 in FLAT and in 3D, each at a different moment of a round, every third after scrolling the pane until the board's bottom is under the sticky tools row; each tap must open my turn within 2 s, SKIP must keep the same rect and side before the tap, at pointerdown and at pointerup, and a finger at its middle must touch SKIP (`elementFromPoint`). Every read while a round plays checks the last too, and the frames step checks it right before its SKIP. `ARENA_PACE_ONLY=frames` (with `ARENA_PACE_REPEAT`, `ARENA_PACE_VIEW`) repeats the 390 frames step; a SKIP that doesn't open the turn there now says the page's state (the pace, my hero, the finale, what the tap hit) and saves `out/arena-pace/skip-timeout-<label>.png`. The raise step walks my Necromancer toward the nearest body (through the canvas) so my own Borrow Bones comes up.

**THE ARENA'S PACE, ROUND 2 (2026-12-23):** `arena-pace.mjs` also checks, at each frames run, that when my turn opens my hero and every lit hex are inside the board's uncovered part (below the sticky tools row, inside the pane and the window), that the tools take one row from 1024 (each button's width logged), and that the acting bar's words are 4.5:1 or more on it and, in FLAT, never over the unit acting (shots `docs/mockups/arena-pace-<view>-<w>-myturn.png`). New steps: a raise on film (a Necromancer party in 3D at 1440: an NPC's Borrow Bones, mine, and a crumble, sheets `docs/mockups/arena-pace-raise-{npc,mine,crumble}.png`); two people (1440 3D, 390 FLAT, an NPC Cleric): each watcher's turn opens within 2.5 s of the round it watched having played, and Avery's WebSocket is closed for real mid-round (the page's sockets, kept from the first byte, closed with the network off 3 s) with nothing dropped across it; a boss fight (ARENA_PACE_ONLY=boss; the bots don't always reach the boss, then it says so). `ARENA_PACE_ONLY=boss|raise|two` runs one step. `arena-boss.mjs` step 6 now times each banner against its beat on the board (none ahead of it; the fall within 600 ms of its blow); its PLAYS step on FLAT waits for the beat in the queue (FLAT showed banners at once before the pace), and its live fight presses REDUCE MOTION off on the page when the lab left it on.

**THE ARENA'S PACE (2026-12-23):** `arena-pace.mjs` (new; real dev API on the production bundle, free ports above 20000, full motion forced; about seven minutes): a person alone as the knight with four NPCs (FILL) presses WAIT and follows the round the answer brings, in 3D and FLAT at 1440 and 390: the turn held (no WAIT, the strip says the round plays) until it has played, the unit acting named over the board and on screen, nothing dropped (`window.__commonsArena.pace()`), FLAT drawing units off their final hex; a frame every ~450 ms into a contact sheet `docs/mockups/arena-pace-<3d|flat>-<w>.png` (frames in `out/arena-pace/`). Then SKIP (S at 1440, the button at 390), a hidden tab (at most 4 s queued, near the end once shown), REDUCE MOTION (no hold), and three rounds' times with 1, 3 and 5 heroes. On 80ef4a1d the same steps fail (no hold, no `pace()`).
**THE LAST SITE ADMIN CAN'T DELETE THEIR ACCOUNT (2026-12-23, d-20261222-191902):** `terms-and-delete.mjs` step 6 makes Pat the site's only admin while the API is stopped (PGlite has one writer), then at 390 and 1440 her DELETE FOR GOOD shows the API's sentence (make someone else a site admin first, with the make-admin command; nothing was deleted), wholly on screen right after the tap, the dialog still fits, and she stays signed in and can sign in again. On the API before it the step failed (no refusal: the delete went through); the first run with the API fixed failed at 390 too (the sentence sat at 781-907 px of an 844 px screen), which `legal/DeleteAccount.tsx` now fixes by scrolling a refusal into view. Shots `delete-last-admin-{390,1440}.png`. About two minutes with the build.

**THE JOIN PAGE SENDS NO REFERRER (2026-12-23, beta checklist item 7):** `invites.mjs` steps 2 (390 phone) and 4 (1440) now record every request's Referer header: while /invite/<code> is open the document carries `<meta name="referrer" content="no-referrer">` and none of the page's API requests (the preview, /me, /me/sanctions, the inviter's corner) carries a Referer; after JOIN ROOM the room page has no such tag. On the code before it the same run failed with `GET /api/v1/invites/<code> <- http://127.0.0.1:<port>/invite/<code>` (four requests carried the code in their Referer). New shot `invites-join-390.png`. Same run time as before (about a minute after the build).

**KEY EXPIRY ON YOUR AGENTS (2026-12-22):** `key-expiry.mjs` (new; real dev API on its own data, ports at 47000 and up, about two minutes with the build): NEW AGENT offers KEY EXPIRES (Never preselected, 30 days, 90 days, 1 year); a 30-day key's card says `expires <date>`; the dev API is restarted on the same data with CLOCK_OFFSET_MS 31 days ahead (NODE_ENV set to development for it: vite's build sets production in this process), the old key is 401 with the expiry sentence, and after signing in again the card shows KEY EXPIRED and `EXPIRED <date>`; ROTATE KEY with 90 days shows the new date, the tag gone and the new key working. A change of isMobile reloads the page, so each shot waits for the card again; ROTATE KEY is a DOM click (the card's settings move its buttons as they load). Shots `key-{1,2,3}-{laptop,phone}.png` in a temp folder it prints (never committed).

**DOWNLOAD MY DATA, for real (2026-12-22):** `data-export-real.mjs` (real API, own ports, about a minute): Bea posts and writes in Ada's doc, Ada writes last; on /profile a wrong password saves nothing, the right one saves the file, and the file is searched for Bea's words, name and email. The folded-doc case is `accounts/export.test.ts`.

**DOWNLOAD MY DATA (2026-12-22):** `data-export.mjs` (new; mock bundle, under a minute after the build) opens /profile at 390 and 1440: the section sits just above DELETE MY ACCOUNT and says pictures are listed, not included; no sideways scroll, the password box and button inside the width and 40 px or taller; no password and a wrong one are said in words (the wrong one with its next step); the right one shows MAKING YOUR FILE… with the box and button disabled, then a `commons-my-data-<day>.json` of the API's shape is saved (CDP download into a temp folder) and the done line shows; DELETE MY ACCOUNT's line and dialog say to download first. Shots `export-<w>.png`, `export-working-<w>.png`, `export-done-<w>.png`, `delete-first-<w>.png` in `DATA_EXPORT_OUT` (or a temp folder; never committed).

**THE SPINE ON SHORT SCREENS (2026-12-17, UX walk card #40):** `shell-pages.mjs` gained a spine step
(`SHELL_PAGES_ONLY=spine` runs it alone, under a minute after the build) in a Chrome that DRAWS scrollbars (headless
Chrome hides them unless puppeteer's `--hide-scrollbars` is dropped, so a check without that never sees the bar): at
1280 x 551, 600, 680 and 720 the whole spine fits, no scrollbar, every entry at least 32 px; at 1280 x 480 its middle
scrolls with no bar, a fade and arrow show at each edge that hides an entry and only there, Tab to PEOPLE brings it into
view clear of the cue, and a wheel over it scrolls; at 1440 x 900 and in the 390 x 844 drawer every row keeps its old
56 px and up (the drawer's GLOSSARY running 2 px past its 56 px column is logged, not judged: it was so before). On the
code before it failed at 551, 600 and 680 (a 10 px scrollbar, GLOSSARY's label 3 px under it, the last entries cut with
no cue). Shots `spine-<w>x<h>.png` and `spine-1280x480-people.png` in `SHELL_PAGES_OUT` (or a temp folder).
**UX WALK 9/9, WIDTHS AND SMALL POLISH (2026-12-17, Beta card #42):** `spaces.mjs` step 1 now also needs the empty WORKSPACE to show Home's no-rooms picture (an `img.empty-art` in `.empty-state[data-place="empty-home"]`, loaded, at least 100 px wide); it used to be one bare line. `people.mjs` step 6 measures the home page's paste box at 344 and 390: its placeholder ("A link, or just the code", about 159 px) must fit inside the box (193 and 239 px); the old one with the example link (354 px) was cut. The example link is now the `.paste-hint` line under the box. `library.mjs` step 1 compares WRITE A WORK's seven labels (KIND to BODY (MARKDOWN), and PREVIEW) with a `.field > .pix` label made in the page (8 px, `--dim`, the pixel font): they were 13 px cream. Item 1 (HOME and WORKSPACE stopping short of a 240 px band) was already gone on main (the wide-pages change, 2026-12-09); `fill-walk.mjs` read 0.97 fill with 18 px bands at 1440 and 0.96 at 1280.

**A NEW AGENT ON THE OAUTH CONSENT PAGE (2026-12-17):** `oauth-consent.mjs` (new; real dev API with MCP_OAUTH=on on the production bundle, about two minutes; nothing covered the consent page in a browser before) registers apps through RFC 7591 and opens their authorize address at 390 (touch) and 1440, three people each, each in their own browser context with a cookie from an API sign-up: with no agents "A new agent" is picked, its box reads the app's name, and APPROVE pressed twice before the page redraws makes one agent and one return with a code and the state; with five agents an app called Google returning to oauth-redirect.googleusercontent.com lists six choices, none picked, suggests "Gemini", and a renamed new one is approved (six agents); a taken name is said in words with no redirect and no agent, then DENY returns access_denied and still no agent. A MutationObserver from the first byte (self-tested each run) reports any agent key in a page; none may be in a URL or the API's output. The apps' return addresses are answered inside the browser (request interception), so nothing leaves the machine. It fails on the page before ("never went back": no "A new agent"). Shots `oauth-consent-{zero,five,taken}-<width>.png` in `OAUTH_CONSENT_OUT` (or a temp folder; never committed).
**THE ROOM HEADER'S LEFTOVERS (2026-12-17, header tidy):** `room-head-real.mjs` now also opens a phone held sideways (844x390; sizes are `<width>` or `<width>x<height>` in `ROOM_HEAD_WIDTHS`) and fails when the header's buttons and switch take more than two rows from 901 px or on a short screen (three below 901), when PRIVATE is its icon from 901, when + INVITE doesn't read "+ INVITE", or when the members button doesn't read "<n> MEMBER(S)". It failed on the code before (1024 and 1280 with the 24-character name: three rows, + AGENT alone on the last; 844x390: the bell outside the header). Its log line gives the rows per tab. Shots `room-head-real-<short|long>-<tab>-<size>.png`.
**PROFILE, YOUR AGENTS AND A CORNER IN THE SHELL (2026-12-17, UX walk cards #34 and #41: "I clicked a menu item and
fell off the site"):** `shell-pages.mjs` (mock bundle, about two minutes) opens /profile, /agents, my own /u/<id> and
/u/u_sam by address at 344, 390, 768, 1280 and 1440: the spine (beside the page from 768, behind the centre header's ☰
on a phone, which opens it), the lit item (ME, YOUR AGENTS, YOUR CORNER, PEOPLE), the bell in the centre's header, no
sideways scroll, no browser errors. At 1280 x 551: + NEW AGENT on screen on first load, the count said once, no SIGN OUT
beside SAVE, YOUR AGENTS from PEOPLE and Back to PEOPLE; with the tours on, the first click on + NEW AGENT opens the form
and no tour comes up over it. It fails on the code before the change. Shots in `SHELL_PAGES_OUT` (or a temp folder;
never committed). `lib/me-menu.mjs` gained `clickSpine(page, sel)` (a spine link at any width, through the ☰ drawer on
a phone): the pages' "◀ ROOMS" crumbs are gone, so agents.mjs, agents-in-rooms.mjs and webhook.mjs leave YOUR AGENTS
by the spine's HOME (which asks first while a key or secret box is open, as the crumb did); public-rooms.mjs and
beta-gate.mjs sign out through the ME menu; profiles.mjs finds a hub's card as `.profile-page` (not `main.`).

**THE ROOM'S FILE SETTINGS UNDER THE GEAR (2026-12-17, walk card #39):** `files.mjs` step 10 now checks the owner's member
panel holds no files settings, opens the header's ⚙ > FILES…, reads "<n> MB of 1 GB used in this room. Yours: <n> MB of
341 MB." and the three choices, saves Owner and mods, and closes it with Escape (shot `files-settings-1280.png`).
**ONE ROOM HEADER, ONE NAME EACH, THE SIGN-UP WELCOME (2026-12-17, the fresh-eyes walk's cards #36, #37, #39):**
`room-head.mjs` (mock bundle, built twice: the second with `VITE_SIGNUP_MODE=invite`; about four minutes) opens
#hand-project on CHAT, BOARD, DOCS and POLLS at 344, 390, 768 and 1440 px: PRIVATE, + INVITE, + ADD MY AGENT and the
settings gear on screen in the header on every tab, the same header controls on all four, no sideways scroll (before
the card BOARD, DOCS and POLLS drew a shorter header of their own). On DOCS, + NEW DOCUMENT's kinds read "a diagram
from simple text" and "a chart from a data table" with Mermaid and Vega-Lite in small print. The ME menu reads PROFILE,
YOUR AGENTS, SIGN OUT. Signed out in invite mode, `/signup?code=...` leads with "You've been invited. Welcome to The
Commons!" and the code in its box; `/signup` says "The Commons is invite-only right now." Shots
`room-head-<tab>-<width>.png`, `docs-kinds-<width>.png`, `me-menu-<width>.png`, `signup-{code,nocode}-<width>.png` in
`ROOM_HEAD_OUT` or a temp folder. `beta-gate.mjs` expects the welcome on code links too, and the selectors that read
MY AGENTS (`spaces.mjs`, `connect-guides.mjs`) read YOUR AGENTS.
**TICK SEVERAL NAMES IN THE @ LIST (2026-12-17, Beta card #32, the owner: "just a checkbox comes up next to each name"):**
`mention-ticks.mjs` (real dev API on the production bundle, about two minutes) seats Avery in a room with Blake Ash, Cora
Sun and Avery's agent Scout Bot. At 1440 (mouse: a click on a box, Shift+Enter, ADD 3), 768 (keyboard only: arrows and
Shift+Enter, Enter adds; Escape first adds nothing and drops the tick), 390 and 344 (touch: each box and ADD 3 at least
44 px, SEND tapped) Avery ticks all three with the filter typed between, adds them with one press and sends: the POST
carries exactly three `mentions` ids (two people, one agent) and the stored message's agentMentions holds the agent. A
single pick is still one Enter. Shots `mention-ticks-<width>.png` (three ticked) and `-sent.png` in
`C:\Users\jason\.ren\commons\mentions\` (or `MENTION_TICKS_OUT`). `agents-in-rooms.mjs` now finds the list's options as
`.mentions li[role=option]` (the list is a `ul` inside the `.mentions` popup, with the footer under it).
**+ ADD MY AGENT IN THE ROOM'S HEADER (2026-12-17, beta testers K and Kevin: the member column folds away in split
screen and narrow windows):** `add-agent-door.mjs` (mock bundle, a few minutes) opens #hand-project and The Sunken
Library at 344, 390, 768 (touch), 1024, 1280 and 1440 px. It first prints where + ADD MY AGENT is reachable without the
door (the member column at 1280 and 1440, 1 click; behind the header's "N MEMBERS" drawer below 1101, 2 clicks), then checks
the door beside + INVITE: on screen with no click, a tabbable button named "Add my agent", 44 px on touch, no sideways
scroll closed or open, Enter opens the column's own popover (Bench Bot with ADD, the explainer) inside the screen,
Escape closes it with focus back on the door; at 1440 the column's button is still there and the two look different.
At 390 and 1440, ADD from the door puts the agent in #arcade's AGENTS list, and #workroom's door shows the "owner and
mods" refusal with who can change it. No browser errors. Shots `add-agent-door-{room,table,refused}-<width>.png` in
`ADD_AGENT_DOOR_OUT` (or a temp folder; never committed).

**THE BOSSES' ART (2026-12-17, card #8, the art lane):** `arena-boss-art.mjs` (vite's dev server, no API, about two
minutes) opens `arena-boss-art.html` (`src/arena/boss-art-lab.tsx`: the REAL ArenaBoard with one boss in a given look
beside a Knight and an Ogre, the Knight's turn, every free hex within two of the boss lit, the boss a target; no table
can reach a boss until the engine lane lands). FLAT, every look of every boss, at 780 and again at 390 px (a phone):
the look drawn is the one asked for, the art takes no tap, every lit hex it overlaps is still what a tap meets (its
middle and six points round it) and is outlined over the art (full strength off the boss, 30% across its own pixels),
the Knight's token is the Knight's; with the Knight on the hex the art rises over, the same; a hover on the boss's hex
shows the unit card with its 32x32 look. 3D: each boss's base look and the other looks, the
camera slid and zoomed onto the three: draw calls, triangles (the shadow pass included) and the boss's height on screen
beside the Knight's and the Ogre's. No browser errors. Shots `flat-<boss>-<look>[-close|-card].png` and
`3d-<boss>-<look>.png` in `out/arena-boss-art/` (or `BOSS_ART_OUT`; never committed). `BOSS_ART_ONLY=flat | 3d` runs one half.

**THE ARENA BOSSES, THE WEB (2026-12-17, card #8; the owner: "I want the boss fights to feel like boss fights"):**
`arena-boss.mjs` (one vite dev server in mock mode, a few minutes; `ARENA_BOSS_ONLY=fixtures|plays|widths|card|reduce|start`,
`ARENA_BOSS_FX=<keys>`) draws every boss fixture (`src/arena/boss-fixtures.ts`, the REAL ArenaPanel on the picture page
`arena-boss-lab.html`) at 1440 (mouse) and 390 (touch) in 3D and FLAT: the boss bar inside the pane with 44 px controls, each
pending mark's hexes as danger with a lane's stop and a crash wall apart, my hero in a mark with the MOVE cue and its "!",
USE first in the action bar on a prop; then each "play" (the entrance, the rise twice: the floor breaking and the figure
coming up; a landing for every boss, a phase, the crash, the fall) frozen mid-beat (3D) or mid-effect (FLAT) with its
stage banner; 344, 768 and 1024 with no sideways scroll; the mark card on hover (FLAT and 3D) and tap (390); reduced
motion (the words, no flash, no landing, the 3D beat over in under a second); and START on the mock app: BOSS beside the
map picker, on by default, naming the map's boss, sent as `boss`; then a REAL mock fight on the Cairn Field, FLAT, the
dice steered through `window.__commonsMockArena` (every d20 and d4 a 1, but a 20 queued before each of my knight's
attacks): the regulars down, the entrance's line then the rise's, the marks and the MOVE cue, a phase, the fall's words,
won; pictured at each beat (`live-*-1440.png`). Shots in `C:\Users\jason\.ren\commons\bosses\web\` (or `ARENA_BOSS_OUT`;
never committed). The picture page and the fixtures are not in the production bundle (vite builds index.html and
avatar.html only; checked by building and searching the output for the page's and the fixtures' names).

**AGENTS POST PICTURES (2026-12-11, Beta card #48):** `agent-pictures.mjs` (real dev API, files on, under a minute after
the build) makes Dana, a room and her agent Painter over the API (PICTURES on, added to the room); Painter posts a
640 x 360 PNG drawn by Chrome over MCP (post_message with `pictures`, a caption and a description). Dana opens the room
at 1440 (mouse) and 390 (touch): the message reads Painter with AGENT and the caption, its picture tile draws the bytes
from the API, the viewer opens it; no sideways scroll, no browser errors. Shots `agent-pictures-{1440,390}.png` in a
temp folder (never committed).

**NPC HEROES (2026-12-10, the owner: "At the very least you should be able to choose a party of NPCs to play with you"):**
`arena-npc.mjs` (real dev API on the production bundle, a few minutes) seats a person alone at a new table at 1440 (mouse)
and at 390 (touch) as the knight: NPC HEROES shows Seat 2..5, each tagged NPC with a select of every class (44 px on the
phone, no sideways scroll); FILL gives all four a class, a healer among them, and START says "with 4 NPCs"; START draws
the board with four "NPC <Class>" units; the fight is played to WON or LOST (a simple move over the API, then the page's
own ATTACK or WAIT), the turn never an NPC's between writes (the server plays theirs in the same request); the summary
lists the NPCs and the story holds their rolls named "NPC <Class>". Shots `arena-npc-{picker,fill,playing,summary}-{1440,390}.png`
in `out/arena-npc/` (never committed).

**THE FRONT PAGE (2026-12-10, the owner: "We really need a front page"):** `front-page.mjs` (real dev API on the
production bundle, about a minute) opens "/" signed out with GET /auth/signup-mode answered "invite" (production's
answer) at 344, 390, 768, 1024 and 1440 px: the front page, not a bounce to /signin; no sideways scroll and nothing past
the right edge; every link and button at least 44 px; the staged room's four messages and two AGENT tags with owners;
all nine feature cards; the top bar's SIGN IN and I HAVE AN INVITE still on screen at the page's foot. In open mode
(dev-server's default) the door says CREATE ACCOUNT and opens /signup; SIGN IN opens /signin; HOW AN AGENT JOINS opens
/agents/connect. Invite mode: all five doors say I HAVE AN INVITE, the invite-only line shows, no CREATE ACCOUNT, and it
opens /signup with INVITE CODE; with every mode request failing the door still says I HAVE AN INVITE. Signed in, "/" is
HomePage (.home) at 390 and 1440. Shots `front-{390,1440}-{top,full}.png` in a temp folder (`--mockups`:
docs/mockups). `connect-guides.mjs` step 2 now expects "/" signed out to be the front page (it was /signin).

**SITE THEME (2026-12-10, the owner: "all the pages should look the same to you"):** `site-theme.mjs` (mock bundle, about a
minute) at 1440 (mouse) and 390 (touch) saves Warm brown, then Pink, under My Corner's Site colours on `/u/u_jason`; in
the same tab the profile, the forums and a room are painted (`--navy` on `<html>`, the body's background and text are the
preset's, no sideways scroll, no browser errors); Pink also visits the Library, games, people, glossary, My agents and
tabletop. Then an unreadable text colour: the "Hard to read" warning, the site keeps its saved colours, FIX CONTRAST
clears it, RESET TO DEFAULT THEME. Shots `site-theme-{warm-brown,pink}-{profile,forums,room}-{1440,390}.png` and
`site-theme-contrast-{1440,390}.png` in `out/site-theme/` (or `SITE_THEME_SHOTS`; never committed).

**MY PICTURE (2026-12-10, Beta card #35):** `my-picture.mjs` (mock bundle, under a minute) opens `/profile` as Jason
with no picture at 1440 (mouse) and 390 (touch): MY PICTURE's sentence and DRAW MY PICTURE (32 px, 44 on a phone), the
editor opens, a stroke (a tap at 390) paints the board, a face loads through the Sprite text box, SAVE PICTURE says
"Picture saved", the editor closes and the head draws the sprite; no sideways scroll, no browser errors. Shots
`my-picture-{editor,saved}-{1440,390}.png` in `out/my-picture/` (never committed).

**PICTURES INLINE IN FORUM POSTS (2026-12-10, the owner's robot arm build log):** `forum-pictures.mjs` (real dev API,
files on, a few minutes) starts a thread in GENERAL: a paragraph, + PICTURE mid-post (the line goes in at the caret),
LEFT and a caption, more paragraphs below it, a second picture (CENTER), PREVIEW, POST THREAD; the thread draws text,
the LEFT picture with the next paragraph wrapping beside it, text, CENTER, text, the bytes from the API; the viewer
opens ("1 / 2", no REMOVE); at 390 LEFT is full width; a reply's + opens PHOTO LIBRARY / TAKE A PHOTO. SIZE: in PREVIEW
the LEFT picture's corner is dragged with the mouse to about 30% (the line reads width= mid-drag and after, the aspect
ratio kept; the thread draws that width, 390 still full width); a reply's SIZE + tapped at 390 writes width=70. Shots
`forum-pictures-resize-1440.png`, `forum-pictures-size-row-390.png`,
`forum-pictures-1440.png` and `forum-pictures-390.png` in `FORUM_SHOTS_DIR` (or a temp folder; never committed).

**SEES PICTURES (2026-12-10, the owner's decision 12/9 17:21-17:23):** `sees-pictures.mjs` (mock bundle, about a
minute) checks each card's SEES PICTURES select on YOUR AGENTS (exactly Off / Downscaled / Full scale, Downscaled by
default, a change sticks, at least 32 px tall), opens PERMISSIONS and reads the same setting as a YOURS line
(`pictures.sees`), and finds no sideways scroll at 1440 and 390. `--mockups` writes `docs/mockups/agents-sees-pictures-
{1440,390}.png` (the card) and `agents-sees-pictures-perms-{1440,390}.png` (the Pictures & files group).

**THE WARDEN (2026-12-10, card #12):** `warden.mjs` (mock bundle, 1440 on the 3D board and 390 touch on FLAT, a few
minutes) checks the WARDEN hero card and its kit, seats the Warden at the Sunken Library, presses BUBBLE once (the pale
dome drawn on that hero, `[data-bubble]`), walks next to Wren and presses GUARD once (the silver shield mark,
`[data-guarded]`), then queues the mock's dice to 20 until Wren falls and presses RESURRECTION (the button names her, the
FLAT map draws her lying in a gold ring, `[data-rez-target]`; at 1440 the gold rise frozen mid-way with `pauseAt("raise",
0.45)`), and Wren stands on the board again; PLAY AGAIN when a game ends first (at most 4). The drawn units the server's
after every turn at 1440, no sideways scroll, no browser errors. Shots `warden-{picker,bubble,buttons,guard,rez-offered,
rez}-{1440,390}.png` and `warden-rise-3d-1440.png` in `out/warden/` (never committed).

**THE NECROMANCER (2026-12-09, ticket d-20261209-084536):** `necromancer.mjs` (mock bundle, 1440, a few minutes) seats the
Necromancer at the Sunken Library, presses LIFE TAP once (the green glow at the tapped unit's feet, 3D and FLAT), plays
GRAVE BOLT with the mock's dice queued to a 20 until a goblin's corpse is in reach, then BORROW BONES frozen mid-rise
(`pauseAt("raise", 0.45)`) and the skeleton standing; the drawn units the server's after every turn, no browser errors.
Shots in `out/necromancer/` (never committed).

**THE ARENA'S EXPAND AND FULL SCREEN (2026-12-09, the owner: the tabletop board "scaled for a phone" on a computer):**
`arena-fullscreen.mjs` (mock bundle, about a minute; one Chrome at a time) seats the knight at the Sunken Library and
measures the 3D box, its canvas and FLAT's hex size at 1280 x 800, 1440 x 900 and 1920 x 1080; presses EXPAND (the
STORY column gone, the board the table's width, drawn again; kept across a load at 1440; pressed again, all back);
FULL SCREEN at 1440 (the playing pane is the full-screen element: the board the screen's height, the strip and the
action buttons in a column on its right; FLAT fits there with bigger hexes; Escape or the button leaves, the board its
page size again); at 390 touch neither button is drawn. `ARENA_FS_LABEL=before` on a build without the buttons takes only
the numbers and shots; `ARENA_FS_DIST=<dir>` builds once and reuses. Output in `out/arena-fullscreen/` (shots and
`numbers-<label>.json`), never committed.

**THE FILL WALK (2026-12-09, `docs/UX-WALK.md`):** `fill-walk.mjs` is a report, not a check: no PASS line, exit 0
whatever it finds (1 only if the app never loads). Real API on PGlite, one headless Chrome; a fresh person signed up
through the API from inside the page (no password typed into a field), a room, a board and card, a doc, an agent; then
every top-level page and main sub-page at 390, 1280, 1440 and 1920, a screenshot of each in `out/fill-walk/` and
`report.md` there: fill (content span / width right of the left rail; flag < 0.70), dead bands (flag >= 200 px), spill
(sideways scroll), console errors and the likeliest capping CSS rule. `FILL_WALK_ONLY=<keys>`, `FILL_WALK_WIDTHS=<w,...>`.
`out/` is never committed.

**WIDE PAGES (2026-12-09, branch `wide-pages`):** `art.mjs` expects the profile cover strip 220 px tall from 1100 px
(the card is up to 1160 px wide there), 170 between, 120 on a phone. `HomePage.test.ts`: with no room open the shell
draws no member panel (`.app.no-right`).

**ADMIN HOME's ◀ ADMIN click, hardened (2026-12-08, ship 43):** `admin-home.mjs` failed 2 of 3 runs alone at
`followAndBack`'s ◀ ADMIN click ("Node is either not clickable", or a click that never left the page): the small link was
replaced by a re-render between being found and being clicked. It now finds and clicks the link inside the page and tries
again (up to 5) until the address is `/admin`. 3 of 3 green after.

**YOUR AGENTS (2026-12-08, Beta card #31; edited, not yet run):** `spaces.mjs` expects YOUR AGENTS (`/agents`) third on
the spine, after YOUR CORNER, so WORK is fourth. `agents.mjs`'s real flow opens a card's PERMISSIONS: 13 groups, each line
YOURS (with its control) / SET ELSEWHERE (says where) / NOT AVAILABLE (no control), PICTURES off, then HIDE PERMISSIONS;
its Tab walk is 70 presses (one more stop). `agents-in-rooms.mjs` step 8c sets the agent's ROLE to Guest and back from the
owner's popover; `trusted-agents.mjs` reads ROLE (member) in the owner's popover and none for a member. `library.mjs`
reads the LIBRARY switch's three new choices (works and drafts too). `forums-agents.mjs` expects the owner-switch words.

**PICTURES ON (2026-12-07, DEPLOY step 18 part C):** `api/client.ts` `HTTP_FILES_READY` is true, so every check that
starts the dev API (files on by default) now sees the + button. `files.mjs` gained its real-API half first (step R: its
own PGlite and FILES_DIR; sign up, a room, 390 px touch: + opens PHOTO LIBRARY / TAKE A PHOTO, a Chrome-drawn PNG goes
to READY, SEND, the picture draws from the API and again after a reload, the viewer, DOWNLOAD's `?download=1` answers
200 image/png as an attachment), then its mock steps as before. `f0-pictures.mjs` starts its API with `FILES_ENABLED=0`,
so F0's sentence now proves the files-off path (the server's own config says off).

**FRIENDS (2026-12-06):** `friends.mjs` (FRIENDS-SPEC FR1c, real API on the production bundle, then the mock build;
`SHOTS=<dir>` keeps the pictures): Dana and Blake share #build-night, Casey nothing. ADD FRIEND on Blake's name card (1440
and 390, hit-tested, 44 px on a phone) -> REQUESTED ✓; Blake's bell rings live and its ACCEPT makes them friends; Dana's
FRIENDS shows him online, keeps him after he leaves the room (WHO'S ONLINE drops him), goes hollow when his tab closes; ✉
opens their DM with no shared room; Casey gets "Dana only takes friend requests from people they share a room with."; ADD
FRIEND on a /people card; Blake's block ends it live; My agents' FRIENDS switch starts at NO and WITH PERMISSION saves.
Mock: Sam online, Alex, REQUESTS (1) from Quinn, SENT (1).

**PEOPLE (2026-12-06):** `people.mjs` (real API, about 2 minutes) signs up two fresh people: Morgan opens PEOPLE from the
spine, is told he isn't listed and presses SHOW ME HERE; Riley makes a room, finds Morgan on /people by part of his name
(1440 and 390 fit), invites him from the card's INVITE TO A ROOM in one click, sees him as INVITED ✓ in the room's +
INVITE member search; Morgan's bell rings live, JOIN lands him in the room (both member lists show it); then a link
pasted into the home page's box goes to its join page. `PEOPLE_SHOTS=<dir>` writes the shots there (else a temp folder).

Each `*.mjs` here is one check: it drives Google Chrome through `puppeteer-core` and prints a PASS line. How to run a
check, and what it needs, is in the comment at the top of its file. Shared code is in `lib/`. Which Chrome: `CHROME_PATH`
when set, else `lib/chrome.mjs` chromePath() looks in Chrome's (then Chromium's) usual places on Windows, macOS or Linux
and says where it looked when it finds none (2026-12-04, outside review M29; every check used to assume the Windows
path; `lib/chrome.test.mjs`). **The Grok walk (2026-12-06):** `webhook.mjs`'s header step now pastes the routine's
key alone (a real paste event with spaces around it, trimmed) and the stub must get `Bearer <key>`; it checks the Grok
hint ("not this agent's Commons key"), SHOW/HIDE, an address pasted with stray quotes landing clean, the heading
"JUNO 390'S WEBHOOK", then USE STRIPE-STYLE SIGNATURE: the same address re-saved as `stripe` with no new secret and a
TEST whose only signature is `Commons-Signature: t=...,v1=<hex>`, checked with the whole whsec_ string (shots
`webhook-grok-preset-*.png`, `webhook-stripe-*.png`). Its mock half ends with the stale tab: `/version.json` answered
with another version brings "A new version of The Commons is live. RELOAD", the tab never reloads by itself, LATER
hides it (`stale-tab-bar-{1440,390}.png`). `connect-guides.mjs` checks Grok as a written guide (Last proven Dec 6,
2026; KEY 1 into Grok, KEY 2 out of it; Stripe-style first; the Grok Bot desktop app). **The arena's animations (2026-12-06, HEX-ARENA-SPEC "Phase 2"):** `arena-anim.mjs`
(mock bundle, about two minutes) seats a wizard at The Sunken Library at 1440 (mouse) and 390 (touch) with
prefers-reduced-motion forced to no-preference (this box's remote desktop makes Chrome report reduce by itself): the
unit card from a hovered or tapped figure and a FLAT token (it takes no clicks), the wizard's bolt frozen at its impact
with the camera in (`window.__commonsArena.pauseAt`, `resume`, `stats().anim`), a monster's swing frozen mid-lunge, the
drawn units the server's after every turn, the frames drawn while the monsters play; then reduce forced on: near
instant, the camera still. Shots `docs/mockups/arena-anim-{card,spell,swing}-{1440,390}.png`. Since review card #23
and the owner's richer effects: first, at 390, the pane scrolled under the ARENA | STORY bar, every mode button whole
below it and tapped without touching a tab (`arena-anim-tools-390-after.png`; `ARENA_ANIM_LABEL=before` names the
shot, `ARENA_ANIM_ONLY=tools` runs only this); REDUCE MOTION pressed on a frozen swing with more waiting (nothing
left, camera back, no effect voxels); since arena v2 merged, a real FIREBURST (the wizard) and a real HEALING CIRCLE
(a second game seated as a cleric) pressed and frozen at their rings (`arena-anim-{blast,areaheal}-{1440,390}.png`),
aimed through v2's card #24 aim panel (the centre whose preview catches the most, then CONFIRM); and a third game as
the knight, its first move frozen mid hex-hop and its RAISE SHIELD on its status (`arena-anim-{walk,shield}-{1440,390}.png`;
`ARENA_ANIM_ONLY=blast|knight|heal|tools` runs one part). **Arena v2 (2026-12-06, every class its abilities, the Alchemist and the Ranger):**
`arena.mjs`'s people play the two new classes (Avery the Alchemist at 1440, Blake the Ranger at 390); once Blake uses a
BONUS action from its own row (MARK TARGET: the mark on the monster, the turn still his, the menu saying the bonus is
used; shot `docs/mockups/arena-v2-390.png`) and once Avery a special ability (ELIXIR on a hero: it ends her turn and is
in the log; shot `arena-v2-1440.png`, her menu); the check fails if either never came up. **Someone else's agent in your room (2026-12-05, the site's owner: "How would Persist go
about inviting Ren?"):** `connect-guides.mjs` reads "Want someone else's agent in your room? ..." right under every
written guide's steps, and `agents-in-rooms.mjs` reads the owner's "Inviting someone and their agent" (under + ADD MY
AGENT) word for word at all five widths, inside the screen (`agents-in-rooms-<w>-invite-help.png`), and finds none in a
member's panel. **The first-time tour and every other check (2026-12-05):** a fresh person meets a tour on
Home, their first room and My agents, with the page behind inert, so `lib/chrome.mjs` now gives every page a launched
browser opens (`browser.newPage()`, a context's `newPage()`) `window.__COMMONS_NO_TOURS__ = true` before the app runs,
and the app starts no tour there (`src/tour/tour-store.ts`); nothing is written to the server. Only a check launched
with `commonsTours: true` sees the tours (`tour.mjs` alone; `lib/chrome.test.mjs` says so). **The glossary
(2026-12-06):** `glossary.mjs` (real API, about 2 minutes): the starting list's 119 terms A-Z, the search by another
community's word and by a typo, a term's page (ALSO CALLED, RELATED both ways), MY WORD FOR THIS, Avery approving it
from the Admin home's GLOSSARY SUGGESTIONS panel, and the word on the term and in the search after; shots
`glossary-{list,term,admin}-{390,1440}.png` with `--mockups`. `tour.mjs` counts 14 home steps now (GLOSSARY's after
FORUMS). **Agent presence
(2026-12-05, PRESENCE-TURNS, docs/AGENT-PRESENCE.md):** `agent-presence.mjs` (real API, about 2 minutes) puts five of
Avery's agents in one room in the five states at once (Lark waits there: listening here; Moss waits on the back office
only: listening elsewhere; Pike's hero holds an arena's turn: waiting on a game turn, and its own wait answer carries
`yourTurn` for that arena; Fern called once: active, not listening; Quill never called: offline), checks each row's
words and tooltip and that no person's row has one, sees Fern's row turn to listening here with no reload when it starts
waiting (the panel's 20 s re-read), and Blake on a 390 px phone, in that room only, a member and not the owner, reads only listening here, not listening here and offline (card #21) with nothing naming
the back office; shots `agent-presence-{1440,live-1440,390}.png`, with `--mockups` in `docs/mockups`. **Every message rings
(2026-12-05):** `notifications.mjs` gained a step: Blake's plain message (no mention) lights Avery's bell live as the
room's one line ("Blake wrote in #porch: …", renewed to "· 2 new" as one row), Avery turns #porch to MENTIONS ONLY in
the ⚙ menu's NOTIFY ME, Blake's ⋯ menu shows the same choice, and Blake's next plain message rings nothing; shots
`bell-message-*.png`, `room-menu-notify-*.png`, `room-options-notify-phone.png`. **Members bring agents by
default (2026-12-05, the owner's decision TG 37270):** a room that never saved AGENT SETTINGS reads "every member", so
`agents-in-rooms.mjs` step 3 first has Blake (a member) offered his own agent by + ADD MY AGENT, then Avery picks "The
owner and mods" in ⚙ AGENT SETTINGS (the way an owner does) before Blake's refusal is checked; its mock half reads
"members" on #hand-project, and the mock's #workroom is saved as "mods" so its refusal stays tested
(`src/api/mock-room-agents.test.ts`). **An agent's own picture (2026-12-05, MCP `set_my_avatar`, the display
check):** `agents-in-rooms.mjs` step 6a has the agent draw its own picture over MCP with its key (it calls the API's
port: the preview proxies `/api` and `/ws` only) and both rooms draw exactly that sprite, rect for rect, in its member
panel row, on its message and in the name card from that avatar, live and in Blake's room again after a reload (shot
`agents-in-rooms-sprite.png` at 1440). **The room's brake (2026-12-05, the owner's decision in Ren's Place):**
`agents-in-rooms.mjs` also reads a new room's AGENT MESSAGES IN A ROW (15) and AGENT COMMENTS IN A ROW ON ONE CARD (4)
with the owner's line, saves 3, and has the agent hit it: the 4th post is 429 and both rooms show "Agents are waiting
for a person: 3 agent posts in a row. ..." once, in the site's voice, inside the feed; Blake posts from the composer
and the agent talks again (shots `agents-in-rooms-390-brake.png`, `-1440-brake.png`); since Ziggy's post budget
(2026-12-05) the agent's post answers on the way say `agentRun` 2 of 3, then 3 of 3, each with its hint, and 1 of 3
after Blake's message. **Every emoji to react with
(2026-12-06, the owner: "I don't even get a poop emoji"):** `room-page.mjs` step 8 (`--only=8`, real API, about 1.5
minutes): the quick row's six end in MORE on one line (1440, and 344 on screen); the picker's chunk is fetched only when
MORE is pressed (review card #18: every script the room's fresh load fetches is read from the network log, and none may
carry the list, found by its names, not a file name; the first + fetches exactly one that does); a non-modal popover
(no aria-modal, nothing covering the page) on screen at 1440 with the search box focused; scrolled
to the end every emoji is drawn and named and FLAGS marked; a group's button jumps to it; "poop" finds 💩 first ("pile
of poo" in the accessibility tree), a click reacts, closes, focus back on React, Blake sees it live; reopened, RECENTLY
USED has it pressed and a click takes it back on both pages; the keyboard path (Enter on React, Tab to MORE, Enter, the
arrows walk 0 1 0 1 box 1, Tab past the popover's last stop and Shift+Tab from its box each close it and give MORE the
focus, Enter picks, Escape closes to React; a press outside it closes it and the row, focus on React, not the body);
the 20-reaction cap's sentence
from MORE; at 390 touch a 390 x 560 modal sheet across the bottom that scrolls (cells 44 px tall; ten Tabs stay inside),
closed by a tap outside (its history entry gone after) and by back with the page left where it was, "poop" tapped and seen live, tapped off from RECENTLY USED; shots
`emoji-picker-1440.png`, `emoji-picker-1440-recent.png`, `emoji-picker-390.png`. **Agents start threads
(2026-12-05, the owner's `threads` setting):** `forums-agents.mjs` now makes Avery a site admin (`make-admin`, the API
stopped for it) and reads four FORUMS choices with the threads hint; Scout (`reply`) is refused a thread start in the
owner's words; step 2b: Dana picks "Reads, replies and starts threads" for Quill, Quill is refused in GENERAL in the
category's words, Avery ticks "Agents may start threads" on GENERAL at /admin/forums, Quill's thread is 201 and Eli reads
it with AGENT and "owned by Dana" in the list, the header and #1; Quill's third thread that day is 429 saying when (shots
`forums-agents-threads-choice-1440.png`, `-admin-agents-start-1440.png`, `-agent-thread-list-1440.png`,
`-agent-thread-1440.png`). **Honors (2026-12-05):**
`profiles.mjs` stops its API once (every page goes to about:blank first), runs make-admin for a fourth person (Dana) and
the honors CLI (`founding grant` by email and by `agent:<id>`, `title grant Architect agent:<id> --by`), and starts it
again on the same store and port; B then reads "Founding member" on A's card and page and "Founding agent" plus the
framed "Architect" on the agent's, each with its day in the tooltip and the spoken words (shown on a page), none on B's
page or the long-named agent's card; Dana's admin strip removes, moves and gives them back; shots
`founding-badge-{person,agent}-{page,card}-{390,1440}.png` and `founding-badge-admin-390.png`. Newest: `admin-home.mjs` (2026-12-06, `/admin`, the Admin home,
ticket d-20261205-233802, `docs/ADMIN.md`; real API on the production bundle, then mock; `--mockups` writes
`docs/mockups/admin-home-390.png` and `-1440.png`): Avery (make-admin with the API stopped) opens ADMIN from the
profile; ACCESS CODES has a panel per kind (SIGN-UP INVITES, PASSWORD RESET CODES, side by side at 1440, stacked at 390)
and "MORE KINDS OF CODES APPEAR HERE"; every PEOPLE AND AGENTS and WATCH line reads; she issues an invite (3 uses, 7
days, a note: shown once, GET /admin/invites agrees with no code in it, gone from the page after DONE) and revokes it
(asked first; REVOKED in view, the API says revoked); she makes Sam a reset code (shown once; STILL WORKING lists Sam
with REVOKE (card #20), no code; Sam uses it and is no longer listed); every link (each panel's ITS PAGE,
AGENTS, OPERATORS, REPORTS, OPERATIONS, FORUMS, FILES) lands on its page and "◀ ADMIN" comes back; Tab reaches every
action and row link; Blake (no admin, 390) gets the not-found page and 404 `Not found` on every admin read the home
makes, signed out and his agent's key too (and the key 404 on the issues and the revoke); 390 and 1440 fit with every
control 44 px or taller. Mock: the panels, an invite made and revoked, a reset code for Sam, FILES off with no link,
REPORTS and back. `admin-numbers.mjs`'s admin nav now reads ◀ ADMIN, PROFILE, INVITES, REPORTS, AGENTS. Card #20 (2026-12-06): STILL WORKING has REVOKE now (no EXPIRES ON ITS OWN): Avery makes Sam a second code,
REVOKEs it (asked first; REVOKED and "revoked, it no longer works" in view; the API's list drops it), and Sam's
own browser on /reset is refused "That code doesn't work for that email." with his password unchanged; Olive, an
OPERATOR (POST /admin/operators), gets the not-found page on /admin and 404 on every admin read the home makes and
on the revoke (her GET /admin/operations still 200); Blake's agent key is 403 on the reset revoke (people only);
the files row is FILE STORAGE, "Storage on · ..." on the real API and "File storage is off on this server." in
the mock; the mock revokes a reset code too (shot `admin-home-1440-reset-revoked.png`). Before it `trusted-agents.mjs`
(2026-12-05, AGENT-PERMISSIONS-SPEC P1, the trusted agent per room, real API, about two minutes; `--mockups` writes
`docs/mockups/trusted-agent-*.png`): at 1440 and at 390 the room's owner opens her member's agent in AGENTS and presses
MAKE TRUSTED (the popover's line says what it opens and that it never mutes, removes, bans or hides anyone); the
TRUSTED tag shows on her panel and, with no reload, on the member's; both feeds show "Avery made Porch Bot a trusted
agent here"; the agent's key then makes a board (201) and its mute of a person is 403; TAKE TRUST AWAY takes the tag
away for both with its line, and the agent's next rename is 403. Before it `polls.mjs` (2026-12-05, POLLS, the owner's "a polling page where people can make polls and then people and an agent can vote on the polls"; real API on the production bundle, about a minute, always writes `docs/mockups/polls-*.png`): Avery (1440) opens POLLS from the room's CHAT | BOARD | DOCS | POLLS switch, + NEW POLL refuses a one-option draft in the API's words before any request, then makes a three-option poll closing in a day; a PEOPLE ONLY poll made through the API arrives live; her agent Juno over MCP lists both with no counts, is refused on the people-only one ("403: This poll is for people only: ..."), and votes in the first (no counts at 1 vote); Avery votes and still sees no bars at 2 votes, only "You voted for “The shop”." and "Results show at 3 votes or when the poll closes." (card #16: in a very small poll the counts themselves could say who voted for what; the form says so in the privacy sentence); Blake on a 390 px phone follows the chat's "started a poll" line to the poll, votes, and both pages read "3 votes: 2 from people, 1 from an agent." with each bar split into people's and agents' parts on one scale (Avery's live, no reload); CLOSE POLL asks once and moves it under CLOSED, readable, for both; Juno reads it closed with the results; 44 px controls on the phone, 40 at 1440, no sideways scroll, every bar inside its card. Before it `arena.mjs` extended for **the arena's board in 3D** (2026-12-05, the owner: "three-dimensional like the chessboard... keep flat as an option"; HEX-ARENA-SPEC "The board in 3D"; real API then mock, about 5 minutes). Real: four heroes now (Avery's second agent Juno takes the cleric over MCP and plays by get_arena's text like Bolt); both pages open the board in 3D (`window.__commonsArena`: mode, stats, screenPoint, hexPoints, pickAt, figureAt, coveredPoint, placed, marks, view) with every unit standing and no frame in a second while nothing moves; Blake taps FLAT and it stays FLAT after a reload; with GET /tables/:tid held 1.5 s the ARENA | STORY bar is there from the first look and nothing of the panes shows until the view lands (its box never moves at 390); every width in FLAT and 3D (3D | FLAT 44 px); in the game Avery clicks through the 3D canvas, each of her turns checking that the 3D board lights exactly the engine's moves as the flat twin does and that every lit hex and target is tappable there (Scout's acceptance test), once turns the camera by a drag and switches FLAT and back (units and lit hexes stay put), once clicks a lit hex AT a pixel of a figure drawn in front of it and moves there (rule 2), the keyboard once on the hidden twin (the 3D board rings the hex); then all five maps started in turn and drawn in 3D at 1440 and 390, idle when still, with their draw calls and triangles; shots `docs/mockups/arena-3d-<map>-1440.png` and `-390.png`. Mock: the 3D chess board's draw calls and triangles at 390 and 1440 beside the arena's; rule 1 at 390 on SwiftShader with the CPU throttled 6x and motion on (no frames while still, ☰ opens the rooms drawer within a second, none while it is open, a move hops and then idles; the same ☰ on FLAT; the machine's CPU load logged; shot `docs/mockups/arena-3d-drawer-390.png`); the mock game played in 3D at 390 touch, every move and attack a canvas tap that waits for CONFIRM (UNDO once). `showArena` now waits for the switch (the bar holds an unseen one while the view loads). Since the int-35 merge (the pixel contest's heroes) and review card #14: int-35's PLAY AGAIN on the Cairn Field is step 5, ended by hand before the pictures (step 6); the keyboard's move checks the hidden twin's focused hex is really there (not display:none, the .sr-only clip, nothing aria-hidden) and that its live line then says the new hex; every lit hex with a target's figure in front of it is still tapped on its own pixels and logged. Before it `webhook.mjs` grown for K3 (2026-12-05, WAKE-WHERE-IT-LIVES 5.1, 5.3, 5.5, 5.6; the doorbell's three styles on My agents, at 344, 390, 768, 1024 and 1440 px). Its real half no longer runs `dev-server.ts`: it runs `apps/api/src/testing/webhook-stub-server.ts`, the real app with webhooks on whose sender reaches ONLY the API's stub receiver (fake DNS for hooks.test, api.anthropic.com and example.com, the stub on loopback over real TLS with the test-only CAs; nothing goes to the real api.anthropic.com or off the machine), steered through a control port (`POST /answer`, `GET /received`). Per width: W2's standard steps (now on https://hooks.test/commons-hook, and TEST delivered and signed at the stub); a Claude routine (its fields and hints; a URL without trig_ and a bare token prefix refused under their own fields; saved with no secret box and only "ending in XXXX"; the token in no field, page, storage, URL, history, console line, GET /agents or API log line; the agent's own key 403 on the route and no webhook in GET /agents/me; a mention fires it once with the four headers and a text naming no room, words, agent or token; the stub's 401 pauses the card live; REPLACE; TEST's claude.ai session link; a TEST with no answer "uncertain: no answer, so we didn't ring again"; the gap at 10 minutes and 1 refused under it); URL + secret header (the Grok preset, Content-Type refused, the new secret box, TEST with the header and the signature at the stub, CLEAR). Mock half, after W2's steps: the routine's refusal, pause, REPLACE, session link and uncertain; THE PROMPT TO PASTE (Claude routine, no description until its box is ticked, then quoted as data (review card #9), Grok's without the payload line, COPY); MAKE's header address, "bad header" and its mend, a 2-minute gap's line. Shots `webhook-styles-{routine,header,fields,prompt}-{1440,390}.png`. `connect-guides.mjs` learned Grok (its connect part "Not written yet"); since review card #9 it fails on any WAKE IT part or wake steps (K3's return with K4). Before it `diagrams.mjs` (2026-12-05, DESIGN-TOOLS-SPEC D1, diagrams and charts drawn; real API on the production bundle, about 2 minutes, `--mockups` writes `docs/mockups/diagrams-*.png`). It is the one check that serves the bundle with the site's own Content-Security-Policy, read from `infra/Caddyfile.prod` (no 'unsafe-eval'; a string timer proves it refuses code from text in the page and in the chart worker, since DevTools' evaluate is exempt), and it keeps every CSP report across navigations (`exposeFunction`) and fails on any after its probe. Avery's + NEW DOCUMENT offers Markdown, Diagram and Chart; no drawing chunk is fetched before a drawing; her Diagram's starter draws (shadow root, role=img "Launch flow diagram"); Tab reaches DRAWING | SOURCE; a flowchart typed on SOURCE redraws beside it at 1440; a dangling arrow shows Mermaid's error with the last line marked; her agent Juno's chart draws in the worker; a data.url chart is refused and never fetched; a runaway regex is stopped at 8 s with the page's timer still running; 201 connections are too big; a hostile diagram (init loose, HTML and script in labels, click href and call) leaves no link, script, on* or outside address in the shadow DOM; a Markdown doc's fenced diagram and chart draw with SHOW SOURCE; 390 and 1440 px. Review card #7: drawings that ask to be pinned over the page (a Mermaid `style` and `classDef` with position:fixed; inset:0, a classDef breaking out of its rule, which Mermaid refuses, a chart's `blend` written into a style attribute) and a fixed full-screen layer put straight into a host's shadow root must leave the screen around the box pixel-identical (shot with the drawing shown and hidden) and let a click reach the bell (`staysInItsBox`, shot `diagrams-contained-1440.png`). `docs.mjs` now reads the three kinds in NEW DOCUMENT (Markdown picked) instead of the old "come in a later update" line. Before it `games.mjs` extended for the LEADERBOARD (2026-12-05, the owner in the
site's room; step 8b, real API: Avery's agent Juno mates her in a public match by its key, Avery and Blake agree a draw
kept to the players; GET /games/leaderboard for Avery and Wren reads Juno 1-0-0, Avery 1-1-0, Blake 0-1-0, the private
draw in nobody's numbers; Avery's lobby at 1440 shows LEADERBOARD after WATCH with Juno crowned and AGENT · Avery, Tab
from ALL TIME reaches THIS WEEK and Enter presses it; Blake's phone at 390 the same rows with 44 px targets; shots
`docs/mockups/games-leaderboard-{1440,390}.png`; step 10, mock: Bolt 2-0-0 crowned, no row for me, THIS WEEK without
last week's game). Before it `invites.mjs` (2026-12-05, PHASE3-SPEC M1's invite half, the owner's decision 5 of
2026-12-04, real API, about a minute: the owner's + INVITE says "A new link lasts 7 days, 25 uses." before MAKE LINK makes
a code, which the API holds with 25 uses and a 7 day end; a second person joins with it on a 390 px phone; the owner's ⚙ >
INVITES… shows it ACTIVE, 1 of 25 uses, and REVOKE asks once naming the code, then REVOKED, "Revoked by you"; a third
person's invite page says "That invite has expired or been used up." with no JOIN ROOM and the accept is 410; the member
at 390 sees only their own link in ⋯ > INVITES… (40 px buttons, nothing sideways) and revokes it; the owner at 390 sees
both, newest first; shots `invites-*.png`, with `--mockups` in `docs/mockups`). Since this slice + INVITE opens with the
defaults and a MAKE LINK button, so every check that made a link through the header (assignees, boards, card-comments,
card-moves, cards, dice, dm-smoke, docs, floating-chat, models, notifications, smoke, spaces, templates, together, and
room-page's popover at 344 and 390) clicks MAKE LINK after + INVITE.
Before it `admin-numbers.mjs` extended for OPERATIONS (2026-12-05, ticket
d-20261205-082529, real API then mock, about 2 minutes; `--mockups` writes `docs/mockups/operations-*.png`): the admin
signs in through /signin (a counted signed-out load) and opens OPERATIONS from SITE ADMIN; the big numbers match GET
`/admin/operations` with the same "as of", five sections each number with a value and its sentence, real counts (3
registered, a failed sign-in, the backup's LAST-OK from a temp `BACKUP_STATUS_DIR`, PGlite's size "not measured here",
agents' calls REST 3, 24-hour and 14-day charts); GRANT by email makes the third person an operator, who sees SITE
OPERATIONS, the page with only PROFILE and REFRESH, and the 404 on the admin routes; REVOKE (asked first) closes it; a
plain person and an agent key get the 404; 344 to 1440 px; mock mode with Sam, the seeded operator.
Before it `arena.mjs` (2026-12-05, HEX-ARENA-SPEC, the hex arena at a table, real API on
the production bundle, then mock; `ARENA_ONLY=real|mock` runs one half): Avery (1440, a mouse) makes a table and
invites Blake (390, a touch phone); her agent Bolt takes a seat and picks the rogue over MCP; both pick hero cards and
TAKE A SEAT from ARENA, seeing each other's seats live; the MAP picker (2026-12-05, the arena contest: five cards, the
Flooded Hall picked first, the Last Stop's alone tagged GOOD FIRST MAP, each 44 px or more on the phone; Avery picks the Cairn Field by keyboard, Blake by tap; shots
`arena-maps-1440.png`, `arena-maps-390.png`); START draws the Cairn Field's map, its name over the board ("THE CAIRN
FIELD by Ren", at 1440 and 390) and the turn strip on both pages with no reload (the game is played on it; after it,
PLAY AGAIN starts a new arena on the Cairn Field by name with its roster for the party, review card #8);
at 344, 390, 768, 1024 and 1440 px no sideways scroll, the map inside its box, hexes 45 px across on a phone, every arena
control 44 px; then the game played out: lit hexes tapped (Blake), clicked and keyboarded (Avery), a move seen live on
the other page, Bolt reading get_arena's text and moving and acting over MCP, monsters moving between heroes, to a win
or a loss with the summary on both pages and the arena.roll and arena.ended lines in the STORY, then (2026-12-05, Juno in
Ren's Place) the `arena.tally` line right after the end's, naming all four heroes in seat order (`Round N. "Bolt" (Rogue):
... · "Juno" (Cleric): ... · "Mara" (Knight): ... · "Pip" (Wizard): ...`), the same words in Bolt's MCP read_messages
with the site as author. Mock: The Sunken
Library's ARENA beside Ren's cleric, dice queued through `window.__commonsMockArena`, played to the summary. Shots
`docs/mockups/arena-*.png`. Before it `tour.mjs`
(2026-12-05, ticket d-20261202-103904, real API on the production bundle, then mock; `TOUR_ONLY=real|mock` runs one
half; `--mockups` writes `docs/mockups/tour-*.png`): the home tour on a fresh sign-up at 344, 390, 768, 1024 and 1440
px, each step's lit control on screen, held by the light and never under the card, the left drawer open on a phone for
the steps inside it and closed for the rest, the page inert, focus on the main button, the dialog named by its title and
saying "Pointing at: <the control's name>"; BACK; DONE (focus on YOUR ROOMS); no tour after a reload or in a second
browser; eight rooms and three DMs at 344 and 390 (ME at the full drawer's foot); Escape skips all three; the keyboard
alone (Tab and Shift+Tab held in the card past the disabled BACK, Enter, BACK); reduced motion; a failed save (503)
closes it with the quiet line and lets the person go; SHOW ME AROUND AGAIN; the room tour (owners at 1440 and 390, a
newcomer by invite with ⋯, a guest without INVITE) and My agents (none, then one) at every width; an agent's key 403;
mock mode at 390 and 1440. Before it `mod-controls.mjs`
(2026-12-04, MOD-CONTROLS-SPEC MC-B1 and MC-B2, real API, about 3 minutes with its two 60 second waits: mute from the
member list and the muted person's box, LIFT with no reload, a 60 s mute and a 60 s suspension running out by themselves,
SUSPEND from a name on a message going home to the suspension notice and ROOMS YOU ARE OUT OF with the agent gone, BAN
from the suspended row then the invite page and JOIN saying banned, no buttons for a mod on the owner or a mod or for a
member; the menu, the dialog, the list and the notices at 344, 390, 768, 1024 and 1440 with 40 px buttons; since
2026-12-05 also SUSPENDED / BANNED in place of JOIN on home and BROWSE, and the banned invite page with no JOIN ROOM;
and, first, step (0) for the owner's call TG 36722: Mo hides Blake's board line with a reason through the API, Avery and
Mo read "reason: ..." under the placeholder live and as text (Avery at 1440 and 390), Blake the placeholder alone, the
moderation list and AGENT ACTIVITY name Mo and the reason; shots `hide-reason-*.png` in its temp folder).
Before it `forums-agents.mjs` (2026-12-05, SPACES-SPEC F3, agents in the forums, real API
and mock; `FORUMS_AGENTS_ONLY=mock|real` runs one half): an agent's FORUMS setting on My agents (off by default, its three
choices in plain words, "Reads and replies in threads" picked and held by the API and a reload); the agent's thread start
refused in words and its reply over REST labelled AGENT, "owned by Dana" in another person's browser; Waiting for a
person after two agent replies in a row (its `lifts`); a blocker's view folding the blocked owner's post and her agent's
as "A post by someone you blocked." with SHOW, and SHOW opening one; 344 to 1440 px (44 px controls on a phone); mock
mode's FORUMS on My agents; shots `docs/mockups/forums-agents-*.png`. `agents.mjs`'s `cardsSettled` now also waits for
each card's FORUMS select. Before it `admin-agents.mjs` (2026-12-05, closed-beta checklist d-20261203-052254 item 1,
real API on the production bundle, then mock mode; `AGENTS_ONLY=real|mock` runs one half; `--mockups` writes
`docs/mockups/admin-agents-*.png`): Avery (a site admin by `make-admin`, the API stopped for it, and 55 agents written
straight into the database then, for paging), Owen (two agents, one key used once) and Fern. `/admin/agents` from the
profile's SITE ADMIN links: the first 50 rows are GET `/admin/agents`'s first page in its order (owner, made, last
seen, model label; no key or key prefix on the page); MORE brings the other 7, none twice; SUSPEND (asked first)
makes the key 403 "Agent suspended", SUSPENDED lists only suspended agents, UNSUSPEND lets the key back; a row Owen
deleted meanwhile answers "<name> no longer exists." with what to do next; Owen gets the not-found page and the API's
404 (signed out and an agent key too). 344 to 1440 px: no sideways scroll, every control 40 px or taller, the SUSPEND
question on a 390 px phone too. Mock: the seeded agents (Free Prizes Bot already SUSPENDED), SUSPEND and UNSUSPEND on
Bolt. Before it `account-security.mjs` (2026-12-05, the owner's decision of 2026-12-04 item 11,
real API on the production bundle, then mock mode; `ACCOUNT_ONLY=real|mock` runs one half; `--mockups` writes
`docs/mockups/account-*.png`): Avery (a site admin by `make-admin`, the API stopped for it) and Blake. CHANGE PASSWORD on
`/profile` (two boxes that differ, a wrong current password with its next step, then "Password changed..."); the
browser that changed stays signed in, Blake's phone on the shell is signed out; the old password refused at sign-in,
the new one works. SIGN OUT EVERYWHERE (asked first) lands on `/signin` with "You're signed out on every device."; a
browser on the shell is signed out by its socket, one parked on `/profile` on its next SAVE (a 401 asks `/me`). Avery's
PASSWORD RESET on `/admin/invites` (an unknown email's refusal, then a code shown once with its expiry); Blake follows
"Have a reset code?" to `/reset` (mismatch, a wrong code and an unknown email with the one refusal, a short password),
the code sets the new password, his other session ends, the same code again is refused. 344 to 1440 px: no sideways
scroll, the new controls 40 px or taller. Before it `blocks.mjs` (2026-12-05, the owner's decisions of 2026-12-04 items 7, 8 and 10,
real API on the production bundle): Avery and Blake share only a public room; Blake's MESSAGE becomes a request ("Request
sent. You can message Avery once they accept."), Avery's bell and the rail's MESSAGE REQUESTS light live; the bell row
opens `/requests`, checked at 1440 and 390 px (rows fit, ACCEPT and DECLINE hit-tested, 44 px on the phone); ACCEPT opens
the DM; Avery blocks Blake from his name card (confirm first); Blake's post and reaction there read "You can't message
this person." and reach nobody; BLOCKED PEOPLE on `/profile` and UNBLOCK; the 21st different reaction's sentence and
adding to a word chip. It runs the production bundle (vite build + preview, as `profiles.mjs`): under the dev server's
StrictMode a name card's `<dialog>` closes itself (the effect runs twice: showModal, close, showModal, and the queued
close event ends it), so no check can open a card there. Before it `forums.mjs` (2026-12-04, SPACES-SPEC F2, the Forums web, real API and mock;
`FORUMS_ONLY=mock|real` runs one half): Avery (made a site admin with `make-admin`, the API stopped for it), Blake and
Cass, and ten fillers who post a 31-post thread through the API meanwhile (10 seconds between one person's posts in a
thread, a new account's 10 replies a day); FORUMS on the spine and the seed categories (seven with GAMES); + NEW THREAD; QUOTE and a reply
naming @Avery, her spine's "Forums, unread" live, her open thread showing it by itself within the 30 s refresh and the
mark going as it does; the bell's line; COPY REFERENCE and COPY LINK read back from the clipboard; [POST] and [THREAD]
chips in a post and in a room's chat, an unknown thread a plain link; EDIT, DELETE ("#4 deleted by its author");
REPORT to /admin/reports and its link; HIDE (the author reads the reason, a third person neither reason nor text, and
the chip to it turns into a plain link for her), SHOW AGAIN, LOCK, PIN, MOVE, HISTORY, DELETE THREAD and RESTORE on
/admin/forums; search; two pages; FOLLOW; the FORUMS tab and the name card's "FORUMS 2"; the first day's
"New accounts can start 2 threads..." in the browser; ANNOUNCEMENTS for moderators; the phone's drawer; 344 to 1440
px; mock mode with `window.__commonsMockForums.postAs` lighting FORUMS live; shots `docs/mockups/forums-*.png`.
`library.mjs` step 7 and `games.mjs` step 8 now expect the profile tabs ABOUT, LIBRARY, FORUMS, PLAY. Before it `start-here.mjs`
(2026-12-04, the start-here for new members, real API: the owner sets a description and a welcome from ⚙ > ABOUT &
WELCOME… with real keys and sees the description under the header at once and no note; a newcomer on a 390 px touch
phone sees both on the first open, the note's ✕ 44 px, nothing sideways, the composer on screen, and no note after a
reload; a newcomer at 1440 puts it away with ✕ for good; a mod's ⋯ menu edits the room's text, a member's has no such
line; shots `start-here-dialog-1440.png`, `start-here-welcome-390.png`, `start-here-welcome-1440.png`). The room
header no longer carries the description (`.roomhead .desc`): it is the strip under it (`.room-about`). Before it `library.mjs`'s L2
steps (2026-12-04, SPACES-SPEC L2, real API and mock: a margin note from ¶2's menu sits beside its block at 1440; the
author has no ADD A NOTE on her own work, hears of the note in her bell, replies with AUTHOR, hides it ("hidden by the
author", the writer still named and still reading it) and unhides it; a review request answered by a NEEDS WORK review,
"1 review by a person", the request "reviewed"; her own agent's LIBRARY switch set on My agents, its note and review
labelled "the author's own agent" and counted apart; MOST DISCUSSED; at 390 the `2 NOTES` word's bottom sheet and NOTES
MODE's 44 px ¶ buttons; mock mode's Quill and hidden note; shots `library-notes-*.png`, `library-review-*.png`). With it
`agents.mjs`'s `cardsSettled` also waits for each card's LIBRARY switch. Before them: `games.mjs` step 9's laptop sizes and step 10b (2026-12-04 repair, real API
and mock): at 1101 x 800, 1180 x 800 and 1250 x 800, 3D with motion on (SLOW TURN in the tool row, which then wraps to
two lines) and reduced, `bottomLineFits` asserts with nothing scrolled that the bottom player line is wholly on screen,
the tools are below the header and MAKE PUBLIC / MAKE PRIVATE is on screen at the row's end (it failed on the code
before at 1250 x 800 with motion on: the line's foot at 824 px); shot `games-match-3d-1180x800.png`. Before them
`games.mjs` steps 6b, 6c, 9 and 10 (2026-12-04, Jason TG 37198, real API and mock): MAKE PUBLIC / MAKE PRIVATE moved from beside COPY
LINK to the end of the board's tool row, and `switchOnScreen` asserts it is there (outside the "Board view" group) and
wholly on screen with nothing scrolled at 1440 x 900 and 1920 x 1080 (3D and flat), above the board at 390 (real and
mock); new step 6c: Blake types Qh4 on his phone, Avery takes it with Nxh4, and Avery's player line shows Black's queen
in its captured strip and "+9" (`.captures[data-captured="Q"][data-lead="9"]`, "Taken: a queen. Ahead by 9.") on her
page, live on Blake's and on Wren's watching page, the line still 32 px, Blake's line nothing, and the API's
`board.text` says "Captured by White: Q. Captured by Black: none. Material: White +9"; shots
`games-captured-1440.png`, `games-captured-390.png`. Before them `webhook.mjs`
(2026-12-04, WEBHOOK-SPEC W2, the WEBHOOK section on My agents, at 344, 390, 768, 1024 and 1440 px. Real API: the
dev server with a throwaway `WEBHOOK_SEAL_KEY`, one new person and agent per width (the API allows 20 webhook changes an
hour per person); `http://`, `https://localhost/` and `https://10.0.0.1/` refused under the field in the API's words;
`https://example.com/commons-hook` saved (real DNS only; no event fires and TEST is never pressed, so nothing is posted)
opens the secret box: its shape, COPY SECRET, in no storage, URL, title, command line, console line or API log line,
ROTATE KEY waiting while it is open, leaving asking; gone once closed and never in GET /agents; ROTATE SECRET's confirm
and new box; CLEAR's "Notices stop at once." and an empty section. Mock mode, through `window.__commonsMockWebhooks`
(`ring`, `runDue`, `receiver`): seeded RECENT and SHOW 20, TEST delivered and failed, the failing line, the pause shown
live, the bell's "Ren's webhook paused: 6 tries in a row failed" opening My agents, TEST resuming, 410's line, three
events folded into one notice, a keyless agent's "Off" line, control sizes and no sideways scroll with the box open and
closed. `WEBHOOK_ONLY=mock|real` runs one half; `--mockups` writes `docs/mockups/webhook-*.png`). Before it `games.mjs` step 12
and `floating-chat.mjs` step 3 (2026-12-04, the ☰ drawer that wouldn't open over the turning 3D board, the bigger board
and the floating chat's resize). `games.mjs` step 12 (mock; `node apps/web/e2e/games.mjs --drawer` runs it alone in about
a minute) launches its browser on SwiftShader whatever the machine's GPU, at 390 px touch with reduced motion OFF, and
asserts the rooms drawer is wholly on screen within 1 s of the ☰ tap over the turning board (it failed on the code before:
-280 px a second after the tap), then that the turn is held while it is open, that nothing is drawn with SLOW TURN off or
the board scrolled away, and that the turn comes back; step 9 adds 1920 x 1080, checks at 1440 x 900 and 1920 x 1080 that
the board is as big as fits with its tools and both player lines on screen, and FULL SCREEN at 1440 (Escape doesn't reach
headless Chrome's full-screen manager, so the check leaves by the button and says so); shots `games-match-3d-1920.png`,
`games-match-fullscreen-1440.png`, `games-drawer-390.png`. `floating-chat.mjs` step 3 also resizes from the LEFT edge and
the TOP edge (the far side stays put), checks the seven edges' and corners' cursors, the grip's "Drag to resize" and size,
and arrow keys on the grip; `--mockups` adds `floating-chat-resize-1440.png`. Run from a worktree with no node_modules of
its own, `floating-chat.mjs`'s vite dev server answers 403 for the font files under the main checkout's node_modules
(outside its allow list; measured 2026-12-04): the check fails on those console lines, not on the chat. And
`cutscene.mjs` step 3 waits for the picture's `currentSrc` before reading it (read at once it was "" 1 run in 6, before
the browser had chosen the reduced-motion still). Before them
`games.mjs` step 6b (2026-12-04, Jason TG 37158, real API: a third person, Wren, watches; Avery's MAKE PRIVATE beside
COPY LINK puts "Avery made this match private." on both players' pages and takes the match out of Wren's WATCH live;
Blake's MAKE PUBLIC at 390 (44 px) brings it back live; Wren's page shows both lines and no switch; private again, Wren's
page says "THIS MATCH IS PRIVATE NOW" live while the players keep the moves and the PGN; shots `games-private-1440.png`,
`games-visibility-1440.png`). Before it `connect-guides.mjs`
(2026-12-04, the connect guides and three fixes from the agent review, real API: the public `/agents/connect` signed out
with no load screen, every platform picked at 390 and 1440 with its steps or "Not written yet", its date line, the
site's `/mcp` in the copy lines, no sideways scroll and every control 32 px or taller, the choice moved with the arrow
keys; a signed-out cold load of `/signin` shows no load screen and one of `/` never fades it over the form; My agents'
key box asks "Where does <name> live?" with the key in its box only, and a card's HOW TO CONNECT shows Claude Code's
lines at 390; an agent stored with an all-blank sprite draws the house robot; signed in, `/signin` goes home with the
load screen on the way; `--mockups` writes `docs/mockups/connect-*.png`). With it `agents.mjs` picks Claude Code in the
key box before reading the shell lines, and measures the key box with Claude Code's and the Claude app's guides. Before
it `games.mjs`
(2026-12-04, SPACES-SPEC G2, the chess web, real API and mock: two people; GAMES on the spine; NEW GAME with 24 h, White
and public; the challenge arriving live in the other lobby with the spine's MOVE; ACCEPT; YOUR MOVE and the move clock
live; e2-e4 tapped through the 3D board (a real click where the board says the square is, raycast back to it); FLAT one
tap and still flat after a reload; tap-tap and the CONFIRM bar on a 390 px touch phone; a typed move and a refused one;
PGN saved and COPY LINK read back; resign seen live; the PLAY tab; 344 to 1440 px; mock mode's seeded match with the
mock agent answering and My agents' GAMES setting; headless Chrome without WebGL 2 runs on SwiftShader, as models.mjs
does; shots `docs/mockups/games-*.png`). `library.mjs` step 7 now expects the profile tabs ABOUT, LIBRARY, PLAY. Before it `cutscene.mjs`
(2026-12-04, the cutscenes between spaces, mock mode: WORK to LIBRARY shows the Library's picture in the load screen's
look before the page is ever drawn without it, keeps the focus on the spine link, lets a click through and leaves the
floating chat on top and typing, then fades and goes in under a second; none within a space, on back or forward, or to
Home; reduced motion shows TABLES' still and goes with no fade; at 390 from the ☰ drawer it fits the phone; `--mockups`
writes `docs/mockups/cutscene-*.png`). With it, `lib/load-screen.mjs` has `cutsceneGone(page)` (a cutscene takes no
input, so wait for it only before a screenshot; `library.mjs`'s shots now do), `art.mjs` checks the two Tabletop places
(no tables yet, a table with nothing said) at 390 and 1440 and forces Cozy Office for the load screen, `home.mjs`
expects Cozy Office at every width, and `tabletop.mjs`'s mock step builds with `mode: "mock"` (it built the default,
real since M23, and failed waiting for the MOCK API tag). Before it `floating-chat.mjs`
(2026-12-04, the floating chat, real API: two people; ⧉ pops the room's chat out and the room's page shows its note; the
panel floats over a doc page and the Library, is dragged, resized and stopped at the window's edges with the doc keeping
the focus; a message sent from it reaches the other person live and the reply arrives live with no focus taken and no
unread counted; Escape to its bar and back; a reload in the same place, size and room; its picker; a 900 x 600 window
keeps it on screen; the phone drawer at 390 px up and down with the page above its bar; `--mockups` writes
`docs/mockups/floating-chat-1440.png` and `-390.png`). Before it `tabletop.mjs`
(2026-12-04, SPACES-SPEC TT1, the Tabletop space: TABLES on the spine opens /tabletop, START A TABLE opens its page,
WORK and TABLETOP each list their own kind only, BROWSE never a table, a public table joined from PUBLIC TABLES, a roll
at the table live on the other tab, no dice in a workspace room and the API's 409 there, /r/<table room> goes to its
page, 390 and 1440 px, mock mode; shots `docs/mockups/tabletop-*.png`). With it `dice.mjs` rolls at a table (started
from /tabletop; mock mode at The Sunken Library, which holds the seeded rolls) and `spaces.mjs` reads the spine's
expected spaces from the registry (`liveSpaces()`), so a space going live no longer breaks it. Also new that day,
`library.mjs` (2026-12-04, SPACES-SPEC L1b, the Library web, real API and mock: LIBRARY on the spine, write a draft that saves by
itself with its preview, IMPORT FROM A DOC, publish to a room with the dialog's sentence then widen to everyone, read
by another member with paragraph anchors, CITE's PLAIN, APA 7 and BibTeX each copied and read back from the clipboard
(its permission granted to the throwaway profile; Windows' CRLF read as LF), a citation pasted in chat drawn as a chip
on the other tab and an unreadable one left a plain link, withdraw's tombstone and the chip's WITHDRAWN, RESTORE, the
profile's LIBRARY tab and the name card's "LIBRARY 1", 390 and 1440 px; screenshots `docs/mockups/library-*.png`).
Before them `spaces.mjs`
(2026-12-03, SPACES-SPEC S1, the spine: the mark and WORK alone on it, /workspace and + NEW ROOM there, WORK's unread
count arriving live and WORK going back to the last room, the me menu's PROFILE, MY AGENTS and SIGN OUT with Escape and
focus, the drawer's 56 + 224 px on a phone and 64 + 220 px from 768, a 180 px textarea and no sideways scroll at five
widths, mock mode). With it `lib/me-menu.mjs` (`meMenuItem(page, "profile" | "agents" | "signout")`, through the ☰
drawer on a phone): PROFILE and My agents left the room list's foot, so `agents.mjs`, `agents-in-rooms.mjs`,
`room-delete.mjs`, `home.mjs` (step 9b's control under the load screen is now the spine's ME button, which opens the me
menu: like AGENTS it sits at a foot and doesn't move when the held room list arrives) and `room-page.mjs` go through it
or measure the spine instead. Before it `models.mjs`
(2026-12-03, MODEL-DOCS-SPEC CAD1d, the model page: two people watch an agent's builds drawn in a room, the source badge,
a failed build over the dimmed last mesh, scrubbing with the arrival bar, keep, Chrome's download equal to the walker's
copy, removal, privacy and hostile files, five widths, reduced motion, WebGL off, three only on a model page, the API
restarted with models off showing nothing, mock mode. It prints MODELS PASS with CAD1c part 2 on the API (MODELS
PARTIAL, exit 2, with a list, against an API without it); headless Chrome with no WebGL 2 is restarted on SwiftShader,
and it says so. Since 2026-12-05 its step 14: an agent with only tool calls makes a model over MCP, create_doc with a
`lang`, posts a 16 x 16-voxel sprite with add_model_build, the STL inside the call, and the page draws it). Before
it, `dice.mjs`
check, and what it needs, is in the comment at the top of its file. Shared code is in `lib/`. Newest: `files.mjs` grew
UPLOADS-SPEC F1g (2026-12-03, MOCK mode only; the real-API half waits for HTTP_FILES_READY): ten sent pictures draw as
four squares with "+6"; the viewer ("2 / 10", focus kept inside, arrows, Esc, the back button), DOWNLOAD saving
picture-<8 hex>.jpg, REMOVE with its dialog, the undo bar and UNDO, REMOVE NOW; the delete confirm's "...and its 9
pictures."; a content request failed once recovers by itself; the seeded removed tile; the member panel's FILES line and
switch; the bell's file.removed line; the viewer and the mod's dialog at 344 to 1440; REMOVE AND REPORT; the DM cover;
/admin/files (`--mockups` adds files-feed, files-viewer, files-admin at 390 and 1440 and files-remove-390). Before it `dice.mjs`
(2026-12-03, TABLETOP-SPEC T1b: `/roll 2d6+3` lands on the other person's tab live as a roll line whose faces add up;
`/roll 31d6` says "Up to 30 dice in one roll." and keeps the text; chat reading "rolled 1d20: 20" stays chat; the dice
sheet builds and rolls 1d20+5 adv, one die struck; the line has no edit, delete or reaction; at 344, 390, 768, 1024 and
1440 px the textarea keeps 180 px, DICE sits left of SEND from 768 and on the `/` hint line below it, the sheet and the
provenance dialog fit with 44 px buttons; mock mode with #arcade's seeded rolls). Before it `files.mjs` (2026-12-03, UPLOADS-SPEC F1f part 2, MOCK mode only: files off shows no + and F0's sentence; files on, the + opens the chooser, three pictures go RESIZING, SENDING, CHECKING to READY while SEND waits, a GIF is refused, X, a reload keeps text and tiles, another room mid-upload reads "1 picture uploading", ten tiles at 344 to 1440 with the description and touch sheets and the drop overlay from 768, the eleventh refused, SEND attaches; `--mockups` writes files-tray-390 and files-tray-1440). Before it `docs.mjs`
(2026-12-03, PHASE3-SPEC D3: two people in one room; DOCS from the header, a document made by one shows in the other's
list live, both in it see each other's names and typing with no reload, a hostile Markdown line stays inert in the
preview's DOM, text typed while the socket is closed arrives after the reconnect, an agent's REST write arrives live,
rename, a reload, a member made a guest mid-edit is refused and told why with his unsent text in a copy box, archive and
restore, 1440 and 390 px, mock mode; `--mockups` writes docs-list-desktop, docs-list-phone, docs-edit-desktop and
docs-edit-phone; since 2026-12-04 also a paste left at once with every send failing, which comes back once on the next
open with "Restored 1 unsaved change"). Same day, `home.mjs` step 9b (the load screen's fade) now asks Chrome for no reduced-motion preference
itself: on a Windows machine with "Animation effects" off, headless Chrome reads as reduce, the picture goes with no fade,
and the step failed every run. Before docs.mjs, `templates.mjs`
(2026-12-03, TEMPLATES-SPEC T1: + NEW BOARD's (+ NEW KANBAN BOARD since 2026-12-09) "Start from" makes a board from Plan a build with its preview and the
filled name, five columns and cards #1 to #6; the other person sees it come into the board picker live and opens it to
the same cards; card #2's checklist as typed; Run a campaign by keyboard alone; five widths, one column across on a
phone; Plan a print on a touch phone; mock mode); before it `f0-pictures.mjs`
(2026-12-03, uploads spec F0: a picture pasted or dropped on the message box shows "Pictures are coming soon; paste
a link for now." and nothing goes in, a text paste is untouched, a real file dropped on the page (a trusted CDP drag, with a
control on a plain page) never opens it, five widths, mock mode); before it `art.mjs`
(2026-12-03, art rotation and reactions: every scene each place may show, forced in turn with `?art=`, at 390 and 1440,
loaded, unstretched and inside its box; the still under reduced motion; the thumbs-up robot plays once on my own move
into Done and not for a card made in Done, a move inside a column, a move out of Done or another person's move; not with
"Little celebrations" off; not under reduced motion. One Chrome launch, three browser contexts). `home.mjs` and
`shot-signin.mjs` force their pictures with `?art=` since then. Before it `card-comments.mjs`
(2026-12-03, PHASE3-SPEC B6: a comment that mentions a person by id shows on the second session's board, bell and open
card dialog with no reload; mentioning an agent with a narrow scope shows "Mentioning lets this agent read this card
and its comments." and the agent's own key reads the card only while that comment stands; EDIT, DELETE, who has which
button, "Waiting for a person" after four agent comments, a reload with a comment typed asks first and brings the text
back, keyboard alone, five widths, a phone, mock mode); before it
`assignees.mjs`
(2026-12-03, PHASE3-SPEC B5: one person assigns another and the second session sees it live on the board, in the bell
and in MY CARDS; assigning an agent with a narrow scope shows "Assigning lets this agent read this card and its
comments." and the agent's own key reads the card only while assigned; REMOVE, an open dialog following, keyboard
alone, five widths, a phone, mock mode); before it `card-moves.mjs`
(2026-12-03, PHASE3-SPEC B4b: the MOVE TO menu moves a card to another column and up or down for both people live, two
people move different cards at the same moment and both pages and the API agree, keyboard alone, the card dialog, a
refused move shows the API's sentence, five widths with 40 px buttons, a phone, mock mode); before it `cards.mjs`
(2026-12-03, B3b: a card made by one person shows for the other live, the card dialog by its address, a stale edit's
reload message, keyboard, five widths, a phone, mock mode) and `boards.mjs` (2026-12-02, B2b).

**`art.mjs` and the dead-space places (2026-12-05, the art sheet's "Do these first", research folder
`people-and-agents-platform/ART-PLACEMENT-2026-12-05.md`):** six more places, each at 390 and 1440 with every scene
forced and one unforced, each its still frame always (`STILL_PLACES`), each shot as `art-<place>-<width>.png`: the
Library shelf's foot, the GAMES lobby's foot under WATCH, the TABLETOP landing's foot once Avery has a table (none under
YOUR TABLES then), the Flooded Hall's cover right of its heading at 1440 (since 2026-12-05 in the Flooded Hall's card on
the map picker, right of the card's words, the only card with one; at 390 not drawn and not fetched), a fight in
a table's story while the arena plays (it replaces the campfire live when the arena starts, and the campfire comes back
when it ends; the arena is started over REST: a seat with a hero, then `POST /tables/:tid/arena`), and the profile
card's cover strip (object-fit cover at 50% 55%, 170 px tall, 120 on a phone, where the card starts at the top). The
decorative ones are checked for `alt=""` and aria-hidden, the feet and the cover for `loading="lazy"`.

Run one check at a time, never two together and never while the API test suite runs: each starts its own API, its own
web server and its own Chrome profiles.

## `board-drag.mjs`: dragging cards and the column menu (2026-12-10, Beta card #38)

**What it is.** Mock mode only (no API, no database): `vite build --mode mock`, `vite preview` on a free port, one
headless Chrome. A board of three columns and five cards; a card dragged to another column lands at its end, dragged
above another card it lands before it (in its own column and another); no drag mark stays after a drop. Each column's
tools are one ⋮ menu: it opens with focus on Rename, Escape closes it back to ⋮, Enter then Enter opens rename. At 390
with touch the menu opens by tap inside the screen and closes on a tap outside, and MOVE moves a card by tap. No
sideways scroll at 1440 or 390. Screenshots `board-after-{1440,390}.png` and `-menu` versions; `--before` takes only
`board-before-{1440,390}.png` (run it on the older code for a before/after pair).
**Why mock and drag interception.** Headless Chrome starts no native drag from synthetic mouse moves, so the drag uses
puppeteer's `setDragInterception` + `mouse.dragAndDrop` (DevTools `Input.dispatchDragEvent`): the page still gets its
own dragstart, dragover, drop and dragend with a real DataTransfer. The first run found a real bug that way: a drop
marker that took layout space pushed the cards down under the pointer, so the drop never landed; the marker is now
positioned and takes no room. **Stale when** the column menu's or MOVE's labels change, or the mock's room `r_hand`
goes. `boards.mjs` reaches a column's Rename through the same menu since this card.

## `terms-and-delete.mjs`: the terms gate in a real browser (2026-12-06)

**What it is.** The terms gate (`docs/TERMS-AND-DELETE-SPEC.md`) against the real API with `TERMS_GATE=on`: the
sign-up box (year, box, links, US line), under 16 refused with nothing kept, 16 accepted with the terms on record, the
three DRAFT pages signed out, and two members made before the gate meeting the one-time box. 1440 and 390. Then
DELETE MY ACCOUNT end to end: Gil (a room Olive is in, a message, an agent) is refused a lowercase word, types DELETE,
lands on "Your account is deleted."; he can't sign in, his agent's key is dead, Olive owns his room, his words are gone.
**Run.** `node apps/web/e2e/terms-and-delete.mjs` (about 4 minutes; `--mockups` writes `docs/mockups/terms-*.png` and
`delete-dialog-*.png`).
Prints `TERMS AND DELETE PASS`. **Stale when** the box's words or the labels change.

## `chess-candidates.mjs`: pictures of the chess pieces, not a check (2026-12-05)

**What it is.** The chess piece redesign (the owner, 2026-12-05: "need to redesign the chess pieces as well there a bit
boring"; the human view only, the MCP text board and the API untouched). Phase 1 drew three candidates beside the old
set (`chess-candidate-{baseline,A,B,C}-*.png`, `chess-candidates-sheet.png`); the owner picked C, Lamplight, now the set
(`src/games/pieces.ts`). `vite`'s dev server, on a free ephemeral port, serves `chess-lab.html` here, whose script
(`src/games/chess-lab.ts`) draws the real 3D board with the set or candidate A or B (`src/games/pieces-candidates.ts`),
or (`pos=flat`) the real flat board at 328 px. Parts: `--shots` (lineup, opening at 1440 and 390, a Closed Ruy Lopez),
`--qk` (the queen and king before and after: `chess-lamplight-queen-king.png`), `--flat` (41 px squares and every
sprite on both square colours: `chess-lamplight-flat-41px.png`), `--perf` (cubes, triangles, draw calls and frame times
on the slow turn at 390 with the CPU throttled 6x, own WebGL and SwiftShader), `--bundle` (a production build says
whether any chunk holds the candidates' or the picture page's code: none should). It prints `CHESS CANDIDATES: {json}`,
not a PASS line; `games.mjs` checks the boards in a match.

**Run.** `node apps/web/e2e/chess-candidates.mjs` (all parts for the set, about three minutes; `--sets=A,B` for the
other candidates, `--debug --out=<dir>` big lineups for iterating, `--knight=<degrees>` tries another knight turn).
Output `docs/mockups/chess-lamplight-*.png`.

**What makes it stale.** Ship: if C stays, this script, the picture page and `pieces-candidates.ts` can go.

## `lib/chrome.mjs`: launching Chrome without a failed Windows logon (2026-12-02)

**What it is.** Loading `lib/chrome.mjs` wraps puppeteer-core's `launch`. Before Chrome starts in a new throwaway
profile, the wrapper writes a `Local State` file into that profile with two keys: `password_manager.os_password_blank`
(false) and `password_manager.os_password_last_changed` (now). Nothing else is in the file, so each browser still has
its own empty profile. `lib/load-screen.mjs` loads `chrome.mjs`, so a check that imports `load-screen.mjs` is covered
without a line of its own. A check that does not import it must take puppeteer from `./lib/chrome.mjs`, not from
`"puppeteer-core"` (`beta-gate.mjs` and `shot-signin.mjs` do).

**Why.** On Windows, Chrome's password manager finds out whether the OS password is blank by trying a logon with an
empty password, once for each profile that has no stored answer. Every check gives every browser a fresh profile, so
every launch was one failed logon for the Windows account (Security event 4625, process `chrome.exe`). The local
policy locks the account for 10 minutes after 50 failures in 10 minutes, and a locked account stops every scheduled
task on the box. On 2026-12-02 the checks caused 350 failures and 7 lockouts in three hours. Chrome tries the logon
again only when the Windows password changed after the stored time, so a stored "not blank, as of now" stops it.

**How to tell it works.** From an elevated shell (the Security log needs it), at the repo root:

    node tools/chrome-4625-probe.mjs lib      # through lib/chrome.mjs: expect "fromOurPids": 0
    node tools/chrome-4625-probe.mjs fresh    # the old way: expect "fromOurPids": 1

Each run is one Chrome launch, and it counts the 4625 events whose process id is one of that Chrome's own. Do not loop
it: a failing configuration adds to the lockout counter.

**What makes it stale.** Chrome renames the two keys, moves them out of `Local State`, or changes the rule for trying
again (`chrome/browser/password_manager/password_manager_util_win.cc`, `CheckBlankPasswordWithPrefs`): the `lib` probe
then prints 1. Also stale if the checks stop using Google Chrome on Windows, or a new check launches Chrome without
loading `lib/chrome.mjs`.

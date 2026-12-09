// What: the one list of the owner's pictures and reactions, and where each may appear. A scene is a picture that
// fills a place (the load screen, the sign-in page, the home page of a person with no rooms, a room with no messages);
// a reaction is a short animation the reaction layer plays once in the bottom right corner (src/art/ReactionLayer.tsx).
// Each place takes one scene from its set per page load (src/art/picker.ts), from the shapes it accepts at the width
// of the screen it opens on.
// Why: the owner (2026-12-03): "We don't have the same animation for every screen forever. They can rotate around and
// have enough for different places." and a little robot that pops out of the corner when you finish a task.
//
// TO ADD A SCENE: drop two files in apps/web/public/art (the animation and its still frame; scripts/prepare-art.py
// makes both from a GIF) and add one entry to SCENES with its places. Nothing else changes: the picker and e2e/art.mjs
// both read this file (art.mjs loads it in plain Node, so it holds data, types and the width rule, and imports nothing).
// One limit: a scene for "load" must loop within LOAD_MIN_MS (home/load-gate.ts, 2.7 s now), the load screen's
// shortest stay; picker.test.ts reads each load scene's frames and fails with the words "raise LOAD_MIN_MS" if not.
// TO TAKE ONE OUT: delete its entry. e2e/home.mjs, e2e/art.mjs and e2e/shot-signin.mjs force some scenes by id
// (cozy-office, robot-chess-alone, robot-wave, friends-laughing); taking out one of those means changing them too.
// e2e/cutscene.mjs expects one scene per cutscene place it visits (LIBRARY, TABLES).
// TO ADD A REACTION: drop its sprite sheet in public/art (prepare-art.py makes it from a GIF: frames side by side, the
// ground cut away) and fill its slot in REACTIONS. A page plays it with playReaction("<name>", ...).
//
// How to tell it works: src/art/picker.test.ts checks every entry (each place has a scene that fits at 390 and at
// 1440, every file named here exists in public/art, load scenes fit LOAD_MIN_MS); e2e/art.mjs shows each place at
// both widths, every scene eligible() gives it.
// What makes it stale: a new place (add it to Place and PLACE_RULES and render it with <Scene>), a file renamed in
// public/art, or a place whose box changes shape (then its rule changes).
//
// CUTSCENES (2026-12-04, PLAN.md "Added 2026-12-04 (Jason, TG 37039): a cutscene between spaces"): each space has its
// own place, "cut-<space>" (cut-work, cut-library, cut-forums, cut-tables, cut-games): the picture shown when someone
// enters that space from another (src/home/Cutscene.tsx; when it shows is src/home/cutscene-rules.ts). TO GIVE A SPACE THE
// OWNER'S ART: add the scene (above) with places: ["cut-<space>"] and take "cut-<space>" out of the placeholder's
// places; two scenes listing the same space rotate per page load, like every place. Every space in the shared SPACES
// list must have one (picker.test.ts); e2e/cutscene.mjs shows them.
// A space can also have ROOMS with their own cutscene (CUT_ROOMS below): a part of the space, by its addresses, that
// shows its own picture when entered from anywhere outside it, the rest of its own space included (going back out to
// the space's main part shows none). The one today: GAMES' chess room (the chess lobby and a match page).
// The owner's art calls (TG 37057, 37060): Cozy Office is the load screen at every width; the chess game is the chess
// room's cutscene; his series of 2026-12-04 gives TABLES the party marching through a castle hall, FORUMS the party at
// the town notice board, and the GAMES lobby the party at the tavern table rolling a 20. Placeholders until his art
// comes: WORK the workshop cover, LIBRARY the robot waving in a reading room. All five spaces are live (packages/shared
// SPACES `live`, FORUMS and GAMES since 2026-12-04), so every one of these cutscenes shows.
// THE TABLETOP SERIES (2026-12-04): the party march is TABLES' cutscene; the TABLETOP landing with no tables
// ("empty-tables") shows the party over the map and the crystal, and on a phone the caped robot at its pedestal (there
// is no game-master place in the web yet); a table where nothing is said yet ("empty-table") shows the camp at night.
//
// THE DEAD SPACE (2026-12-05, research folder people-and-agents-platform/ART-PLACEMENT-2026-12-05.md, "Do these first";
// the owner: "We got a lot of dead space and blank blue canvas that doesn't really do much. I don't want it to look
// crowded but I don't want it to look bare either."). Six places, one picture per page, every one a still (STILL_PLACES:
// where people read or play, nothing moves): the foot of the Library shelf ("library-foot", the library cover), the
// foot of the GAMES lobby under WATCH ("games-foot", the robot and the kid reaching for one king), the foot of the
// TABLETOP landing for a person with tables ("tables-foot", the ruins adventure), a table's story while an arena fight is
// on ("empty-fight", in place of the campfire: the troll fight wider than 600 px, the dragon on a phone), the Flooded
// Hall's cover in the arena lobby ("arena-cover", the ogre fight; drawn from 1024 px, hidden under), and a cover strip
// across the top of the profile card ("profile-cover", a person and their robot at a window, cropped, not fitted:
// CROP_PLACES). Every picture the registry holds now has a place.

/** The picture's outline: tall (portrait), wide (a strip, about 3 to 1), square, landscape (about 4 to 3 or 16 to 9). */
export type Shape = "tall" | "wide" | "square" | "landscape";

/** The site's spaces, as packages/shared's SPACES names them (a plain list here: this file imports nothing). */
export const CUT_SPACES = ["work", "library", "forums", "glossary", "tables", "games", "people"] as const; // people: PEOPLE (2026-12-06)
export type CutSpace = (typeof CUT_SPACES)[number];
/** A space's cutscene place. */
export type CutPlace = `cut-${CutSpace}`;
export const cutPlace = (space: CutSpace): CutPlace => `cut-${space}`;

/** A room's cutscene place (CUT_ROOMS). */
export type CutRoomPlace = "cut-games-chess";

/** Where a scene can be shown. "empty-tables": the TABLETOP landing with no tables; "empty-table": a table's story with
 *  nothing said yet (both 2026-12-04, the owner's Tabletop series). The dead-space places (2026-12-05, the header):
 *  "library-foot", "games-foot", "tables-foot", "empty-fight", "arena-cover", "profile-cover". */
export type Place =
  | "load" | "signin" | "empty-home" | "empty-room" | "empty-tables" | "empty-table" | CutPlace | CutRoomPlace
  | "library-foot" | "games-foot" | "tables-foot" | "empty-fight" | "arena-cover" | "profile-cover"
  // Wide pages (2026-12-09): a forum category with no threads yet (forums/ForumsView.tsx Category).
  | "empty-forum";

/** Places that always show a scene's still frame, motion or not: where people read or play (the art sheet's rule,
 *  2026-12-05). An animation listed here shows its still; under reduced motion nothing changes. */
export const STILL_PLACES: readonly Place[] = ["library-foot", "games-foot", "tables-foot", "empty-fight", "arena-cover", "profile-cover"];
/** Places that crop their picture to a box of another shape (object-fit: cover) instead of fitting it whole. */
export const CROP_PLACES: readonly Place[] = ["profile-cover"];

/** A part of a space with its own cutscene (src/home/cutscene-rules.ts says when it shows). */
export interface CutRoom {
  space: CutSpace;
  place: CutRoomPlace;
  /** Its addresses: "/x" is /x and everything under it; "/x/" everything under /x only. */
  paths: readonly string[];
  /** The card's words and the status's name ("Opening Chess"). */
  label: string;
  name: string;
}

export const CUT_ROOMS: readonly CutRoom[] = [
  // The owner (TG 37039): "If you click on chess it shows the people playing chess and then it transitions into the
  // chess game page." SPACES-SPEC 1.3's GAMES addresses: /games/chess (chess's lobby) and /games/m/:mid (a match). G2
  // (2026-12-04) built /games (the lobby), /games/new and /games/m/:mid: "/games/m/" is the live part of this room today,
  // so opening a match from the lobby or anywhere else shows chess-night; "/games/chess" waits for a per-game lobby. Only
  // chess has matches so far: when a second game comes, a match's address doesn't say its game, so this needs the
  // match's kind (or the match page names its own room).
  { space: "games", place: "cut-games-chess", paths: ["/games/chess", "/games/m/"], label: "CHESS", name: "Chess" },
];

export interface SceneEntry {
  /** Short and stable: used in the forced-pick flag (?art=) and in the checks. */
  id: string;
  /** The animation, under /art. A still picture with no animation names the same file in both. */
  file: string;
  /** One frame of it, shown when the device asks for less motion. */
  still: string;
  /** The file's own size in pixels: the box is reserved before it arrives, so nothing jumps. */
  width: number;
  height: number;
  shape: Shape;
  /** What is in the picture, in plain words, for a screen reader where the picture is not just decoration. */
  alt: string;
  places: Place[];
}

export const SCENES: SceneEntry[] = [
  // The owner's Cozy Office (2026-12-04, TG 37057): "this should be the log in screen to home page transition and the
  // refresh transition". The load screen at every width (a phone fits it to its width).
  {
    id: "cozy-office", file: "/art/cozy-office.webp", still: "/art/cozy-office-still.webp", width: 553, height: 309, shape: "landscape",
    alt: "A cozy shared office at dusk: people at a desk with laptops, small robots helping, plants and a big arched window.",
    places: ["load"],
  },
  // The load screen's picture until 2026-12-04; now the chess room's cutscene (TG 37060: "the chess gif we are using
  // now to the refresh can be the transition screen for the chess room").
  {
    id: "chess-night", file: "/art/chess-night.webp", still: "/art/chess-night-still.webp", width: 478, height: 352, shape: "landscape",
    alt: "A girl and a small robot playing chess by lamplight at night, a cat asleep under the table.",
    places: ["cut-games-chess"],
  },
  {
    id: "robot-chess-alone", file: "/art/robot-chess-alone.webp", still: "/art/robot-chess-alone-still.webp", width: 306, height: 548, shape: "tall",
    alt: "A small robot alone at a chess board under a lamp, the chair across from it empty.",
    places: ["empty-room"],
  },
  {
    id: "robot-wave", file: "/art/robot-wave.webp", still: "/art/robot-wave-still.webp", width: 408, height: 408, shape: "square",
    alt: "A small robot in a reading room, waving hello.",
    places: ["empty-home", "cut-library", "cut-glossary"], // LIBRARY's cutscene: a placeholder until the owner's art; GLOSSARY's too (2026-12-06), a reading room
  },
  {
    id: "friends-laughing", file: "/art/friends-laughing.webp", still: "/art/friends-laughing-still.webp", width: 720, height: 237, shape: "wide",
    alt: "A girl and a small robot side by side, laughing together.",
    places: ["signin", "cut-people"], // PEOPLE's cutscene (2026-12-06): a placeholder until the owner's art
  },
  // The owner's first drawings (2026-12-02), still pictures: they stay in the rotation beside the new animations.
  {
    id: "commons-room", file: "/art/commons-room.jpg", still: "/art/commons-room.jpg", width: 1280, height: 720, shape: "landscape",
    alt: "A sunny workroom: people and small robots working together around one table.",
    places: ["signin"],
  },
  {
    id: "empty-no-rooms", file: "/art/empty-no-rooms.jpg", still: "/art/empty-no-rooms.jpg", width: 1254, height: 1254, shape: "square",
    alt: "An empty room with its door standing open and warm light coming in.",
    places: ["empty-home"],
  },
  {
    id: "empty-room", file: "/art/empty-room.jpg", still: "/art/empty-room.jpg", width: 1254, height: 1254, shape: "square",
    alt: "A quiet room with an empty desk and chair, a laptop smiling on the desk.",
    places: ["empty-room"],
  },
  // Cutscene placeholders (2026-12-04) from the owner's earlier drawings, until his art for each space comes.
  {
    id: "cover-workshop", file: "/art/cover-workshop.jpg", still: "/art/cover-workshop.jpg", width: 1280, height: 548, shape: "wide",
    alt: "A busy workshop: workbenches, a wall of tools, small robots building things.",
    places: ["cut-work"],
  },
  // The owner's FORUMS and GAMES pictures (2026-12-04, the same series): their spaces' cutscenes (both live).
  {
    id: "forums-quest-board", file: "/art/forums-quest-board.webp", still: "/art/forums-quest-board-still.webp", width: 439, height: 389, shape: "landscape",
    alt: "Adventurers and a small robot at a town notice board, the robot pinning up a note.",
    places: ["cut-forums", "empty-forum"], // and a category with no threads (2026-12-09)
  },
  {
    id: "games-critical-roll-tavern", file: "/art/games-critical-roll-tavern.webp", still: "/art/games-critical-roll-tavern-still.webp", width: 436, height: 387, shape: "landscape",
    alt: "Adventurers and a small robot round a tavern table cheering as a glowing twenty-sided die lands on 20.",
    places: ["cut-games"],
  },
  // The owner's Tabletop series (2026-12-04): a party of adventurers and the robot, in the load screen's pixel style.
  {
    id: "tabletop-party-march", file: "/art/tabletop-party-march.webp", still: "/art/tabletop-party-march-still.webp", width: 477, height: 357, shape: "landscape",
    alt: "Four adventurers and a small robot walking in a line through a castle hall, a waterfall through the arch behind them.",
    places: ["cut-tables"],
  },
  {
    id: "tabletop-crystal-ruin", file: "/art/tabletop-crystal-ruin.webp", still: "/art/tabletop-crystal-ruin.webp", width: 960, height: 540, shape: "landscape",
    alt: "Adventurers and a small robot gathered in a ruin over a map, a crystal glowing on a stone between them.",
    places: ["empty-tables"],
  },
  {
    id: "tabletop-robot-pedestal", file: "/art/tabletop-robot-pedestal.webp", still: "/art/tabletop-robot-pedestal-still.webp", width: 412, height: 414, shape: "square",
    alt: "A small robot in a purple cape on a stone pedestal, summoning a glowing crystal, potions and books beside it.",
    places: ["empty-tables"], // on a phone (the place's rule): there is no game-master place in the web yet
  },
  {
    id: "tabletop-campfire", file: "/art/tabletop-campfire.webp", still: "/art/tabletop-campfire.webp", width: 960, height: 720, shape: "landscape",
    alt: "The adventurers and the robot camped for the night in a ruin round a campfire, a tent and a map beside them.",
    places: ["empty-table"],
  },
  // The dead-space places (2026-12-05, the header). Each looked over at zoom for logos and text before it went in: none
  // (the dragon's banner is a plain d20 over crossed swords, kept in 12-04's check; the ogre's is the repainted star).
  // The ruins adventure: the TABLETOP landing's foot, for a person with tables ("find a table and go").
  {
    id: "tabletop-ruins-adventure", file: "/art/tabletop-ruins-adventure.webp", still: "/art/tabletop-ruins-adventure.webp", width: 960, height: 720, shape: "landscape",
    alt: "The adventurers exploring an overgrown ruin by lantern light, the robot reaching for a glowing butterfly.",
    places: ["tables-foot"],
  },
  // The fights: a table's story while an arena is on (its still: the board is where the motion belongs), the troll wider
  // than 600 px and the dragon (near-square) on a phone; the ogre is the Flooded Hall's cover in the arena lobby.
  {
    id: "tabletop-troll-battle", file: "/art/tabletop-troll-battle.webp", still: "/art/tabletop-troll-battle-still.webp", width: 437, height: 388, shape: "landscape",
    alt: "The adventurers and the robot fighting a club-swinging troll in a moonlit ruin, arrows and spells flying.",
    places: ["empty-fight"],
  },
  {
    id: "tabletop-dragon-battle", file: "/art/tabletop-dragon-battle.webp", still: "/art/tabletop-dragon-battle.webp", width: 960, height: 1080, shape: "square",
    alt: "The adventurers and the robot with a lantern facing a red dragon breathing fire over a ruined castle.",
    places: ["empty-fight"],
  },
  {
    id: "tabletop-ogre-battle", file: "/art/tabletop-ogre-battle.webp", still: "/art/tabletop-ogre-battle.webp", width: 960, height: 540, shape: "landscape",
    alt: "The adventurers and the robot reading a spell book, facing a huge roaring ogre with a spiked club.",
    places: ["arena-cover"],
  },
  // The owner's first drawings (2026-12-02; Telegram-compressed JPGs: swap in the originals if he still has them).
  // The library: also one of the three room-card covers (src/home/covers.ts reads the file itself, not this entry).
  {
    id: "cover-library", file: "/art/cover-library.jpg", still: "/art/cover-library.jpg", width: 1280, height: 548, shape: "wide",
    alt: "A two-storey library at night: shelves to the ceiling, a small robot reading in an armchair, another up a ladder.",
    places: ["library-foot"],
  },
  {
    id: "commons-chess-pair", file: "/art/commons-chess-pair.jpg", still: "/art/commons-chess-pair.jpg", width: 1254, height: 1254, shape: "square",
    alt: "A small robot and a kid reaching for the same gold king over a chess board.",
    places: ["games-foot"],
  },
  {
    id: "commons-window", file: "/art/commons-window.jpg", still: "/art/commons-window.jpg", width: 1254, height: 1254, shape: "square",
    alt: "A person and a small robot at a window table with two mugs and a laptop, the city at dusk outside.",
    places: ["profile-cover"],
  },
];

/** Which shapes a place accepts, by the width of the screen (CSS pixels). The first rule that matches the width wins. */
export interface PlaceRule { maxWidth?: number; shapes: Shape[] }

/** Every shape: a cutscene shows its space's picture whatever the width (the curtain fits any shape whole). */
const ANY_SHAPE: Shape[] = ["landscape", "wide", "square", "tall"];

export const PLACE_RULES: Record<Place, PlaceRule[]> = {
  // The load screen: the owner's Cozy Office at every width since 2026-12-04 (TG 37057, 37061: on a phone the same
  // picture, fitted to the width). Until then a phone took a tall or square picture and anything wider a landscape or
  // square one; a second load scene of another shape needs this rule widened again.
  load: [{ shapes: ["landscape"] }],
  // Above the sign-in form (beside it on a wide screen): a strip or a landscape scene; never tall (it would push the
  // form off a phone's first screen).
  signin: [{ shapes: ["wide", "landscape"] }],
  // In YOUR ROOMS with two buttons under it: square at every width, so the buttons stay near the top.
  "empty-home": [{ shapes: ["square"] }],
  // In the middle of an empty feed, which is tall at every width: tall or square.
  "empty-room": [{ shapes: ["tall", "square"] }],
  // The TABLETOP landing with no tables (under YOUR TABLES, below START A TABLE): a square or tall picture on a phone,
  // so START A TABLE and the lists stay near; a landscape one wider, where the centre column has room for it.
  "empty-tables": [{ maxWidth: 600, shapes: ["square", "tall"] }, { shapes: ["landscape", "wide"] }],
  // A table's story with nothing said yet, in the middle of the feed: landscape at every width (the feed is wide
  // enough on a phone for a picture fitted to it).
  "empty-table": [{ shapes: ["landscape"] }],
  // Cutscenes: the space's picture at every width, any shape, drawn whole the way the load screen draws its own.
  "cut-work": [{ shapes: ANY_SHAPE }],
  "cut-library": [{ shapes: ANY_SHAPE }],
  "cut-forums": [{ shapes: ANY_SHAPE }],
  "cut-glossary": [{ shapes: ANY_SHAPE }],
  "cut-tables": [{ shapes: ANY_SHAPE }],
  "cut-people": [{ shapes: ANY_SHAPE }], // PEOPLE (2026-12-06)
  "cut-games": [{ shapes: ANY_SHAPE }],
  "cut-games-chess": [{ shapes: ANY_SHAPE }],
  // The dead-space places (2026-12-05). The Library shelf's foot: a strip or a landscape scene, centred, up to 880 px
  // wide (the shelf's column on a phone).
  "library-foot": [{ shapes: ["wide", "landscape"] }],
  // Under WATCH in the GAMES lobby: square, 320 px from 1024, 260 under.
  "games-foot": [{ shapes: ["square"] }],
  // Under PUBLIC TABLES on the TABLETOP landing (a person with tables): landscape, up to 480 px, the column on a phone.
  "tables-foot": [{ shapes: ["landscape"] }],
  // A table's story while an arena fight is on, in place of "empty-table": square or tall on a phone (the story is the
  // whole screen there), landscape wider (beside the arena it is a 360 px column).
  "empty-fight": [{ maxWidth: 600, shapes: ["square", "tall"] }, { shapes: ["landscape"] }],
  // The Flooded Hall's cover, floated right of its heading: landscape. Under 1024 px it is not drawn at all (CSS), but
  // the rule names a shape at every width so a forced pick and the checks behave the same everywhere.
  "arena-cover": [{ shapes: ["landscape"] }],
  // The profile card's cover strip (CROP_PLACES: about 3.8 to 1 at 1440, 3 to 1 on a phone, cropped): a square or a
  // landscape picture, never a tall one (the strip would show a sliver of it).
  "profile-cover": [{ shapes: ["square", "landscape"] }],
  // A forum category with no threads (2026-12-09): the FORUMS picture (the notice board), landscape at every width,
  // drawn up to 420 px wide (.empty-art-wide) above the sentence and + NEW THREAD.
  "empty-forum": [{ shapes: ["landscape"] }],
};

/** The shapes a place accepts at this width (the first rule whose maxWidth covers it). */
export function shapesAt(place: Place, width: number): Shape[] {
  const rule = PLACE_RULES[place].find((r) => r.maxWidth === undefined || width <= r.maxWidth);
  return rule?.shapes ?? [];
}

/** The scenes a place may show at this width (src/art/picker.ts chooses among them; e2e/art.mjs checks each). */
export function eligible(place: Place, width: number, scenes: SceneEntry[] = SCENES): SceneEntry[] {
  const shapes = shapesAt(place, width);
  return scenes.filter((s) => s.places.includes(place) && shapes.includes(s.shape));
}

/** Whether a place always shows the still frame (STILL_PLACES). */
export const stillOnly = (place: Place): boolean => STILL_PLACES.includes(place);
/** Whether a place crops its picture to its box (CROP_PLACES). */
export const cropped = (place: Place): boolean => CROP_PLACES.includes(place);

/** The names a page can play. Each slot without a sheet yet is a moment the owner named; it plays nothing until filled. */
export type ReactionName = "card-done" | "assigned-to-you" | "comment-answered" | "made-room" | "made-board";

export interface ReactionEntry {
  /** A sprite sheet under /art: every frame side by side, left to right, on a transparent ground. */
  sheet: string;
  frames: number;
  /** How long each frame shows. The whole play is frames x frameMs; the last frame then rests (REST_MS) and leaves. */
  frameMs: number;
  /** What a screen reader hears, unless the page already says it (the caller can give fuller words). */
  words: string;
}

export const REACTIONS: Record<ReactionName, ReactionEntry | undefined> = {
  // The owner's thumbs-up robot (2026-12-03), approved for "a card moved to Done". Played when I move a card into the
  // board's done column myself (src/art/reaction-rules.ts says exactly when).
  "card-done": { sheet: "/art/reaction-thumbs-up.webp", frames: 9, frameMs: 140, words: "Card moved to Done" },
  // Slots for the moments the owner listed, waiting for their art (nothing calls them yet):
  "assigned-to-you": undefined, // a card was assigned to you
  "comment-answered": undefined, // someone answered your comment
  "made-room": undefined, // you made a room
  "made-board": undefined, // you made a board
};

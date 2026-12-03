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
// One limit: a scene for "load" must loop within LOAD_MIN_MS (home/load-gate.ts, 2.16 s now), the load screen's
// shortest stay; picker.test.ts reads each load scene's frames and fails with the words "raise LOAD_MIN_MS" if not.
// TO TAKE ONE OUT: delete its entry. e2e/home.mjs and e2e/shot-signin.mjs force some scenes by id (robot-chess-alone,
// chess-night, robot-wave, friends-laughing); taking out one of those means changing them too.
// TO ADD A REACTION: drop its sprite sheet in public/art (prepare-art.py makes it from a GIF: frames side by side, the
// ground cut away) and fill its slot in REACTIONS. A page plays it with playReaction("<name>", ...).
//
// How to tell it works: src/art/picker.test.ts checks every entry (each place has a scene that fits at 390 and at
// 1440, every file named here exists in public/art, load scenes fit LOAD_MIN_MS); e2e/art.mjs shows each place at
// both widths, every scene eligible() gives it.
// What makes it stale: a new place (add it to Place and PLACE_RULES and render it with <Scene>), a file renamed in
// public/art, or a place whose box changes shape (then its rule changes).

/** The picture's outline: tall (portrait), wide (a strip, about 3 to 1), square, landscape (about 4 to 3 or 16 to 9). */
export type Shape = "tall" | "wide" | "square" | "landscape";

/** Where a scene can be shown. */
export type Place = "load" | "signin" | "empty-home" | "empty-room";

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
  {
    id: "chess-night", file: "/art/chess-night.webp", still: "/art/chess-night-still.webp", width: 478, height: 352, shape: "landscape",
    alt: "A girl and a small robot playing chess by lamplight at night, a cat asleep under the table.",
    places: ["load"],
  },
  {
    id: "robot-chess-alone", file: "/art/robot-chess-alone.webp", still: "/art/robot-chess-alone-still.webp", width: 306, height: 548, shape: "tall",
    alt: "A small robot alone at a chess board under a lamp, the chair across from it empty.",
    places: ["load", "empty-room"],
  },
  {
    id: "robot-wave", file: "/art/robot-wave.webp", still: "/art/robot-wave-still.webp", width: 408, height: 408, shape: "square",
    alt: "A small robot in a reading room, waving hello.",
    places: ["load", "empty-home"],
  },
  {
    id: "friends-laughing", file: "/art/friends-laughing.webp", still: "/art/friends-laughing-still.webp", width: 720, height: 237, shape: "wide",
    alt: "A girl and a small robot side by side, laughing together.",
    places: ["signin"],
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
];

/** Which shapes a place accepts, by the width of the screen (CSS pixels). The first rule that matches the width wins. */
export interface PlaceRule { maxWidth?: number; shapes: Shape[] }

export const PLACE_RULES: Record<Place, PlaceRule[]> = {
  // The load screen fills the screen: a phone held upright gets a tall or square picture, anything wider a landscape
  // or square one, so the picture is as big as the screen allows.
  load: [{ maxWidth: 600, shapes: ["tall", "square"] }, { shapes: ["landscape", "square"] }],
  // Above the sign-in form (beside it on a wide screen): a strip or a landscape scene; never tall (it would push the
  // form off a phone's first screen).
  signin: [{ shapes: ["wide", "landscape"] }],
  // In YOUR ROOMS with two buttons under it: square at every width, so the buttons stay near the top.
  "empty-home": [{ shapes: ["square"] }],
  // In the middle of an empty feed, which is tall at every width: tall or square.
  "empty-room": [{ shapes: ["tall", "square"] }],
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

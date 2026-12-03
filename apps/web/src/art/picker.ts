// What: which scene a place shows (src/art/registry.ts). A place takes one scene at random from the scenes that list
// it and whose shape it accepts at the screen's width, ONCE per page load: the choice is kept here for the life of the
// page, so a re-render, a remount or a resize never swaps the picture while it is open. A new page load may pick
// another one; that is the rotation.
// Forcing a pick (for the browser checks, and for anyone who wants to see one picture): ?art=<id> on any address
// forces that scene in every place that lists it; ?art=<place>:<id>,<place>:<id> forces it per place; ?art=random goes
// back to chance. The flag is kept in this tab's sessionStorage, so it survives the moves inside the app (sign-up to
// home). A forced id that the place does not list is ignored (the place picks as usual); a forced id is not held to
// the width rule, so a check can show any listed scene at any width.
// Why: the owner wants the pictures to rotate; a picture that changed under the reader would look broken; and the
// checks must be able to say which picture they expect.
// How to tell it works: src/art/picker.test.ts (stable per load, shape rules, forced picks); e2e/art.mjs.
// What makes it stale: a place that should change picture while open (it would need its own rule), or the flag's
// name clashing with a real query parameter on some page.
import { useState } from "react";
import { eligible, PLACE_RULES, SCENES, type Place, type SceneEntry } from "./registry";

// The width rule lives beside the data it reads (registry.ts), so the browser check (e2e/art.mjs) can load it with no
// React; it is offered here too, where the pages and tests have always found it.
export { eligible, shapesAt } from "./registry";

/** Forced picks: a scene id per place, or "*" for every place that lists that id. */
export type Forced = Partial<Record<Place | "*", string>>;

/**
 * One scene for a place. `random` gives a number in [0, 1). When nothing fits the width (a place that lost its
 * scenes), any scene the place lists is better than none; undefined only for a place no scene lists.
 */
export function pickScene(place: Place, width: number, random: () => number, forced: Forced = {}, scenes: SceneEntry[] = SCENES): SceneEntry | undefined {
  const listed = scenes.filter((s) => s.places.includes(place));
  const want = forced[place] ?? forced["*"];
  const hit = want ? listed.find((s) => s.id === want) : undefined;
  if (hit) return hit;
  const fits = eligible(place, width, scenes);
  const from = fits.length ? fits : listed;
  if (!from.length) return undefined;
  return from[Math.min(from.length - 1, Math.floor(random() * from.length))];
}

/** Read the flag: "robot-wave", "load:chess-night,signin:friends-laughing", or "random" / "" (nothing forced). */
export function parseForced(raw: string | null | undefined): Forced {
  const out: Forced = {};
  if (!raw || raw === "random") return out;
  for (const part of raw.split(",")) {
    const [a, b] = part.split(":").map((s) => s.trim());
    if (b === undefined) { if (a) out["*"] = a; continue; }
    if (a && b && a in PLACE_RULES) out[a as Place] = b;
  }
  return out;
}

const FORCE_KEY = "commons.art.force";

/** The flag for this tab: from the address when it carries ?art=, else what this tab was given earlier. */
export function forcedFromBrowser(): Forced {
  try {
    const fromUrl = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("art");
    if (fromUrl !== null) {
      if (fromUrl === "random" || fromUrl === "") sessionStorage.removeItem(FORCE_KEY);
      else sessionStorage.setItem(FORCE_KEY, fromUrl);
      return parseForced(fromUrl);
    }
    return parseForced(sessionStorage.getItem(FORCE_KEY));
  } catch {
    return {};
  }
}

export interface Picker { scene(place: Place): SceneEntry | undefined }

/** A picker that chooses once per place and keeps it. The app makes one per page load (below); tests make their own. */
export function createPicker(opts: { width: () => number; random: () => number; forced: () => Forced }): Picker {
  const chosen = new Map<Place, SceneEntry | undefined>();
  let forced: Forced | undefined;
  return {
    scene(place) {
      if (!chosen.has(place)) {
        forced ??= opts.forced();
        chosen.set(place, pickScene(place, opts.width(), opts.random, forced));
      }
      return chosen.get(place);
    },
  };
}

/** Read when the app's code loads, before the router can move off an address that carries ?art=. */
const pageForced: Forced = typeof window === "undefined" ? {} : forcedFromBrowser();

/** The page's picker: one per page load, so a place keeps its picture until the page is loaded again. */
export const pagePicker = createPicker({
  width: () => (typeof window === "undefined" ? 1440 : window.innerWidth),
  random: Math.random,
  forced: () => pageForced,
});

/** The scene for a place, chosen at its first render and never changed while the page is open. */
export function useScene(place: Place): SceneEntry | undefined {
  const [scene] = useState(() => pagePicker.scene(place));
  return scene;
}

// What: the one place a page asks for a reaction: playReaction("card-done", { userId }). It says yes or no at once
// and hands a yes to the layer (src/art/ReactionLayer.tsx, mounted once in main.tsx), which plays it.
// The rules for yes: the name has art in the registry; nothing is playing now (a second request while one plays is
// dropped, never queued: two thumbs-up in a row would read as a glitch); the device does not ask for less motion;
// and the person has not turned "Little celebrations" off in this browser.
// Why: one small store any page can call, with no context to thread through the tree.
// How to tell it works: src/art/reaction-rules.test.ts (the store's yes and no); e2e/art.mjs (it plays and leaves).
// What makes it stale: reactions that should queue, or one that must play beside another.
import { REACTIONS, type ReactionEntry, type ReactionName } from "./registry";
import { celebrationsOn, prefersReducedMotion, prefStore, type PrefStore } from "./reaction-rules";

export interface Play {
  id: number;
  name: ReactionName;
  entry: ReactionEntry;
  /** Words for the polite status line; empty when the page already says it. */
  words: string;
}

export interface PlayOptions {
  /** Whose switch to read; without one only the motion rule applies. */
  userId?: string;
  /** Fuller words than the registry's ("Card 4 moved to Shipped"). */
  words?: string;
  /** false: the page already announces the change (the card dialog's "In Done" line), so the layer stays quiet. */
  announce?: boolean;
}

export interface ReactionStore {
  play(name: ReactionName, opts?: PlayOptions): boolean;
  current(): Play | undefined;
  /** The layer calls this when a play has left the screen (or could not load). */
  finish(id: number): void;
  subscribe(fn: () => void): () => void;
}

export function createReactionStore(env: { reducedMotion: () => boolean; prefs: () => PrefStore | undefined }): ReactionStore {
  let now: Play | undefined;
  let next = 1;
  const fns = new Set<() => void>();
  const emit = () => { for (const f of fns) f(); };
  return {
    play(name, opts = {}) {
      const entry = REACTIONS[name];
      if (!entry || now || env.reducedMotion()) return false;
      if (opts.userId && !celebrationsOn(env.prefs(), opts.userId)) return false;
      now = { id: next++, name, entry, words: opts.announce === false ? "" : opts.words ?? entry.words };
      emit();
      return true;
    },
    current: () => now,
    finish(id) {
      if (now?.id !== id) return;
      now = undefined;
      emit();
    },
    subscribe(fn) {
      fns.add(fn);
      return () => { fns.delete(fn); };
    },
  };
}

/** The app's store. */
export const reactions = createReactionStore({ reducedMotion: prefersReducedMotion, prefs: prefStore });

/** Play a named reaction; true when it will play, false when it was dropped (see the header for why it may be). */
export const playReaction = (name: ReactionName, opts?: PlayOptions) => reactions.play(name, opts);

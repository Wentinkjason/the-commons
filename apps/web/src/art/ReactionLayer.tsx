// What: the reaction layer, mounted once for the whole app (main.tsx). When src/art/reactions.ts says yes to a
// reaction it loads the sprite sheet, finds a free spot in the bottom right corner, steps through the frames ONCE with
// a CSS animation (steps(), one iteration, fill forwards, so it stops on the last frame), rests there REST_MS, slides
// out over LEAVE_MS and is removed from the page. About 2.1 s for the thumbs-up (9 frames of 140 ms).
// It never takes focus (nothing in it is focusable), never takes a click (pointer-events: none), sits above the
// comment box and the bell instead of on them (it moves up past a comment box in the corner, and does not play if
// there is no free spot), and says its words in a polite status line only when the page passes words (the card
// dialog already says "In Done", so it passes none).
// Why a sprite sheet and not the GIF: a GIF cannot be told reliably to play once and stop on its last frame in every
// browser, and a GIF already played once does not play again without loading it again. CSS steps() over one image
// does both everywhere, needs no dependency, and stops dead under prefers-reduced-motion (which plays nothing anyway).
// How to tell it works: e2e/art.mjs (plays once when I move a card into Done and is gone after; not with the switch
// off; not under reduced motion). Rules: src/art/reaction-rules.test.ts.
// What makes it stale: a reaction that is not a sprite sheet, or a new thing fixed in the bottom right corner (add its
// selector to AVOID).
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { reactions, type Play } from "./reactions";
import "./Art.css";

/** The last frame rests this long before the robot leaves. */
export const REST_MS = 600;
/** The slide out. */
export const LEAVE_MS = 260;
/** A sheet that has not loaded by now is skipped (a late thumbs-up would thank the wrong moment). */
const LOAD_CAP_MS = 1500;
/** What the reaction must never cover. */
const AVOID = ".compose, .comment-form, .comment-edit, .nbell-btn, .nbell-panel";
const MARGIN = 12;

/** The reaction's size: 96 px on a phone up to 128 px on a wide screen. */
export const reactionSize = (vw: number) => Math.round(Math.min(128, Math.max(96, vw * 0.22)));

/**
 * Where it goes: the bottom right corner, moved up past anything in AVOID that it would cover. undefined when there
 * is no free spot below the top of the screen.
 */
export function placeReaction(size: number, vw: number, vh: number, avoid: Pick<DOMRect, "left" | "right" | "top" | "bottom">[]) {
  let bottom = MARGIN;
  for (let i = 0; i <= avoid.length; i++) {
    const box = { left: vw - MARGIN - size, right: vw - MARGIN, top: vh - bottom - size, bottom: vh - bottom };
    if (box.top < 0) return undefined;
    const hit = avoid.find((r) => r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top);
    if (!hit) return { right: MARGIN, bottom, size };
    bottom = vh - hit.top + MARGIN;
  }
  return undefined;
}

type Shown = { play: Play; right: number; bottom: number; size: number; leaving: boolean };

function loadSheet(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    const t = setTimeout(() => resolve(false), LOAD_CAP_MS);
    img.onload = () => { clearTimeout(t); resolve(true); };
    img.onerror = () => { clearTimeout(t); resolve(false); };
    img.src = src;
  });
}

export function ReactionLayer() {
  const play = useSyncExternalStore(reactions.subscribe, reactions.current);
  const [shown, setShown] = useState<Shown>();
  const [words, setWords] = useState("");

  useEffect(() => {
    if (!play) return;
    let live = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const done = () => { if (!live) return; setShown(undefined); setWords(""); reactions.finish(play.id); };
    void loadSheet(play.entry.sheet).then((ok) => {
      if (!live) return;
      const avoid = [...document.querySelectorAll(AVOID)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
      const spot = ok ? placeReaction(reactionSize(innerWidth), innerWidth, innerHeight, avoid) : undefined;
      if (!spot) return done();
      setShown({ play, ...spot, leaving: false });
      setWords(play.words);
      const playMs = play.entry.frames * play.entry.frameMs;
      timers.push(setTimeout(() => { if (live) setShown((s) => (s ? { ...s, leaving: true } : s)); }, playMs + REST_MS));
      timers.push(setTimeout(done, playMs + REST_MS + LEAVE_MS));
    });
    return () => {
      live = false;
      for (const t of timers) clearTimeout(t);
      // Unmounted mid-play (React's test double-run, or the app going away): let the next request through.
      reactions.finish(play.id);
      setShown(undefined);
      setWords("");
    };
  }, [play]);

  const e = shown?.play.entry;
  return createPortal(
    <>
      {/* Always in the page, so a screen reader already knows the region when words arrive. */}
      <div className="reaction-words" role="status" aria-live="polite">{words}</div>
      {shown && e && (
        <div
          className={`reaction${shown.leaving ? " leaving" : ""}`} aria-hidden="true" data-reaction={shown.play.name}
          style={{ right: shown.right, bottom: shown.bottom, width: shown.size, height: shown.size }}
        >
          <div
            className="reaction-sprite"
            style={{
              backgroundImage: `url(${e.sheet})`,
              backgroundSize: `${e.frames * 100}% 100%`,
              animation: `reaction-play ${e.frames * e.frameMs}ms steps(${e.frames}, jump-none) 1 forwards`,
            }}
          />
        </div>
      )}
    </>,
    document.body,
  );
}

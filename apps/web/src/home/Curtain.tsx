// What: the full-screen picture the load screen (home/LoadScreen.tsx) and the cutscenes between spaces
// (home/Cutscene.tsx) both draw: one of the owner's scenes, whole and unsmoothed on the navy ground, above a name card
// with the pixel progress bar and LOADING…. Drawn outside #root (a portal into <body>). The two differ only in their
// root class (.loadscreen or .cutscene, Home.css), their words, and what they do with the page under them (the load
// screen makes #root inert; a cutscene lets every click and key through: see Cutscene.tsx).
// Why: the owner (TG 37039, 2026-12-04) wants the cutscenes to be "same exact thing as the load screen": one markup,
// so the two can never drift apart.
// How to tell it works: e2e/home.mjs and e2e/art.mjs (the load screen), e2e/cutscene.mjs (a cutscene).
// What makes it stale: a curtain that needs more than a picture and a card (then it grows a child slot).
import { createPortal } from "react-dom";
import { ScenePicture } from "../art/Scene";
import type { SceneEntry } from "../art/registry";
import "./Home.css";

export function Curtain({ kind, leaving, scene, label, title, heading = false, space }: {
  kind: "loadscreen" | "cutscene";
  /** Fading out: it takes no clicks from the first frame of the fade. */
  leaving: boolean;
  scene?: SceneEntry;
  /** The status's accessible name ("Loading The Commons", "Opening Library"). */
  label: string;
  /** The card's big words. */
  title: string;
  /** The load screen's title is the page's h1 while it covers everything; a cutscene's sits beside the page's own. */
  heading?: boolean;
  /** A cutscene's space (data-space, for the checks). */
  space?: string;
}) {
  return createPortal(
    <div className={`${kind}${leaving ? " leaving" : ""}`} role="status" aria-live="polite" aria-label={label} data-space={space}>
      {/* The owner's scene: the whole picture, shown entire (never cropped) and unsmoothed on the navy ground, its box
          reserved by its own size so nothing jumps while the file arrives. Decoration: the words below say what this
          is. A device that asks for less motion gets the still frame (ScenePicture's <source>). */}
      {scene && <ScenePicture scene={scene} className="loadscreen-art" decorative />}
      <div className="loadscreen-card">
        {heading ? <h1 className="pix loadscreen-title">{title}</h1> : <p className="pix loadscreen-title">{title}</p>}
        <div className="loadscreen-bar" aria-hidden="true"><span /><span /><span /><span /><span /></div>
        <p className="pix loadscreen-hint">LOADING…</p>
      </div>
    </div>,
    document.body,
  );
}

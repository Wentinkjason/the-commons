// What: the full-screen load picture between sign-in and the home page (PHASE1-SPEC "Home page", 2026-12-02): one of
// the owner's scenes, the site's name and a small pixel progress hint, cross-fading to the page underneath. When it
// shows and leaves is home/load-gate.ts.
// Rotation (2026-12-03): the scene comes from the registry's load-screen set (src/art/registry.ts), chosen once per
// page load to suit the screen (src/art/picker.ts): tall or square on a phone, landscape or square on anything wider.
// Why: Jason (2026-12-02): "a transitionary load screen between when you sign in and when you get to the home page".
// How to tell it works: e2e/home.mjs sees it after sign-up and on a cold load, then the home page; load-gate.test.ts;
// e2e/art.mjs shows each load-screen scene at 390 and 1440 (forced with ?art=) and the still under reduced motion.
// What makes it stale: the gate's rules. New art is one entry in src/art/registry.ts with "load" in its places.
// Repair (2026-12-02, testers): the keyboard reached under the picture (Tab then Enter opened a rail link while the
// picture covered the page; the mouse was already blocked). While it covers the page the app's root (#root) is inert:
// nothing under it takes focus, a key or a click. The picture itself is drawn outside #root (a portal into <body>), so
// it stays announced; the root stops being inert in the same commit that starts the fade ("leaving"), so the page is
// usable from the first frame of the fade. e2e/home.mjs step 9b proves it with real Tab and Enter presses.
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import { useAuth } from "../auth";
import { bootGate, isShellPath } from "./load-gate";
import { useScene } from "../art/picker";
import { ScenePicture } from "../art/Scene";
import "./Home.css";

export function LoadScreen() {
  const { ready, me } = useAuth();
  const loc = useLocation();
  // A cold load: the first render of the app starts the gate (a sign-in starts it from AuthPage).
  useState(() => {
    if (bootGate.state().phase === "off") bootGate.start(isShellPath(loc.pathname));
    return true;
  });
  const st = useSyncExternalStore(bootGate.subscribe, bootGate.state);
  const scene = useScene("load"); // chosen at the first render, kept for the page's life
  useEffect(() => {
    if (ready) bootGate.authSettled(!!me);
  }, [ready, me]);
  const covering = st.phase === "showing";
  useLayoutEffect(() => {
    const root = document.getElementById("root");
    if (!root) return;
    root.inert = covering;
    return () => { root.inert = false; };
  }, [covering]);
  if (st.phase === "off" || st.phase === "gone") return null;
  return createPortal(
    <div className={`loadscreen${st.phase === "leaving" ? " leaving" : ""}`} role="status" aria-live="polite" aria-label="Loading The Commons">
      {/* The owner's scene (src/art/registry.ts, "load"): the whole picture, shown entire (never cropped) and
          unsmoothed on the navy ground, its box reserved by its own size so nothing jumps while the file arrives.
          Decoration: the name below says what this is. A device that asks for less motion gets the still frame.
          (The chess game was the only picture here until the rotation; before it, the night lounge,
          /art/commons-lounge*.jpg, which stays in public/art.) */}
      {scene && <ScenePicture scene={scene} className="loadscreen-art" decorative />}
      <div className="loadscreen-card">
        <h1 className="pix loadscreen-title">THE COMMONS</h1>
        <div className="loadscreen-bar" aria-hidden="true"><span /><span /><span /><span /><span /></div>
        <p className="pix loadscreen-hint">LOADING…</p>
      </div>
    </div>,
    document.body,
  );
}

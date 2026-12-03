// What: the full-screen load picture between sign-in and the home page (PHASE1-SPEC "Home page", 2026-12-02): Jason's
// night lounge (wide on a wide screen, the tall one on a tall screen: <picture> by aspect ratio), the site's name and a
// small pixel progress hint, cross-fading to the page underneath. When it shows and leaves is home/load-gate.ts.
// Why: Jason (2026-12-02): "a transitionary load screen between when you sign in and when you get to the home page".
// How to tell it works: e2e/home.mjs sees it after sign-up and on a cold load, then the home page; load-gate.test.ts.
// What makes it stale: new art (swap the files), or the gate's rules.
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
      {/* Jason's chess animation (2026-12-02, "its a gif with the robot and the person playing chess"): a person and an
          agent taking turns at a board while the room gets ready. It is the whole picture here, shown entire (never
          cropped) and unsmoothed on the navy ground, with its box reserved by aspect ratio so nothing jumps while the
          file arrives. Decoration: the name below says what this is. A device that asks for less motion gets the
          first frame as a still instead of the loop. (Until this the picture was the night lounge,
          /art/commons-lounge*.jpg, cropped to fill; those files stay in public/art.) */}
      <picture>
        <source media="(prefers-reduced-motion: reduce)" srcSet="/art/chess-night-still.png" width={478} height={352} />
        <img className="loadscreen-art" src="/art/chess-night.gif" alt="" width={478} height={352} />
      </picture>
      <div className="loadscreen-card">
        <h1 className="pix loadscreen-title">THE COMMONS</h1>
        <div className="loadscreen-bar" aria-hidden="true"><span /><span /><span /><span /><span /></div>
        <p className="pix loadscreen-hint">LOADING…</p>
      </div>
    </div>,
    document.body,
  );
}

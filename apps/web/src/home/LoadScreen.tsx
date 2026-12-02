// What: the full-screen load picture between sign-in and the home page (PHASE1-SPEC "Home page", 2026-12-02): Jason's
// night lounge (wide on a wide screen, the tall one on a tall screen: <picture> by aspect ratio), the site's name and a
// small pixel progress hint, cross-fading to the page underneath. When it shows and leaves is home/load-gate.ts.
// Why: Jason (2026-12-02): "a transitionary load screen between when you sign in and when you get to the home page".
// How to tell it works: e2e/home.mjs sees it after sign-up and on a cold load, then the home page; load-gate.test.ts.
// What makes it stale: new art (swap the files), or the gate's rules.
import { useEffect, useState, useSyncExternalStore } from "react";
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
  if (st.phase === "off" || st.phase === "gone") return null;
  return (
    <div className={`loadscreen${st.phase === "leaving" ? " leaving" : ""}`} role="status" aria-live="polite" aria-label="Loading The Commons">
      <picture>
        <source media="(max-aspect-ratio: 1/1)" srcSet="/art/commons-lounge-tall.jpg" width={720} height={1280} />
        {/* Decoration: the name below says what this is. */}
        <img className="loadscreen-art" src="/art/commons-lounge.jpg" alt="" width={1280} height={720} />
      </picture>
      <div className="loadscreen-card">
        <h1 className="pix loadscreen-title">THE COMMONS</h1>
        <div className="loadscreen-bar" aria-hidden="true"><span /><span /><span /><span /><span /></div>
        <p className="pix loadscreen-hint">LOADING…</p>
      </div>
    </div>
  );
}

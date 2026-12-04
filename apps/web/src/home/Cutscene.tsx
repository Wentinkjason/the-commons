// What: the cutscene between spaces (PLAN.md "Added 2026-12-04 (Jason, TG 37039)"): when a link takes someone into a
// space from another one (WORK to LIBRARY, Home to TABLES, a profile to the Library), or into a room of a space that
// has its own picture (GAMES' chess room), the space's picture (the art registry's "cut-<space>" place, or the room's:
// src/art/registry.ts) covers the page in the load screen's exact look
// (home/Curtain.tsx), then fades to the page. When it shows and how long it stays: home/cutscene-rules.ts.
// It is drawn after the routes, so the new page has mounted (and said whether it is still loading) before this
// component's layout effect sees the move; it starts in that effect, before the browser paints, so the new page never
// flashes before the picture.
// Input: a cutscene never takes the keyboard or the mouse. It is not inert-making (the page keeps the focus it had:
// the spine link that was pressed, or the floating chat's message box) and it lets every click through
// (pointer-events: none, Home.css), so nothing is ever blocked, during or after; it holds no focusable thing, so it can
// never trap the focus. It sits under the floating chat (z-index 23 against the chat's 24), which keeps working over it.
// A move elsewhere while it is up (back, Home, another page) ends it at once with its fade.
// Warming: once the load screen has gone for a signed-in person, while the browser is idle, the live spaces' pictures
// (their stills under reduced motion) are fetched, so a cutscene's picture is there when it opens; not with Save-Data.
// Why: the owner: "If you click on chess it shows the people playing chess and then it transitions into the chess
// game page. Same with the tabletop dice game adventure thing." "Yeah same exact thing as the load screen".
// How to tell it works: home/cutscene-view.test.tsx (jsdom, in a router); e2e/cutscene.mjs (WORK to LIBRARY shows the
// Library's picture then the page, within a space none, reduced motion the still, a phone, the floating chat over it).
// What makes it stale: the router's navigation types, the shell's z-index ladder, or a space whose page loads somewhere
// usePageLoading can't see.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { SPACES, liveSpaces } from "@commons/shared";
import { useAuth } from "../auth";
import { pagePicker } from "../art/picker";
import { CUT_ROOMS, cutPlace } from "../art/registry";
import { Curtain } from "./Curtain";
import { bootGate } from "./load-gate";
import { cutGate, cutRoomOf, cutSpaceOf, cutsceneFor, pageLoads, type CutTarget, type NavKind } from "./cutscene-rules";

export function Cutscene() {
  const loc = useLocation();
  const nav = useNavigationType();
  const prev = useRef<string>();
  const shown = useRef<CutTarget>();
  const [target, setTarget] = useState<CutTarget>();
  useLayoutEffect(() => {
    const from = prev.current;
    prev.current = loc.pathname;
    const boot = bootGate.state().phase;
    const to = cutsceneFor({ from, to: loc.pathname, nav: String(nav) as NavKind, loadScreenUp: boot === "showing" || boot === "leaving" });
    if (to && pagePicker.scene(to.place)) {
      shown.current = to;
      setTarget(to);
      cutGate.start(true);
      pageLoads.check(); // nothing loading: it leaves after its shortest stay
    } else if (shown.current && cutGate.state().phase === "showing") {
      const space = cutSpaceOf(loc.pathname);
      const left = space !== shown.current.space || (shown.current.room && cutRoomOf(loc.pathname, space) !== shown.current.room);
      if (left) cutGate.cut(); // gone somewhere else before it ended
    }
  }, [loc.key]); // eslint-disable-line react-hooks/exhaustive-deps -- one look per move

  useWarmCutscenes();

  const st = useSyncExternalStore(cutGate.subscribe, cutGate.state, cutGate.state);
  if (st.phase === "off" || st.phase === "gone" || !target) return null;
  const info = SPACES.find((s) => s.id === target.space);
  const name = target.room?.name ?? info?.name ?? target.space;
  return (
    <Curtain kind="cutscene" leaving={st.phase === "leaving"} scene={pagePicker.scene(target.place)}
      label={`Opening ${name}`} title={target.room?.label ?? info?.label ?? target.space.toUpperCase()} space={target.space} />
  );
}

let warmed = false;

/** Fetch the live spaces' (and their rooms') cutscene pictures once, idle, after the load screen has gone for someone signed in. */
function useWarmCutscenes(): void {
  const { me } = useAuth();
  const boot = useSyncExternalStore(bootGate.subscribe, bootGate.state, bootGate.state);
  useEffect(() => {
    if (warmed || !me || boot.phase !== "gone" || typeof window === "undefined") return;
    warmed = true;
    const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
    if (saveData) return;
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const live = liveSpaces().map((s) => s.id);
    const places = [...live.map((id) => cutPlace(id)), ...CUT_ROOMS.filter((r) => live.includes(r.space)).map((r) => r.place)];
    const run = () => {
      for (const place of places) {
        const scene = pagePicker.scene(place);
        if (!scene) continue;
        const img = new Image();
        img.decoding = "async";
        img.src = reduce ? scene.still : scene.file;
      }
    };
    const idle = (window as { requestIdleCallback?: (fn: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (idle) idle(run, { timeout: 4000 });
    else setTimeout(run, 1500);
  }, [me, boot.phase]);
}

// What: the arena bosses' picture page (2026-12-17, card #8): the REAL arena pane (ArenaPanel: the turn strip, the boss
// bar, the board in 3D or FLAT, the action bar with USE) drawing one of the boss fixtures (boss-fixtures.ts), or a
// "play": one fixture's view, then the next with the log entries between them, so the board animates that beat (the
// browser check freezes it with window.__commonsArena.pauseAt for a picture). Served by `vite` from apps/web as
// /e2e/arena-boss-lab.html?fx=<key>|play=<key>&mode=3d|flat&reduce=0|1; never part of the app's build (nothing in the
// app imports it; vite.config.ts builds index.html and avatar.html only). At 1280 px and wider the pane sits between a
// room-list rail and a STORY column, as a table's page does with its story beside the board.
// Why: the engine lane isn't merged, so the web is pictured on hand-made views; and the owner judges the fights from
// pictures the boards the site really uses draw.
// How to tell it works: e2e/arena-boss.mjs loads it, waits for window.__bossWebLab.ready, screenshots it, and for a play
// calls window.__bossWebLab.play() after pauseAt.
// What makes it stale: ArenaPanel's props, the engine lane merging (then real recorded games can replace the fixtures).
import "@fontsource/press-start-2p/400.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "../styles.css";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ArenaView, Room, RoomMember, TableView } from "@commons/shared";
import { ArenaPanel } from "./ArenaPanel";
import { FIXTURES, FIXTURE_ME, PLAYS, fixtureByKey, fixtureLegal, fixtureView, playViews, type FixtureSpec } from "./boss-fixtures";
import { ARENA_VIEW_KEY } from "../games/view-pref";
import { ARENA_MOTION_KEY } from "./arena-anim";

declare global {
  interface Window {
    __bossWebLab?: { ready: boolean; error?: string; fixtures: string[]; plays: string[]; play(): void; played: boolean };
  }
}

const q = new URLSearchParams(location.search);
const mode = q.get("mode") === "flat" ? "flat" : "3d";
try {
  localStorage.setItem(ARENA_VIEW_KEY, mode);
  localStorage.setItem(ARENA_MOTION_KEY, q.get("reduce") === "1" ? "reduce" : "full");
} catch { /* storage blocked: the page's defaults */ }

const play = q.get("play") ? PLAYS.find((p) => p.key === q.get("play")) : undefined;
const spec: FixtureSpec | undefined = play ? fixtureByKey(play.from) : fixtureByKey(q.get("fx") ?? FIXTURES[0].key);
const views = play ? playViews(play) : undefined;

const room = { id: "r_lab", name: "The boss lab", kind: "table", myRole: "owner", createdAt: SEEN() } as unknown as Room;
function SEEN() { return "2026-12-17T20:00:00.000Z"; }

function tableOf(v: ArenaView, f: FixtureSpec): TableView {
  return {
    id: "LAB", roomId: room.id, name: "The boss lab", visibility: "private", createdAt: SEEN(), status: "open", order: [], round: v.round, rev: 1,
    lastPlayedAt: SEEN(), seats: f.heroes.map((h) => ({ member: { type: "user", id: h.me ? FIXTURE_ME : `u_${h.name.toLowerCase()}` }, characterName: h.name, seatedAt: SEEN(), hero: h.kind })),
    arena: v,
  } as unknown as TableView;
}
const members = (f: FixtureSpec): RoomMember[] => f.heroes.map((h) => ({ type: "user", id: h.me ? FIXTURE_ME : `u_${h.name.toLowerCase()}`, name: h.me ? "Jason" : h.name === "Pip" ? "Blake" : h.name === "Wren" ? "Ren" : "Sam", role: "member", isAgent: false }));

function Lab() {
  const [view, setView] = useState<ArenaView | undefined>(() => (views ? views.from : spec ? fixtureView(spec) : undefined));
  if (window.__bossWebLab) window.__bossWebLab.play = () => { if (views) { setView(views.to); window.__bossWebLab!.played = true; } };
  if (!spec || !view) return <p>No such fixture.</p>;
  const legalSpec = play && view === views?.to ? play.to : spec;
  return (
    <div className="lab-layout">
      <div className="lab-rail" aria-hidden="true" />
      <main className="lab-pane arena-pane">
        <ArenaPanel room={room} table={tableOf(view, spec)} take={() => undefined} reload={async () => undefined} meId={FIXTURE_ME} members={members(spec)}
          options={(a) => fixtureLegal(legalSpec, a)} />
      </main>
      <aside className="lab-story" aria-hidden="true"><p className="pix">STORY</p></aside>
    </div>
  );
}

const style = document.createElement("style");
style.textContent = `
  html, body, #root { margin: 0; min-height: 100%; background: var(--navy, #14183a); }
  .lab-layout { display: flex; min-height: 100vh; }
  .lab-rail { display: none; flex: 0 0 220px; background: #10142f; border-right: 3px solid var(--line, #3b4489); }
  .lab-pane { flex: 1; min-width: 0; }
  .lab-story { display: none; flex: 0 0 360px; border-left: 3px solid var(--line, #3b4489); padding: 12px; color: var(--dim, #8f96c8); font-size: 9px; }
  @media (min-width: 1280px) { .lab-rail, .lab-story { display: block; } }
`;
document.head.appendChild(style);
window.__bossWebLab = { ready: false, fixtures: FIXTURES.map((f) => f.key), plays: PLAYS.map((p) => p.key), play: () => undefined, played: false };
try {
  createRoot(document.getElementById("root")!).render(<StrictMode><Lab /></StrictMode>);
  window.__bossWebLab.ready = true;
} catch (e) {
  window.__bossWebLab.error = e instanceof Error ? e.message : String(e);
  window.__bossWebLab.ready = true;
}

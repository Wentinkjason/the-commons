// What: the arena bosses' picture page (card #8, the art lane): the REAL arena board (ArenaBoard: FLAT, 3D, the unit
// card) on its own page with one boss in a given look standing beside a Knight (on the hex its art rises over) and an
// Ogre, the Knight's turn with lit hexes round the boss and the boss a target. Served by vite from apps/web as
// /e2e/arena-boss-art.html?boss=<kind>&look=<look>&mode=flat|3d; never part of the app's build (nothing in the app
// imports it; vite.config.ts builds index.html and avatar.html only).
// Why: the art is checked by looking at it on the board the site draws, before the engine lane can bring a boss to a
// real table (no mock game reaches a boss yet).
// How to tell it works: e2e/arena-boss-art.mjs waits for window.__bossLab.ready and shoots it, and reads the 3D board's
// numbers through window.__commonsArena.stats().
// What makes it stale: ArenaBoard's props, the engine's boss view landing (then a real table can show it), bossLook.
import "@fontsource/press-start-2p/400.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "../styles.css";
import "./Arena.css";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  ARENA_MAPS, UNIT_STATS, hexKey, isBossKind, mapHexes, type ArenaLegal, type ArenaUnit, type ArenaUnitKind, type ArenaView, type BossKind, type Hex,
} from "@commons/shared";
import { ARENA_VIEW_KEY } from "../games/view-pref";
import { ArenaBoard } from "./ArenaBoard";
import { ARENA_MOTION_KEY } from "./arena-anim";

const MAP_OF: Record<BossKind, ArenaView["map"]> = {
  cairnking: "cairn-field", undertow: "flooded-hall", conductor: "last-stop", bellfounder: "bellfounders-floor", corvin: "ashen-stacks",
};

const q = new URLSearchParams(location.search);
const boss = (q.get("boss") ?? "cairnking") as BossKind;
const look = q.get("look") ?? "base";
const mode = q.get("mode") === "3d" ? "3d" : "flat";
try { localStorage.setItem(ARENA_VIEW_KEY, mode); localStorage.setItem(ARENA_MOTION_KEY, "reduce"); } catch { /* none */ }

const map = isBossKind(boss) ? MAP_OF[boss] : "cairn-field";
const tiles = mapHexes(ARENA_MAPS[map]);
const open = new Set(tiles.filter((t) => t.tile === "floor").map((t) => hexKey(t.hex)));
const isOpen = (h: Hex) => open.has(hexKey(h));
// The boss on the floor hex nearest the map's middle with floor up-left and up-right of it (where its art rises) and
// to its left. The Knight beside it (west), or with knight=nw on the hex its art rises over (the worst case for a tap).
const mid = tiles.reduce((a, t) => ({ q: a.q + t.hex.q / tiles.length, r: a.r + t.hex.r / tiles.length }), { q: 0, r: 0 });
const spot = tiles.filter((t) => t.tile === "floor" && isOpen({ q: t.hex.q, r: t.hex.r - 1 }) && isOpen({ q: t.hex.q + 1, r: t.hex.r - 1 }) && isOpen({ q: t.hex.q - 1, r: t.hex.r }))
  .sort((a, b) => Math.hypot(a.hex.q + a.hex.r / 2 - mid.q - mid.r / 2, a.hex.r - mid.r) - Math.hypot(b.hex.q + b.hex.r / 2 - mid.q - mid.r / 2, b.hex.r - mid.r))[0].hex;
const knightAt = q.get("knight") === "nw" ? { q: spot.q, r: spot.r - 1 } : { q: spot.q - 1, r: spot.r };
const ogreAt = [{ q: spot.q + 2, r: spot.r }, { q: spot.q - 2, r: spot.r }, { q: spot.q + 2, r: spot.r - 1 }, { q: spot.q - 1, r: spot.r + 1 }].find(isOpen) ?? { q: spot.q + 1, r: spot.r + 1 };

const unit = (kind: ArenaUnitKind, at: Hex, side: "hero" | "monster", extra: Partial<ArenaUnit> = {}): ArenaUnit =>
  ({ kind, side, name: UNIT_STATS[kind].name, q: at.q, r: at.r, hp: UNIT_STATS[kind].hp, dealt: 0, felled: 0, healed: 0, ...extra }) as ArenaUnit;
const units: ArenaUnit[] = [
  unit("knight", knightAt, "hero", { name: "Mara", member: { type: "user", id: "u_lab" } }),
  unit(boss, spot, "monster", look === "dazed" ? { effects: [{ kind: "dazed", by: 0, turns: 1 }] } : {}),
  unit("ogre", ogreAt, "monster"),
];
const phase = look === "phase3" || look === "dazed" ? 3 : look === "phase2" ? 2 : 1;
const arena = {
  id: "lab", map, mapName: ARENA_MAPS[map].name, status: "playing", round: 3, roundLimit: 30, order: [0, 1, 2],
  turn: { unit: 0, number: 9, moved: false }, units, init: { faces: [], mods: [] }, log: [],
  startedBy: { type: "user", id: "u_lab" }, startedAt: "2026-12-17T00:00:00Z",
  boss: { kind: boss, status: "up", unit: 1, anchor: spot, phase, turn: 2, beat: 0, marks: [], seq: 0 },
} as unknown as ArenaView;
// The Knight's lit moves: every open hex within two of the boss that nobody stands on (over and round its art).
const taken = new Set(units.map((u) => hexKey(u)));
const moves = tiles.filter((t) => t.tile === "floor" && !taken.has(hexKey(t.hex)) && Math.max(Math.abs(t.hex.q - spot.q), Math.abs(t.hex.r - spot.r), Math.abs(t.hex.q + t.hex.r - spot.q - spot.r)) <= 2)
  .map((t) => ({ q: t.hex.q, r: t.hex.r, cost: 1, targets: [] as number[] }));
const legal = { unit: 0, moves, attack: q.get("target") === "0" ? [] : [1], heal: [], wait: true, abilities: [], bonus: false } as unknown as ArenaLegal;

declare global { interface Window { __bossLab?: { ready: boolean; boss: Hex; knight: Hex; ogre: Hex; map: string } } }
createRoot(document.getElementById("lab")!).render(createElement(ArenaBoard, {
  arena, legal, player: () => "Lab", onMove: () => undefined, onTarget: () => undefined,
}));
window.__bossLab = { ready: true, boss: spot, knight: knightAt, ogre: ogreAt, map };

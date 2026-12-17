// What: HEX-ARENA-SPEC in the in-browser mock (VITE_MOCK on): seats with heroes and the arena at the mock's tables, run
// by the same game the API runs (packages/shared arena.ts), with the API's sentences and statuses, the same stored lines
// (arenaLineSystems) posted into the table's room as message.created, and `game.state` with the TableView after every
// change. The seeded table, The Sunken Library, has Ren (my agent) seated as Bolt, a cleric: on Ren's turn it plays by
// itself a moment later (heal the most hurt hero in reach; else strike the weakest in reach; else walk toward the
// nearest monster), so a mock game has a second hero moving live.
// Why: the web is clicked through without the API in mock mode; the arena there must look and refuse like the server's.
// Dice: crypto.getRandomValues (mock-dice.ts cryptoFace), the only place the web rolls, and only in mock mode. The
// browser check can queue faces through `window.__commonsMockArena` (`queue(...faces)`, `rest(face)`) to reach a win or a
// loss quickly; never in a real build (mock.ts is not in one: mock-off.ts).
// How to tell it works: api/mock-arena.test.ts; e2e/arena.mjs's mock pass.
// 2026-12-05 (the arena contest): START takes the map picked, read as the API reads it.
// What makes it stale: the API's arena routes changing (tabletop/arena.ts), T2b's seat and GM controls on the mock.
import {
  ARENA_ACTIONS, ARENA_LIMITS, ARENA_SENTENCES as A, DEFAULT_ARENA_MAP, PLAY_SENTENCES, TABLE_SENTENCES as S, actHero, arenaLineSystems,
  arenaLineBody, arenaText, arenaView, cloneArena, currentUnit, driveNpcs, endArena, heroOf, hexDistance, isArenaMapKey, isHeroKind, isNpc,
  isNpcPick, legalFor, moveHero, NPC_FILL, npcHeroes, npcParty, npcRoom, npcsAgain, startArena, systemLineBody, type NpcPick,
  type ArenaActRequest, type ArenaMapKey, type ArenaMoveRequest, type ArenaRead, type ArenaStartRequest, type ArenaState, type HeroKind,
  type RenameSeatRequest, type SeatMember,
  type StoredSystemLine, type TableSeat, type TableView, type TakeSeatRequest,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import { cryptoFace } from "./mock-dice";
import type { ArenaApi } from "./arena";

interface MockArena { id: string; state: ArenaState; startedBy: SeatMember; startedAt: string; finishedAt?: string }
interface MockTableState { seats: TableSeat[]; arena?: MockArena; turnNumber: number; rev: number }

export interface MockArenaDeps {
  me: () => SeatMember;
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  /** The table room I'm in with this short id: its id, name and my role; undefined when there is none. */
  tableRoom: (tid: string) => { id: string; role: string } | undefined;
  /** The table view as the mock answers it (mock.ts tableView: the shell, decorated here). */
  baseView: (tid: string) => TableView;
  /** Post these lines in the room as `actor` (message.created to the room). */
  postLines: (roomId: string, actor: SeatMember, lines: { system: StoredSystemLine; body: string }[]) => void;
  /** `game.state` to the room. */
  emitTable: (roomId: string, view: TableView) => void;
  /** Seeded seats at a table, by its short id (Ren at The Sunken Library). */
  seed?: Record<string, TableSeat[]>;
}

const bad = (status: number, sentence: string) => new ApiRequestError(status, status === 404 ? "not_found" : status === 403 ? "forbidden" : status === 409 ? "conflict" : "bad_request", sentence);
const STATUS: Record<string, number> = {
  [A.over]: 409, [A.notYourTurn]: 403, [A.moved]: 409, [A.cantReach]: 400, [A.needTarget]: 400, [A.notInReach]: 400,
  [A.clericOnly]: 400, [A.healWho]: 400,
};
const same = (a: SeatMember, b: SeatMember) => a.type === b.type && a.id === b.id;

export function mockArena(deps: MockArenaDeps) {
  const tables = new Map<string, MockTableState>();
  let queue: number[] = [];
  let rest: number | undefined;
  let lastStart: ArenaStartRequest | undefined;
  /** A whole number from 0 to n - 1: a queued face first (for a d20 or a d4), then `rest`, else crypto. */
  const draw = (n: number): number => {
    if (n === 20 || n === 4) {
      const face = queue.length ? queue.shift()! : rest;
      if (face !== undefined) return Math.min(face, n) - 1;
    }
    return cryptoFace(n) - 1;
  };

  const stateOf = (tid: string): MockTableState => {
    let t = tables.get(tid);
    if (!t) {
      t = { seats: (deps.seed?.[tid] ?? []).map((x) => ({ ...x, member: { ...x.member } })), turnNumber: 0, rev: 1 };
      tables.set(tid, t);
    }
    return t;
  };

  /** The TableView with the mock's seats and arena (mock.ts's tableView calls this). */
  function decorate(view: TableView): TableView {
    const t = stateOf(view.id);
    return {
      ...view, seats: t.seats.map((x) => ({ ...x, member: { ...x.member } })), rev: view.rev + t.rev - 1,
      ...(t.arena ? {
        arena: arenaView(t.arena.state, {
          id: t.arena.id, turnNumber: t.turnNumber, startedBy: t.arena.startedBy, startedAt: t.arena.startedAt,
          ...(t.arena.finishedAt ? { finishedAt: t.arena.finishedAt } : {}),
        }),
      } : {}),
    };
  }

  function find(tid: string) {
    deps.requireSession();
    const room = deps.tableRoom(tid);
    if (!room) throw bad(404, S.tableNotFound);
    return { room, t: stateOf(tid.toUpperCase()) };
  }

  const changed = (tid: string, roomId: string): TableView => {
    const t = stateOf(tid);
    t.rev += 1;
    const v = deps.baseView(tid);
    deps.emitTable(roomId, v);
    return v;
  };

  /** Apply a played change: the turn number, the lines, the event; then Ren's turn if it is Ren's. */
  function played(tid: string, roomId: string, actor: SeatMember, before: ArenaState, s: ArenaState, extra = 0): TableView {
    const t = stateOf(tid);
    // 2026-12-10: the NPCs whose turns come up play them now, as the API's driveOn does (every entry kept for the lines).
    const added = s.log.filter((e) => e.n >= before.seq);
    driveNpcs(s, draw, (more) => added.push(...more));
    const ended = before.status === "playing" && s.status !== "playing";
    t.turnNumber += s.turns - before.turns + extra + (ended ? 1 : 0);
    t.arena!.state = s;
    if (ended) t.arena!.finishedAt = new Date().toISOString();
    // 2026-12-05: a roll's body (and the end's tally's) named from this arena, as the API's message views give every
    // reader (arena-lines.ts).
    const lines = arenaLineSystems(tid, t.arena!.id, s, added).map((system) => ({
      system,
      body: arenaLineBody(system, s.units), // a roll, the tally or (card #24) an ability, named from this arena
    }));
    if (lines.length) deps.postLines(roomId, actor, lines);
    const v = changed(tid, roomId);
    scheduleAgents(tid, roomId);
    return v;
  }

  /** A mock agent whose hero holds the turn plays it a moment later. */
  function scheduleAgents(tid: string, roomId: string) {
    const t = stateOf(tid);
    const s = t.arena?.state;
    const u = s ? currentUnit(s) : undefined;
    const who = u === undefined ? undefined : s!.units[u].member;
    if (!who || who.type !== "agent") return;
    const at = t.turnNumber;
    setTimeout(() => {
      if (stateOf(tid).turnNumber !== at) return;
      try { agentTurn(tid, roomId, who); } catch { /* the page moved on */ }
    }, 700);
  }

  function agentTurn(tid: string, roomId: string, who: SeatMember) {
    const t = stateOf(tid);
    const before = t.arena!.state;
    const s = cloneArena(before);
    const me = heroOf(s, who)!;
    const legal = legalFor(s);
    if (!legal || legal.unit !== me) return;
    const hurt = legal.heal.slice().sort((a, b) => s.units[a].hp - s.units[b].hp)[0];
    const weakest = (ts: number[]) => ts.slice().sort((a, b) => s.units[a].hp - s.units[b].hp || a - b)[0];
    if (hurt !== undefined && s.units[hurt].hp <= 8) { actHero(s, me, "heal", hurt, draw); played(tid, roomId, who, before, s); return; }
    if (!legal.attack.length && legal.moves.length) {
      const monsters = s.units.flatMap((x, i) => (x.side === "monster" && !x.down ? [i] : []));
      const near = (h: { q: number; r: number }) => Math.min(...monsters.map((m) => hexDistance(h, s.units[m])));
      const to = legal.moves.find((m) => m.targets.length) ?? legal.moves.slice().sort((a, b) => near(a) - near(b) || a.cost - b.cost)[0];
      if (near(to) < near(s.units[me]) || to.targets.length) moveHero(s, me, to);
    }
    const now = legalFor(s)!.attack;
    actHero(s, me, now.length ? "attack" : "wait", now.length ? weakest(now) : undefined, draw);
    played(tid, roomId, who, before, s);
  }

  const heroOfBody = (raw: unknown): HeroKind | undefined => {
    if (raw === undefined) return undefined;
    if (!isHeroKind(raw)) throw bad(400, A.heroWord);
    return raw;
  };
  const turnOf = (raw: unknown): number => {
    if (raw === undefined || raw === null) throw bad(400, PLAY_SENTENCES.expectTurnRequired);
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) throw bad(400, PLAY_SENTENCES.expectTurnWhole);
    return raw;
  };
  const playing = (t: MockTableState): MockArena => {
    if (!t.arena) throw bad(404, A.noArena);
    if (t.arena.state.status !== "playing") throw bad(409, A.over);
    return t.arena;
  };
  const refuse = (sentence: string | null) => { if (sentence) throw bad(STATUS[sentence] ?? 400, sentence); };

  const api: ArenaApi = {
    async takeSeat(tid, req: TakeSeatRequest) {
      await deps.wait(60);
      const { room, t } = find(tid);
      const name = typeof req.characterName === "string" ? req.characterName.trim() : "";
      if (!name || name.length > 40) throw bad(400, S.characterName);
      const hero = heroOfBody(req.hero);
      const me = deps.me();
      if (t.seats.some((x) => same(x.member, me))) throw bad(409, S.youreSeated);
      t.seats.push({ member: me, characterName: name, seatedAt: new Date().toISOString(), ...(hero ? { hero } : {}) });
      return changed(tid.toUpperCase(), room.id);
    },
    async updateMySeat(tid, req: RenameSeatRequest) {
      await deps.wait(60);
      const { room, t } = find(tid);
      const hero = heroOfBody(req.hero);
      const name = req.characterName === undefined && hero ? undefined : (typeof req.characterName === "string" ? req.characterName.trim() : "");
      if (name !== undefined && (!name || name.length > 40)) throw bad(400, S.characterName);
      const mine = t.seats.find((x) => same(x.member, deps.me()));
      if (!mine) throw bad(404, S.notSeated);
      if ((name === undefined || name === mine.characterName) && (hero === undefined || hero === mine.hero)) return deps.baseView(tid.toUpperCase());
      if (name !== undefined) mine.characterName = name;
      if (hero !== undefined) mine.hero = hero;
      return changed(tid.toUpperCase(), room.id);
    },
    async getArena(tid): Promise<ArenaRead> {
      await deps.wait(40);
      const { t } = find(tid);
      if (!t.arena) throw bad(404, A.noArena);
      const s = t.arena.state;
      const you = heroOf(s, deps.me());
      const legal = legalFor(s);
      return {
        arena: deps.baseView(tid.toUpperCase()).arena!, text: arenaText(s, t.turnNumber, you),
        ...(legal ? { legal } : {}), ...(you !== undefined ? { you } : {}), yourTurn: !!legal && legal.unit === you,
      };
    },
    async startArena(tid, req?: ArenaStartRequest) {
      await deps.wait(80);
      // 2026-12-17: kept as sent. The shared startArena takes no boss until the engine lane merges (boss-engine.ts); then
      // this passes `req.boss !== false` on, as the API does.
      lastStart = req ? JSON.parse(JSON.stringify(req)) as ArenaStartRequest : {};
      const { room, t } = find(tid);
      // 2026-12-05: the map, as the API reads it (left out, the Flooded Hall; anything that isn't a map, 400 mapWord).
      const raw: unknown = req?.map;
      let map: ArenaMapKey = DEFAULT_ARENA_MAP;
      if (raw !== undefined) {
        if (!isArenaMapKey(raw)) throw bad(400, A.mapWord);
        map = raw;
      }
      const me = deps.me();
      if (!t.seats.some((x) => same(x.member, me)) && room.role !== "owner" && room.role !== "mod") throw bad(403, A.startWho);
      if (t.arena?.state.status === "playing") throw bad(409, A.running);
      const heroes = t.seats.filter((x) => x.hero).slice(0, ARENA_LIMITS.heroesMax);
      // 2026-12-10: `npcs` as the API reads it (tabletop/arena.ts startArenaAt).
      const rawNpcs: unknown = req?.npcs;
      if (rawNpcs !== undefined && rawNpcs !== NPC_FILL && (!Array.isArray(rawNpcs) || rawNpcs.length > ARENA_LIMITS.heroesMax || !rawNpcs.every(isNpcPick))) throw bad(400, A.npcsWord);
      // 2026-12-17: `boss`, as the API reads it: left out, the map's boss comes when the last monster falls.
      const boss: unknown = req?.boss ?? true;
      if (typeof boss !== "boolean") throw bad(400, A.bossWord);
      if (!heroes.length) throw bad(409, A.noHeroes);
      if (Array.isArray(rawNpcs) && heroes.length + rawNpcs.length > ARENA_LIMITS.heroesMax) throw bad(409, A.partyFull);
      const seated = heroes.map((x) => ({ kind: x.hero!, member: { ...x.member } }));
      const npcs = rawNpcs === undefined ? npcsAgain(t.arena?.state.units, seated)
        : npcParty(seated.map((x) => x.kind), rawNpcs === NPC_FILL ? Array<NpcPick>(npcRoom(heroes.length)).fill("auto") : rawNpcs as NpcPick[], draw);
      const s = startArena([...heroes.map((x) => ({ kind: x.hero!, name: x.characterName, member: { ...x.member } })), ...npcHeroes(npcs)], draw, map, { boss, breather: boss });
      const key = tid.toUpperCase();
      stateOf(key).arena = { id: crypto.randomUUID(), state: s, startedBy: me, startedAt: new Date().toISOString() };
      const empty: ArenaState = { ...s, status: "playing", turns: 0, seq: 1 };
      return played(key, room.id, me, empty, s, 1);
    },
    async arenaMove(tid, req: ArenaMoveRequest) {
      await deps.wait(60);
      const { room, t } = find(tid);
      const expectTurn = turnOf(req.expectTurn);
      const to = req.to as { q?: unknown; r?: unknown } | undefined;
      if (!to || !Number.isInteger(to.q) || !Number.isInteger(to.r)) throw bad(400, A.hexShape);
      const a = playing(t);
      if (t.turnNumber !== expectTurn) throw bad(409, PLAY_SENTENCES.staleTurn);
      const s = cloneArena(a.state);
      const mine = heroOf(s, deps.me());
      if (mine === undefined) throw bad(403, A.noHero);
      if (currentUnit(s) !== mine) throw bad(403, A.notYourTurn);
      refuse(moveHero(s, mine, { q: to.q as number, r: to.r as number }, draw));
      return played(tid.toUpperCase(), room.id, deps.me(), a.state, s);
    },
    async arenaAct(tid, req: ArenaActRequest) {
      await deps.wait(80);
      const { room, t } = find(tid);
      const expectTurn = turnOf(req.expectTurn);
      if (!(ARENA_ACTIONS as readonly unknown[]).includes(req.action)) throw bad(400, A.actionWord);
      if (req.target !== undefined && (!Number.isInteger(req.target) || req.target < 0)) throw bad(400, A.targetWhole);
      const a = playing(t);
      if (t.turnNumber !== expectTurn) throw bad(409, PLAY_SENTENCES.staleTurn);
      const s = cloneArena(a.state);
      const now = currentUnit(s)!;
      const mine = heroOf(s, deps.me());
      let unit: number;
      if (mine !== undefined && mine === now) unit = mine;
      else if (isNpc(s.units[now])) throw bad(409, A.npcTurn); // 2026-12-10: nobody acts for an NPC
      else if ((room.role === "owner" || room.role === "mod") && s.units[now]?.side === "hero") {
        if (req.action !== "wait") throw bad(403, A.onlyWait);
        unit = now;
      } else if (mine === undefined) throw bad(403, A.noHero);
      else throw bad(403, A.notYourTurn);
      if (req.target !== undefined && req.target >= s.units.length) throw bad(400, req.action === "heal" ? A.healWho : A.notInReach);
      refuse(actHero(s, unit, req.action, req.target, draw));
      return played(tid.toUpperCase(), room.id, deps.me(), a.state, s);
    },
    async endArena(tid) {
      await deps.wait(60);
      const { room, t } = find(tid);
      const a = playing(t);
      const me = deps.me();
      if (!same(a.startedBy, me) && room.role !== "owner" && room.role !== "mod") throw bad(403, A.endWho);
      const s = cloneArena(a.state);
      endArena(s);
      return played(tid.toUpperCase(), room.id, me, a.state, s);
    },
  };

  /** The browser check's handle on the mock's dice (mock mode only). */
  const control = {
    queue: (...faces: number[]) => { queue.push(...faces); },
    rest: (face?: number) => { rest = face; },
    clear: () => { queue = []; rest = undefined; },
    /** 2026-12-17 (card #8): what the last START asked for (the BOSS switch's `boss`), for the browser check. */
    lastStart: () => lastStart,
  };
  return { api, decorate, control };
}

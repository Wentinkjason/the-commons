// What: the acceptance gate for the open room's catch-up: deterministic seeded random walks over the REAL LiveSocket,
// the REAL openRoomFeed and HomePage's REAL room-list subscription (live/room-list-live.ts), wired as HomePage +
// RoomView wire them (room-feed.model.ts), against an in-memory server with three rooms, page size 5 so holes are
// cheap to reach. Steps: socket drop, reconnect, half-open drop (close reported late), the hub handling the next op
// the client sent (unsubscribe at its turn, subscribe late with its ack) or all of them, a live event delivered or
// lost, someone else posting 1..12 messages (mostly in the room on screen, sometimes in another), editing, deleting
// or reacting, a join line, my REST post, my reaction, a request read by the server / answered / failed (GET
// /rooms/:id included: its answer mounts the room view), time passing, scrolling up, and room clicks: another room,
// back to the previous one, during an outage, while a subscribe's ack is still on the wire.
// After each walk: socket up, everything handled, answered and delivered, retries run, scroll to the top; then the
// open room's feed must equal the server's list (no message missing, none twice, in order) with current content, the
// room must be live, and no read marker may have passed a message the person couldn't scroll to (checked every time
// it moved). After every step, LiveSocket's contract is checked too: a room it calls live (isLiveFor) is held by the
// hub on the current socket.
// Why (review round 3, 2026-12-01): two rounds of hand-written scenarios each left new holes; this is the gate. Round 4
// (2026-12-02): the gate wired one permanent subscription and one room, so it could not see the stale-ack class the
// round-4 verifier found (a room click re-subscribes the list); three rooms, real clicks and a per-op hub fix that.
// How to tell it works: every configuration reports 0 broken of 6000 walks (console line "WALK [...]", split into the
// feed invariant and the live contract). With LiveSocket's per-room `pending` count removed (any `subscribed` ack
// trusted, the pre-round-4 rule) the same walks break: 10, 24 and 333 of 6000, of them 0, 0 and 4 on the feed
// invariant itself (docs/PHASE1-SPEC.md, round 4).
// Test crew run 2 (2026-12-02, R4): two more steps, I leave a room through the API and I join one again; settle()
// rejoins every room before the verdict. With LiveSocket ignoring the hub's {op:"unsubscribed", left} (the pre-R4
// client), these walks break (docs/PHASE1-SPEC.md, "Test crew, run 2: websocket side").
// Stale when: RoomView/HomePage wire the feed differently from room-feed.model.ts, or the step list stops covering
// something the client can do (add it here first).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeWs, ROOMS, Sim } from "./room-feed.model";

const WALKS = Number((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.WALKS ?? 6000);
const LIMIT = 5;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const flush = async () => { await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(0); };

export interface WalkConfig {
  name: string;
  /** The first room view mounts only after the socket dropped. */
  openWhileDown: boolean;
  /** Weight of each of the five room-click steps (the other steps' weights sum to about 100). */
  click: number;
  /** Chance that GET /rooms/:id answers at once after a click (the clicked room's view mounts in the same step). */
  mountNow: number;
  /** Weight of "others post", of "socket drops", and of the half-open steps (half-open, its close, a frame lost). */
  post: number;
  drop: number;
  halfOpen: number;
  /** Steps per walk: min + 0..span-1. */
  steps: [min: number, span: number];
  /**
   * After a click the person reads for 0..dwell steps: no other click then, except a quick second click (within 3
   * steps) while an ack is still on the wire.
   */
  dwell: number;
}

export const CONFIGS: WalkConfig[] = [
  { name: "room open before the first drop", openWhileDown: false, click: 2, mountNow: 0.3, post: 9, drop: 7, halfOpen: 3, steps: [10, 50], dwell: 0 },
  { name: "room opened while the socket is down", openWhileDown: true, click: 2, mountNow: 0.3, post: 9, drop: 7, halfOpen: 3, steps: [10, 50], dwell: 0 },
  // Room clicks dominate: fewer outages (a reconnect re-reads the open room and so hides a hole), more posts, longer
  // walks, and the person reads a while after a click.
  { name: "switching rooms", openWhileDown: false, click: 7, mountNow: 0.7, post: 18, drop: 2, halfOpen: 1, steps: [30, 120], dwell: 20 },
];

export async function walk(seed: number, cfg: WalkConfig): Promise<{ problems: string[]; contract?: string; trace: string[] }> {
  FakeWs.all = [];
  const r = rng(seed);
  const pick = (n: number) => Math.floor(r() * n);
  const sim = new Sim(LIMIT);
  const t = sim.trace;
  for (const room of ROOMS) {
    const hist = pick(4) === 0 ? 0 : pick(4 * LIMIT);
    sim.others(hist, room);
    t.push(`history ${room}: ${hist}`);
  }
  sim.start(); // the app is up: socket open, the hub has acknowledged the room list's subscription
  if (cfg.openWhileDown) { sim.drop(); t.push("socket drops before the room opens"); }
  sim.openRoom();
  t.push(`${sim.viewRoom} opens, socket ${sim.live.isLiveFor(sim.viewRoom!) ? "live" : "not live"}`);
  let previous: string | undefined;
  let calm = 0;
  let sinceClick = 99;

  const here = () => sim.viewRoom ?? sim.activeId;
  const outage = () => !sim.socketOpen || sim.silent;
  const click = (room: string, why: string) => {
    const from = sim.activeId;
    if (!sim.click(room)) return;
    previous = from;
    calm = pick(cfg.dwell + 1);
    sinceClick = 0;
    t.push(`click ${room}${why} (view ${from} unmounts; ${sim.opsWaiting.length} ops waiting at the hub)`);
    if (r() < cfg.mountNow) mount();
  };
  /** GET /rooms/:id for the selected room answers: its view mounts. */
  const mount = () => {
    const req = [...sim.pending].reverse().find((p) => p.kind === "room" && p.run() === sim.activeId);
    if (!req || sim.viewRoom) return;
    sim.answer(req);
    t.push(`${sim.activeId}'s view mounts (${sim.live.isLiveFor(sim.activeId) ? "live" : "not live"})`);
  };
  const other = () => { const rest = ROOMS.filter((x) => x !== sim.activeId); return rest[pick(rest.length)]; };

  const steps: [number, () => Promise<void> | void][] = [
    [cfg.post, () => {
      const n = pick(3) === 0 ? 1 + pick(12) : 1 + pick(2);
      const room = pick(10) < 7 ? here() : ROOMS[pick(ROOMS.length)];
      sim.others(n, room);
      t.push(`others post ${n} in ${room}`);
    }],
    [5, () => { if (sim.roomOpen) { sim.iPost(); t.push(`I post over REST in ${sim.viewRoom}`); } }],
    [cfg.drop, () => { if (sim.socketOpen && !sim.silent) { sim.drop(); t.push("socket drops"); } }],
    [cfg.halfOpen, () => { if (sim.socketOpen && !sim.silent) { sim.goSilent(); t.push("socket goes half-open (no close yet)"); } }],
    [cfg.halfOpen, () => { if (sim.silent) { sim.drop(); t.push("half-open socket: close reported"); } }],
    [9, async () => { if (!sim.socketOpen) { await sim.reconnect(); t.push("socket reconnects"); } }],
    [6, () => {
      const op = sim.opsWaiting[0];
      if (!op) return;
      if (pick(4) === 0) { sim.processOps(); t.push("hub handles every op waiting"); }
      else { sim.processOne(); t.push(`hub handles ${op.op} [${op.roomIds?.join(",")}]`); }
    }],
    [10, () => { if (sim.framesWaiting) { sim.deliver(); t.push("a frame is delivered"); } }],
    [cfg.halfOpen - 1 || 1, () => { if (sim.framesWaiting) { sim.goSilent(); t.push("a frame is lost (socket half-open)"); } }],
    [4, () => {
      const ms = sim.msgsIn(here());
      const m = ms[ms.length - 1 - pick(Math.min(ms.length, 3 * LIMIT))];
      if (m) { sim.edit(m.id); t.push(`someone edits ${m.id}`); }
    }],
    [2, () => {
      const ms = sim.msgsIn(here());
      const m = ms[ms.length - 1 - pick(Math.min(ms.length, 3 * LIMIT))];
      if (m) { sim.remove(m.id); t.push(`someone deletes ${m.id}`); }
    }],
    [4, () => {
      const ms = sim.msgsIn(here());
      const m = ms[ms.length - 1 - pick(Math.min(ms.length, 3 * LIMIT))];
      if (m && !m.deleted) { const on = pick(3) > 0; sim.react(m.id, ["👍", "🎉"][pick(2)], "u-other", on); t.push(`someone ${on ? "reacts to" : "unreacts"} ${m.id}`); }
    }],
    [2, () => { sim.iReact(pick); t.push("I toggle a reaction"); }],
    [1, () => { sim.memberJoined(here()); t.push("someone joins (join line)"); }],
    // Test crew run 2, R4: I leave a room through the API (mostly the one on screen) and later join it again.
    [1, () => {
      const room = pick(10) < 7 ? here() : ROOMS[pick(ROOMS.length)];
      if (sim.member.has(room)) { sim.iLeave(room); t.push(`I leave ${room} through the API`); }
    }],
    [2, () => {
      const out = ROOMS.filter((x) => !sim.member.has(x));
      if (out.length) { const room = out[pick(out.length)]; sim.iRejoin(room); t.push(`I join ${room} again`); }
    }],
    [5, () => {
      const open = sim.pending.filter((p) => !p.result);
      if (open.length) { const p = open[pick(open.length)]; sim.read(p); t.push(`server reads a ${p.kind} request`); }
    }],
    [10, () => {
      if (!sim.pending.length) return;
      const p = sim.pending[pick(sim.pending.length)];
      sim.answer(p);
      t.push(`${p.kind} request answered${p.kind === "room" && sim.viewRoom ? ` (view ${sim.viewRoom}, ${sim.live.isLiveFor(sim.viewRoom) ? "live" : "not live"})` : ""}`);
    }],
    [4, () => { if (sim.pending.length) { const p = sim.pending[pick(sim.pending.length)]; sim.fail(p); t.push(`${p.kind} request fails`); } }],
    [cfg.click, () => {
      // Requests of views unmounted since pile up in `pending`; this one answers a request of the room on screen.
      const mine = sim.onScreen;
      if (!mine.length) return;
      const p = mine[pick(mine.length)];
      if (pick(3) === 0) { sim.read(p); t.push(`server reads ${sim.viewRoom}'s ${p.kind} request`); }
      else { sim.answer(p); t.push(`${sim.viewRoom}'s ${p.kind} request answered`); }
    }],
    [3, async () => {
      const ms = [1000, 2000, 4000, 8000, 30_000][pick(5)];
      await vi.advanceTimersByTimeAsync(ms);
      t.push(`${ms} ms pass`);
    }],
    [4, () => { if (sim.view.hasMore && !sim.view.loadingOlder) { sim.scrollUp(); t.push("scroll up"); } }],
    [cfg.click, mount],
    [cfg.click, () => { if (!calm) click(other(), ""); }],
    [cfg.click, () => { if (!calm && previous && previous !== sim.activeId) click(previous, " (back)"); }],
    [cfg.click, () => { if (!calm && outage()) click(other(), " during an outage"); }],
    [cfg.click, () => { if ((!calm || sinceClick < 3) && sim.ackOnTheWire) click(previous && previous !== sim.activeId ? previous : other(), " while an ack is on the wire"); }],
  ];
  const total = steps.reduce((s, [w]) => s + w, 0);

  // LiveSocket's contract, checked after every step: a room it calls live is held by the hub on the current socket
  // (Sim.liveLie). The feed's own invariant only breaks when a message is posted inside such a window and the person
  // stays in the room; this sees the class itself.
  let contract: string | undefined;
  const n = cfg.steps[0] + pick(cfg.steps[1]);
  for (let s = 0; s < n; s++) {
    let k = r() * total;
    for (const [w, f] of steps) {
      if (k < w) { await f(); break; }
      k -= w;
    }
    await flush();
    if (calm) calm--;
    sinceClick++;
    const lie = sim.liveLie();
    if (lie && !contract) {
      contract = `isLiveFor(${lie}) is true but the hub doesn't hold ${lie} on the socket (step ${s + 1})`;
      t.push(`!! ${contract}`);
    }
  }
  await sim.settle(flush);
  t.push(`settled in ${sim.viewRoom}: shown ${sim.shownIds().length}, server ${sim.serverIds().length}`);
  return { problems: sim.check(), contract, trace: t };
}

beforeEach(() => {
  FakeWs.all = [];
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeWs);
  vi.stubGlobal("location", { protocol: "http:", host: "example.test" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("open room random walk (page size 5, three rooms)", () => {
  for (const cfg of CONFIGS) {
    it(`${cfg.name}: ${WALKS} walks, 0 broken`, async () => {
      let broken = 0;
      let feedBroken = 0;
      let contractBroken = 0;
      let shortest: { seed: number; problems: string[]; trace: string[] } | undefined;
      for (let seed = 1; seed <= WALKS; seed++) {
        const out = await walk(seed, cfg);
        const problems = [...out.problems, ...(out.contract ? [out.contract] : [])];
        if (out.problems.length) feedBroken++;
        if (out.contract) contractBroken++;
        if (problems.length) {
          broken++;
          if (!shortest || out.trace.length < shortest.trace.length) shortest = { seed, problems, trace: out.trace };
        }
      }
      console.log(`WALK [${cfg.name}]: ${broken} of ${WALKS} broken (seeds 1..${WALKS}; feed invariant ${feedBroken}, ` +
        `live contract ${contractBroken})` +
        (shortest ? `\n  shortest, seed ${shortest.seed}:\n    ${shortest.trace.join("\n    ")}\n  => ${shortest.problems.slice(0, 4).join("\n  => ")}` : ""));
      expect(broken).toBe(0);
    }, 600_000);
  }
});

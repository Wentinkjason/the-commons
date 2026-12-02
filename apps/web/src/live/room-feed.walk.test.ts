// What: the acceptance gate for the open room's catch-up: deterministic seeded random walks over the REAL LiveSocket
// and the REAL openRoomFeed (wired as HomePage + RoomView wire them, room-feed.model.ts) against an in-memory server,
// page size 5 so holes are cheap to reach. Steps: socket drop, reconnect, half-open drop (close reported late), the
// hub processing a subscribe, a live event delivered or lost, someone else posting 1..12 messages, editing, deleting
// or reacting, a join line, my REST post, my reaction, a request read by the server / answered / failed, time
// passing, opening the room (also while the socket is down), switching rooms and coming back, scrolling up.
// After each walk: socket up, everything answered, retries run, scroll to the top; then the feed must equal the
// server's list (no message missing, none twice, in order) with current content, and no read marker may have passed
// a message the person couldn't scroll to (checked every time it moved).
// Why (review round 3, 2026-12-01): two rounds of hand-written scenarios each left new holes; this is the gate.
// How to tell it works: both configurations report 0 broken of 6000 walks (console line "WALK [...]"). Run against the
// pre-round-3 code (e473eae) the same walks broke in the hundreds (see docs/PHASE1-SPEC.md "Review repairs").
// Stale when: RoomView/HomePage wire the feed differently from room-feed.model.ts, or the step list stops covering
// something the client can do (add it here first).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeWs, ROOM, Sim } from "./room-feed.model";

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

export async function walk(seed: number, openWhileDown: boolean): Promise<{ problems: string[]; trace: string[] }> {
  FakeWs.all = [];
  const r = rng(seed);
  const pick = (n: number) => Math.floor(r() * n);
  const sim = new Sim(LIMIT);
  const t = sim.trace;
  const hist = pick(4) === 0 ? 0 : pick(4 * LIMIT);
  sim.others(hist);
  t.push(`history ${hist}`);
  sim.start(); // the app is up: socket open, the hub has acknowledged the room list's subscription
  if (openWhileDown) { sim.drop(); t.push("socket drops before the room opens"); }
  sim.openRoom();
  t.push(openWhileDown ? "room opens while the socket is down" : "room opens, socket live");

  const steps = 10 + pick(50);
  for (let s = 0; s < steps; s++) {
    const k = pick(100);
    const anyMsg = () => sim.msgs[sim.msgs.length - 1 - pick(Math.min(sim.msgs.length, 3 * LIMIT))];
    if (k < 9) {
      const n = pick(3) === 0 ? 1 + pick(12) : 1 + pick(2);
      sim.others(n);
      t.push(`others post ${n}`);
    } else if (k < 14) {
      if (sim.roomOpen) { sim.iPost(); t.push("I post over REST"); }
    } else if (k < 21) {
      if (sim.socketOpen && !sim.silent) { sim.drop(); t.push("socket drops"); }
    } else if (k < 24) {
      if (sim.socketOpen && !sim.silent) { sim.goSilent(); t.push("socket goes half-open (no close yet)"); }
    } else if (k < 27) {
      if (sim.silent) { sim.drop(); t.push("half-open socket: close reported"); }
    } else if (k < 36) {
      if (!sim.socketOpen) { await sim.reconnect(); t.push("socket reconnects"); }
    } else if (k < 42) {
      if (sim.ws?.ops.length) { sim.processOps(); t.push("hub processes subscribe"); }
    } else if (k < 52) {
      if (sim.framesWaiting) { sim.deliver(); t.push("a frame is delivered"); }
    } else if (k < 54) {
      if (sim.framesWaiting) { sim.goSilent(); t.push("a frame is lost (socket half-open)"); }
    } else if (k < 58) {
      const m = anyMsg();
      if (m) { sim.edit(m.id); t.push(`someone edits ${m.id}`); }
    } else if (k < 60) {
      const m = anyMsg();
      if (m) { sim.remove(m.id); t.push(`someone deletes ${m.id}`); }
    } else if (k < 64) {
      const m = anyMsg();
      if (m && !m.deleted) { const on = pick(3) > 0; sim.react(m.id, ["👍", "🎉"][pick(2)], "u-other", on); t.push(`someone ${on ? "reacts to" : "unreacts"} ${m.id}`); }
    } else if (k < 66) {
      sim.iReact(pick);
      t.push("I toggle a reaction");
    } else if (k < 67) {
      sim.memberJoined();
      t.push("someone joins (join line)");
    } else if (k < 72) {
      const open = sim.pending.filter((p) => !p.result);
      if (open.length) { const p = open[pick(open.length)]; sim.read(p); t.push(`server reads a ${p.kind} request`); }
    } else if (k < 82) {
      if (sim.pending.length) { const p = sim.pending[pick(sim.pending.length)]; sim.answer(p); t.push(`${p.kind} request answered`); }
    } else if (k < 86) {
      if (sim.pending.length) { const p = sim.pending[pick(sim.pending.length)]; sim.fail(p); t.push(`${p.kind} request fails`); }
    } else if (k < 89) {
      const ms = [1000, 2000, 4000, 8000, 30_000][pick(5)];
      await vi.advanceTimersByTimeAsync(ms);
      t.push(`${ms} ms pass`);
    } else if (k < 93) {
      if (sim.view.hasMore && !sim.view.loadingOlder) { sim.scrollUp(); t.push("scroll up"); }
    } else if (k < 95) {
      if (sim.roomOpen) { sim.leaveRoom(); t.push("switch to another room"); }
    } else if (k < 98) {
      if (!sim.roomOpen) { sim.openRoom(); t.push(`come back to the room (socket ${sim.live.isLiveFor(ROOM) ? "live" : "not live"})`); }
    }
    await flush();
  }
  await sim.settle(flush);
  t.push(`settled: shown ${sim.shownIds().length}, server ${sim.msgs.length}`);
  return { problems: sim.check(), trace: t };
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

describe("open room random walk (page size 5)", () => {
  for (const [name, openWhileDown] of [["room open before the first drop", false], ["room opened while the socket is down", true]] as const) {
    it(`${name}: ${WALKS} walks, 0 broken`, async () => {
      let broken = 0;
      let shortest: { seed: number; problems: string[]; trace: string[] } | undefined;
      for (let seed = 1; seed <= WALKS; seed++) {
        const out = await walk(seed, openWhileDown);
        if (out.problems.length) {
          broken++;
          if (!shortest || out.trace.length < shortest.trace.length) shortest = { seed, ...out };
        }
      }
      console.log(`WALK [${name}]: ${broken} of ${WALKS} broken (seeds 1..${WALKS})` +
        (shortest ? `\n  shortest, seed ${shortest.seed}:\n    ${shortest.trace.join("\n    ")}\n  => ${shortest.problems.slice(0, 4).join("\n  => ")}` : ""));
      expect(broken).toBe(0);
    }, 600_000);
  }
});

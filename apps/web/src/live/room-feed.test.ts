// What: the open room's feed (live/room-feed.ts) under the exact inputs the round-2 verifiers used to break it, each
// as a scripted run through the in-memory server model (room-feed.model.ts: REAL LiveSocket, REAL openRoomFeed, wired
// like HomePage + RoomView), plus the plain behaviours that must survive (first page, live arrivals, my post, edits,
// reactions, retry and stop).
// Why (review round 3, 2026-12-01): every one of these left a silent hole or a read marker past unseen messages on
// e473eae; the random walk (room-feed.walk.test.ts) is the broad gate, these name the known cases. Round 4
// (2026-12-02): the verifier's two room-click inputs (A: no outage, B: after a reconnect) failed with LiveSocket's
// per-room `pending` count removed ("read marker m0062 in r1 passed 1 unseen (first m0061)"). Since outside review M27
// (2026-12-04) a click re-subscribes nothing, so the same inputs now check that (A', B'); see the note above them.
// How to tell it works: `npm test -w apps/web` passes. Each test ends with settle() + check(): socket up, every
// request answered, scrolled to the top, feed == server list, and no read marker ever passed an unseen message.
// Stale when: the model or RoomView's wiring changes (see room-feed.model.ts), or the verifiers' inputs are retired.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeWs, ROOM, Sim } from "./room-feed.model";

const flush = async () => { for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(0); };

/** A running app with `history` messages in the room, socket live, page size `limit`. */
function app(limit: number, history: number): Sim {
  const sim = new Sim(limit);
  sim.others(history);
  sim.start();
  return sim;
}
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `m${String(from + i).padStart(4, "0")}`);
async function answer(sim: Sim, kind: "list" | "older" | "post" | "react", which: "oldest" | "newest" = "oldest") {
  const ps = sim.waiting(kind);
  const p = which === "oldest" ? ps[0] : ps[ps.length - 1];
  expect(p, `a pending ${kind} request`).toBeDefined();
  sim.answer(p);
  await flush();
}
async function done(sim: Sim) {
  await sim.settle(flush);
  expect(sim.check()).toEqual([]);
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

describe("open room: plain behaviour", () => {
  it("first page, then live arrivals and my own post, read marker on the newest", async () => {
    const sim = app(50, 3);
    sim.openRoom();
    expect(sim.view.loading).toBe(true);
    await answer(sim, "list");
    expect(sim.shownIds()).toEqual(range(1, 3));
    expect(sim.view.hasMore).toBe(false);
    expect(sim.reads.at(-1)).toBe("m0003");
    sim.others(2);
    sim.deliverAll();
    await flush();
    expect(sim.shownIds()).toEqual(range(1, 5));
    expect(sim.reads.at(-1)).toBe("m0005");
    sim.iPost();
    await answer(sim, "post");
    expect(sim.shownIds()).toEqual(range(1, 6));
    sim.deliverAll(); // its echo: no duplicate
    await flush();
    expect(sim.shownIds()).toEqual(range(1, 6));
    await done(sim);
  });

  it("edits, deletes and reactions arrive live; a page read before them never rolls them back", async () => {
    const sim = app(50, 3);
    sim.openRoom();
    await answer(sim, "list");
    sim.drop();
    await sim.up(); // the catch-up is in flight...
    sim.read(sim.waiting("list")[0]); // ...and read by the server now
    sim.edit("m0001");
    sim.remove("m0002");
    sim.react("m0003", "👍", "u-other", true);
    sim.deliverAll();
    await flush();
    await answer(sim, "list"); // the older read lands last
    const [m1, m2, m3] = sim.view.messages;
    expect(m1.body).toBe("o*");
    expect(m2).toMatchObject({ deleted: true, body: "" });
    expect(m3.reactions).toEqual([{ emoji: "👍", count: 1, mine: false }]);
    await done(sim);
  });

  it("an event about a message a page is still bringing in is replayed on it", async () => {
    const sim = app(3, 6);
    sim.openRoom();
    await answer(sim, "list"); // m4..m6
    sim.scrollUp();
    await flush();
    sim.read(sim.waiting("older")[0]); // m1..m3 read now
    sim.edit("m0002"); // the event arrives before the page
    sim.deliverAll();
    await flush();
    await answer(sim, "older");
    expect(sim.view.messages.find((m) => m.id === "m0002")?.body).toBe("o*");
    await done(sim);
  });

  it("my reaction's answer is only as fresh as the moment I asked: a catch-up asked for later wins", async () => {
    const sim = app(50, 3);
    sim.openRoom();
    await answer(sim, "list");
    sim.iReact(() => 0); // 👍 on m1
    await flush();
    sim.read(sim.waiting("react")[0]); // committed; its echo is on the wire...
    sim.drop(); // ...and lost
    sim.react("m0001", "🎉", "u-other", true); // missed
    await sim.up(); // catch-up asked for now
    sim.read(sim.waiting("list")[0]);
    await answer(sim, "react"); // my answer lands first (👍 only)
    await answer(sim, "list"); // the newer page (👍 and 🎉)
    expect(sim.view.messages[0].reactions).toEqual([{ emoji: "👍", count: 1, mine: true }, { emoji: "🎉", count: 1, mine: false }]);
    await done(sim);
  });

  it("a response that lands after the room was left is ignored", async () => {
    const sim = app(50, 3);
    sim.openRoom();
    const first = sim.waiting("list")[0];
    sim.click("r2"); // switch to another room
    sim.answer(first);
    await flush();
    expect(sim.view.messages).toEqual([]);
    sim.click(ROOM); // and back
    sim.openRoom();
    await done(sim);
  });
});

describe("open room: the round-2 verifiers' breaking inputs", () => {
  for (const restPost of [false, true]) {
    it(`room opened during an outage, two reconnects${restPost ? " (my REST post before the reconnect)" : ""}`, async () => {
      const sim = app(50, 120);
      sim.drop();
      sim.openRoom();
      await answer(sim, "list"); // 71..120
      expect(sim.shownIds()).toEqual(range(71, 120));
      sim.others(60); // 121..180, missed
      if (restPost) { sim.iPost(); await answer(sim, "post"); } // 181 = mine, appended
      await sim.up(); // catch-up in flight
      sim.others(2); // live
      sim.deliverAll();
      await flush();
      sim.drop(); // before the catch-up answers
      await sim.up();
      await answer(sim, "list", "newest"); // the newest page answers
      // No silent hole: either joined through an anchored message or restarted with "scroll up for older".
      expect(sim.problems).toEqual([]);
      const shown = sim.shownIds();
      expect(shown[0] === "m0071" ? shown : sim.view.hasMore).toBeTruthy();
      expect(shown).not.toContain("m0120"); // more than a page missed: the feed restarted
      expect(sim.view.hasMore).toBe(true);
      await done(sim);
    });
  }

  it("room open all along, three drops (first catch-up answers while the socket is down)", async () => {
    const sim = app(50, 120);
    sim.openRoom();
    await answer(sim, "list"); // 71..120
    sim.drop();
    await sim.up(); // catch-up 1 in flight
    sim.drop();
    await answer(sim, "list"); // catch-up 1 answers while down
    sim.others(60);
    await sim.up(); // catch-up 2 in flight
    sim.others(2);
    sim.deliverAll();
    await flush();
    sim.drop();
    await sim.up();
    await answer(sim, "list", "newest");
    expect(sim.problems).toEqual([]);
    expect(sim.view.hasMore).toBe(true);
    await done(sim);
  });

  it("three outages with my REST post: a page that reaches only my post restarts the feed", async () => {
    const sim = app(50, 2); // o1, o2
    sim.openRoom();
    await answer(sim, "list");
    sim.drop();
    await sim.up(); // fetch 1 (slow)
    sim.drop();
    await answer(sim, "list"); // fetch 1 answers [o1, o2]
    sim.others(55); // missed
    sim.iPost();
    await answer(sim, "post"); // mine, appended over REST
    await sim.up(); // fetch 2, never answered
    sim.drop();
    await sim.up(); // fetch 3
    await answer(sim, "list", "newest"); // [.., mine], hasMore
    expect(sim.shownIds()).not.toContain("m0001");
    expect(sim.view.hasMore).toBe(true);
    expect(sim.problems).toEqual([]);
    await done(sim);
  });

  it("room opened while down, the catch-up fails 4 times: it keeps retrying, x1 is filled", async () => {
    const sim = app(3, 2); // m1, m2
    sim.drop();
    sim.openRoom();
    await answer(sim, "list"); // [m1, m2]
    sim.others(1); // x1 = m3, missed
    await sim.up();
    for (let i = 0; i < 4; i++) {
      sim.fail(sim.waiting("list")[0]);
      await flush();
      await vi.advanceTimersByTimeAsync(30_000);
    }
    sim.others(2); // y1, y2 live
    sim.deliverAll();
    await flush();
    expect(sim.reads).not.toContain("m0005"); // not read while x1 is still missing
    sim.drop();
    await sim.up();
    sim.others(1); // z1
    sim.deliverAll();
    await answer(sim, "list", "newest");
    await done(sim);
  });

  it("no needless restart: a catch-up page that overlaps the first page keeps the loaded history", async () => {
    const sim = app(3, 4); // m1..m4 (m0..m3 in the verifier's names)
    sim.drop();
    sim.openRoom();
    await answer(sim, "list"); // [m2, m3, m4], hasMore
    sim.scrollUp();
    await flush();
    await answer(sim, "older"); // [m1], no more
    expect(sim.view.hasMore).toBe(false);
    sim.others(1); // m5
    await sim.up();
    await answer(sim, "list"); // [m3, m4, m5]
    expect(sim.shownIds()).toEqual(range(1, 5));
    expect(sim.view.hasMore).toBe(false);
    await done(sim);
  });

  for (const how of ["live", "rest"] as const) {
    it(`first page read late: a ${how === "live" ? "live arrival" : "REST post"} older than it is not glued on (mergeFirstPage hole)`, async () => {
      const sim = app(50, 10);
      sim.openRoom(); // first page in flight
      if (how === "live") { sim.others(1); sim.deliverAll(); await flush(); }
      sim.drop();
      if (how === "rest") { sim.iPost(); await answer(sim, "post"); }
      sim.others(60);
      await answer(sim, "list"); // read only now: the newest 50, hasMore
      expect(sim.shownIds()).toEqual(range(22, 71));
      expect(sim.view.hasMore).toBe(true);
      expect(sim.problems).toEqual([]);
      await done(sim);
    });
  }

  for (const history of [200, 60]) {
    it(`loadOlder racing a restart drops the older page (${history} history)`, async () => {
      const sim = app(50, history);
      sim.openRoom();
      await answer(sim, "list");
      sim.drop();
      sim.others(60);
      await sim.up(); // catch-up in flight
      sim.scrollUp(); // loadOlder(before the oldest shown) in flight
      await flush();
      await answer(sim, "list"); // the catch-up restarts the feed first
      const restarted = sim.shownIds();
      expect(restarted[0]).toBe(range(history + 11, history + 11)[0]);
      await answer(sim, "older"); // the older page lands after
      expect(sim.shownIds()).toEqual(restarted);
      expect(sim.view.hasMore).toBe(true); // never "the beginning" over a hole
      await done(sim);
    });
  }

  it("catch-up retries used up while the socket stays up: it keeps asking, the live message isn't read early", async () => {
    const sim = app(50, 5);
    sim.openRoom();
    await answer(sim, "list");
    sim.drop();
    sim.others(10);
    await sim.up();
    for (let i = 0; i < 4; i++) {
      sim.fail(sim.waiting("list")[0]);
      await flush();
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(sim.waiting("list")).toHaveLength(1); // a fifth try, and more after it
    sim.others(1);
    sim.deliverAll();
    await flush();
    expect(sim.reads).not.toContain("m0016");
    await answer(sim, "list");
    expect(sim.shownIds()).toEqual(range(1, 16));
    expect(sim.reads.at(-1)).toBe("m0016");
    await done(sim);
  });

  it("half-open socket: my REST post during it doesn't hide the messages it never delivered", async () => {
    const sim = app(50, 5);
    sim.openRoom();
    await answer(sim, "list");
    sim.goSilent(); // the connection dies, no close event yet
    sim.others(60);
    sim.iPost();
    await answer(sim, "post");
    sim.drop(); // the close fires
    await sim.up();
    await answer(sim, "list");
    expect(sim.shownIds()).not.toContain("m0005");
    expect(sim.view.hasMore).toBe(true);
    expect(sim.problems).toEqual([]);
    await done(sim);
  });
});

// Outside review 2026-12-02, M27 (2026-12-04): a room click no longer re-subscribes the list (its key is the list's
// rooms, live/room-list-live.ts), so the frames these two inputs were written against (each click's unsubscribe and
// re-subscribe of the whole list) don't happen any more. The same inputs are kept, with what must hold now: no click
// sends an unsubscribe, the room the list holds stays live across clicks, and nothing is skipped or read unseen. The
// pre-M27 scripts (the exact frames of the race they pinned) are in this file as of commit fc0b237; the `pending` count
// they tested still guards the re-subscribe a join, a leave or a new DM makes (room-feed.walk.test.ts drives those).
describe("open room: the round-4 verifier's room-click inputs, after M27 (a click re-subscribes nothing)", () => {
  // r1 = ra, r2 = rb, r3 = rc in the verifier's names; page size 50, r1 holds m0001..m0060 so m0061 is the next post.
  it("(A') no outage: in ra click rc, rc's view mounts, click ra again: no unsubscribe, ra live at once, nothing skipped", async () => {
    const sim = app(50, 60);
    sim.openRoom();
    await answer(sim, "list");
    sim.processOps(); // ra's view's own subscribes, handled and acknowledged: ra open and live
    sim.deliverAll();
    sim.click("r3"); // r1's view unmounts; the list's subscription stays
    sim.openRoom(); // rc's view mounts: its feed and typing subscribe [r3]
    await flush();
    sim.click(ROOM); // rc's view unmounts; the list's subscription stays
    expect(sim.opsWaiting.map((o) => o.op)).not.toContain("unsubscribe");
    sim.processOps();
    sim.deliverAll();
    sim.openRoom(); // ra's view mounts
    const liveAtMount = sim.live.isLiveFor(ROOM); // r1 was never unsubscribed: live throughout
    await answer(sim, "list", "newest"); // its first page: m0001..m0060 (rc's own is still pending, ignored)
    sim.others(1, ROOM); // m0061
    sim.processOps();
    sim.others(1, ROOM); // m0062
    sim.deliverAll();
    await flush();
    expect(sim.problems).toEqual([]);
    expect(liveAtMount).toBe(true);
    await done(sim);
    expect(sim.shownIds()).toEqual(range(1, 62));
  });

  it("(B') rc open, the socket drops and reconnects, click ra before the reconnect's ack: no unsubscribe, nothing skipped", async () => {
    const sim = app(50, 60);
    sim.openRoom();
    await answer(sim, "list");
    sim.click("r3");
    sim.openRoom(); // rc open...
    await answer(sim, "list", "newest");
    sim.processOps(); // ...and live
    sim.deliverAll();
    await flush();
    expect(sim.live.isLiveFor("r3")).toBe(true);
    sim.drop();
    await sim.reconnect(); // onopen sends subscribe [r1, r2, r3]; its ack is not back yet
    expect(sim.opsWaiting).toEqual([{ op: "subscribe", roomIds: ["r1", "r2", "r3"] }]);
    sim.click(ROOM); // rc's view unmounts; no unsubscribe, no re-subscribe of the list
    expect(sim.opsWaiting).toEqual([{ op: "subscribe", roomIds: ["r1", "r2", "r3"] }]);
    sim.openRoom(); // ra's view mounts
    const liveAtMount = sim.live.isLiveFor(ROOM); // false: the reconnect's subscribe is still unanswered
    await answer(sim, "list", "newest"); // its first page: m0001..m0060
    sim.others(1, ROOM); // m0061, before the hub has subscribed anything on the new socket: never sent
    sim.processOps(); // the hub answers every subscribe
    sim.others(1, ROOM); // m0062: live
    sim.deliverAll();
    await flush();
    expect(sim.problems).toEqual([]); // the catch-up after the ack brings m0061 in; no read marker passes it unseen
    expect(liveAtMount).toBe(false);
    await done(sim);
    expect(sim.shownIds()).toEqual(range(1, 62));
  });
});

describe("LiveSocket wiring used by the feed", () => {
  it("the room is live only after the hub acknowledges its subscription on this socket", async () => {
    const sim = new Sim(50);
    sim.ws!.open();
    sim.conn = { ws: sim.ws!, rooms: new Set(), queue: [], silent: false };
    expect(sim.live.isLiveFor(ROOM)).toBe(false); // open, but not acknowledged yet
    sim.processOps();
    expect(sim.live.isLiveFor(ROOM)).toBe(false); // the ack is still on the wire
    sim.deliverAll();
    expect(sim.live.isLiveFor(ROOM)).toBe(true);
    sim.drop();
    expect(sim.live.isLiveFor(ROOM)).toBe(false);
  });
});

// Test crew run 2, R4 (2026-12-02): leaving the open room through the API and rejoining marked an unseen message read.
// Cause: the hub drops a room from my socket when I leave it, but LiveSocket kept calling the room live (no ack ever
// said otherwise), so the feed stayed CLEAN across the gap and anchored the first live message after the rejoin to the
// messages before the leave. Fixed in LiveSocket with the hub's {op:"unsubscribed", left} / {op:"subscribed", auto}:
// the room stops being live at the leave (a drop for the feed) and its return runs the catch-up.
describe("open room: leave through the API and rejoin (run 2, R4)", () => {
  it("a message posted while I was out is fetched, never jumped over by the read marker", async () => {
    const sim = app(50, 3);
    sim.openRoom();
    await answer(sim, "list");
    sim.processOps();
    sim.deliverAll();
    await flush();
    expect(sim.live.isLiveFor(ROOM)).toBe(true);
    expect(sim.reads.at(-1)).toBe("m0003");

    sim.iLeave(); // another tab, or a script with my cookie
    sim.deliverAll(); // member.left, then the hub's unsubscribed {left}
    await flush();
    expect(sim.live.isLiveFor(ROOM)).toBe(false);
    sim.others(1); // m0004: I'm not in the room, so it never reaches my socket
    sim.iRejoin(); // an invite accepted again
    sim.deliverAll(); // subscribed {auto}, member.joined
    await flush();
    expect(sim.live.isLiveFor(ROOM)).toBe(true);
    sim.others(1); // m0005 arrives live, before the catch-up answers
    sim.deliverAll();
    await flush();
    expect(sim.reads).not.toContain("m0005"); // not before m0004 is in the feed
    await answer(sim, "list", "newest"); // the catch-up the rejoin started
    expect(sim.shownIds()).toEqual(range(1, 5));
    expect(sim.reads.at(-1)).toBe("m0005");
    await done(sim);
  });

  it("left while the socket was down: the reconnect's subscribe is refused; the rejoin makes the room live again", async () => {
    const sim = app(50, 2);
    sim.openRoom();
    await answer(sim, "list");
    sim.processOps();
    sim.deliverAll();
    await flush();
    sim.drop();
    sim.iLeave();
    sim.others(1); // m0003 while I'm out and offline
    await sim.up(); // subscribe refused: not a member
    await flush();
    expect(sim.live.isLiveFor(ROOM)).toBe(false);
    sim.iRejoin();
    sim.deliverAll();
    await flush();
    expect(sim.live.isLiveFor(ROOM)).toBe(true);
    sim.others(1); // m0004
    sim.deliverAll();
    await flush();
    expect(sim.reads).not.toContain("m0004");
    await done(sim);
  });
});

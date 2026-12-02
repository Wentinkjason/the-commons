// What: WHO'S ONLINE's sync (home/online-sync.ts) on a fake api: a reconnect reads GET /presence again and its answer
// replaces a list gone stale while the socket was down; an event that lands while a read is in flight survives the
// answer (computed before it); an event before the first answer is kept; an answer older than one already shown is
// dropped; asks in a burst read once; stopping ends reads and emits.
// Why: reviewers (2026-12-02) found the list wrong after any socket drop until the person left home and came back, and
// an event racing a read lost or overwritten.
// How to tell it works: `npm test -w apps/web`; drop the onReconnect line in OnlineFollower.start and the first test
// goes red. Stale when: the socket replays missed events itself, or presence gains states.
import { describe, expect, it } from "vitest";
import type { PresenceEvent, PresenceList, PresenceMember } from "@commons/shared";
import { OnlineFollower, type OnlineState } from "./online-sync";

const who = (id: string, name: string): PresenceMember => ({ type: "user", id, name, isAgent: false });
const listOf = (...people: PresenceMember[]): PresenceList => ({ people, agents: [], more: { people: 0, agents: 0 } });
const on = (m: PresenceMember, online = true): PresenceEvent => ({ member: m, online });
const avery = who("u-avery", "Avery");
const casey = who("u-casey", "Casey");
const dana = who("u-dana", "Dana");

/** A fake api whose GET /presence answers are released by hand, in any order. */
function fakeApi() {
  const reads: { resolve: (l: PresenceList) => void; reject: (e: Error) => void }[] = [];
  const presence = new Set<(ev: PresenceEvent) => void>();
  const reconnect = new Set<() => void>();
  return {
    reads,
    api: {
      getPresence: () => new Promise<PresenceList>((resolve, reject) => { reads.push({ resolve, reject }); }),
      onPresence: (fn: (ev: PresenceEvent) => void) => { presence.add(fn); return () => { presence.delete(fn); }; },
      onReconnect: (fn: () => void) => { reconnect.add(fn); return () => { reconnect.delete(fn); }; },
    },
    event: (ev: PresenceEvent) => presence.forEach((fn) => fn(ev)),
    reconnect: () => reconnect.forEach((fn) => fn()),
    listeners: () => presence.size + reconnect.size,
  };
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const names = (s: OnlineState | undefined) => s?.list?.people.map((m) => m.name);

function setup() {
  const f = fakeApi();
  const shown: OnlineState[] = [];
  const timers: (() => void)[] = [];
  const follower = new OnlineFollower(f.api, () => "u-me", (s) => shown.push(s), (fn) => { timers.push(fn); return () => { timers.splice(timers.indexOf(fn), 1); }; });
  const stop = follower.start();
  return { f, shown, timers, follower, stop, last: () => shown.at(-1) };
}

describe("WHO'S ONLINE sync", () => {
  it("a reconnect reads GET /presence again: what changed while the socket was down is shown", async () => {
    const { f, follower, last } = setup();
    follower.read();
    f.reads[0].resolve(listOf(avery, casey));
    await flush();
    expect(names(last())).toEqual(["Avery", "Casey"]);
    // The socket drops; Avery leaves and Dana arrives (their events are lost); the socket comes back.
    f.reconnect();
    expect(f.reads).toHaveLength(2);
    f.reads[1].resolve(listOf(casey, dana));
    await flush();
    expect(names(last())).toEqual(["Casey", "Dana"]);
  });

  it("an event that lands while a read is in flight survives the answer computed before it", async () => {
    const { f, follower, last } = setup();
    follower.read();
    f.reads[0].resolve(listOf(avery, casey));
    await flush();
    follower.read(); // a re-read (someone joined one of my rooms)
    f.event(on(avery, false)); // Avery's offline, after the server computed the answer below
    expect(names(last())).toEqual(["Casey"]);
    f.reads[1].resolve(listOf(avery, casey));
    await flush();
    expect(names(last())).toEqual(["Casey"]);
  });

  it("an event before the first answer is kept, not dropped", async () => {
    const { f, follower, last } = setup();
    follower.read();
    f.event(on(avery, false));
    f.event(on(dana, true));
    f.reads[0].resolve(listOf(avery, casey));
    await flush();
    expect(names(last())).toEqual(["Casey", "Dana"]);
  });

  it("an answer older than one already shown is dropped", async () => {
    const { f, follower, last } = setup();
    follower.read();
    follower.read();
    f.reads[1].resolve(listOf(casey));
    await flush();
    f.reads[0].resolve(listOf(avery, casey));
    await flush();
    expect(names(last())).toEqual(["Casey"]);
  });

  it("asks in a burst read once; a failure shows the words; stopping ends reads, emits and listeners", async () => {
    const { f, follower, timers, shown, stop, last } = setup();
    follower.later();
    follower.later();
    follower.later();
    expect(timers).toHaveLength(1);
    timers[0]();
    expect(f.reads).toHaveLength(1);
    f.reads[0].reject(new Error("network down"));
    await flush();
    expect(last()).toEqual({ list: undefined, error: "network down" });
    follower.read();
    stop();
    f.reads[1].resolve(listOf(avery));
    f.reconnect();
    await flush();
    expect(shown).toHaveLength(1);
    expect(f.listeners()).toBe(0);
  });
});

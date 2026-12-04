// What: the rules of live/seen-visibility.ts (repair 2026-12-02): a room this browser last saw private and the list now
// shows public is reported once; nothing is reported on a first visit, for a room never seen here, for a room that is
// private again, or for another person's map; a broken or refused storage reports nothing and throws nothing.
// Why: a member who was away when a room went public was told nothing on return (verifier, 2026-12-02).
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: the key's name or the map's shape changing (an old map then reads as nothing, which is safe).
import { describe, expect, it } from "vitest";
import type { RoomSummary } from "@commons/shared";
import { forgetSeen, missedPublic, readSeen, seenKey, writeSeen, type ForgetStore, type SeenStore } from "./seen-visibility";

class FakeStore implements SeenStore, ForgetStore {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  get length() { return this.data.size; }
}
const room = (id: string, visibility: "public" | "private", dm = false): RoomSummary =>
  ({ id, name: `room ${id}`, visibility, unread: 0, kind: "workspace", ...(dm ? { dm: true } : {}) });

describe("seen visibility (what this browser last saw)", () => {
  it("reports a room last seen private that is public now, and only that one", () => {
    const store = new FakeStore();
    writeSeen(store, "u1", [room("a", "private"), room("b", "private"), room("c", "public")]);
    const now = [room("a", "public"), room("b", "private"), room("c", "public"), room("d", "public")];
    expect(missedPublic(readSeen(store, "u1"), now).map((r) => r.id)).toEqual(["a"]); // d was never seen here
  });

  it("a first visit on this browser (nothing saved) reports nothing", () => {
    expect(missedPublic(readSeen(new FakeStore(), "u1"), [room("a", "public")])).toEqual([]);
  });

  it("public, then private again while away: nothing to report", () => {
    const store = new FakeStore();
    writeSeen(store, "u1", [room("a", "private")]);
    expect(missedPublic(readSeen(store, "u1"), [room("a", "private")])).toEqual([]);
  });

  it("each person has their own map; another person's never answers for me", () => {
    const store = new FakeStore();
    writeSeen(store, "u1", [room("a", "private")]);
    expect(readSeen(store, "u2")).toBeUndefined();
    expect(store.data.has(seenKey("u1"))).toBe(true);
  });

  it("DMs are left out of the map", () => {
    const store = new FakeStore();
    writeSeen(store, "u1", [room("a", "private"), room("dm1", "private", true)]);
    expect(readSeen(store, "u1")).toEqual({ a: "private" });
  });

  it("broken JSON, a wrong shape, odd values, or a storage that throws: nothing reported, nothing thrown", () => {
    const store = new FakeStore();
    store.setItem(seenKey("u1"), "{not json");
    expect(readSeen(store, "u1")).toBeUndefined();
    store.setItem(seenKey("u1"), JSON.stringify(["a"]));
    expect(readSeen(store, "u1")).toBeUndefined();
    store.setItem(seenKey("u1"), JSON.stringify({ a: "secret", b: "private" }));
    expect(readSeen(store, "u1")).toEqual({ b: "private" });
    const refusing: SeenStore = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); } };
    expect(readSeen(refusing, "u1")).toBeUndefined();
    expect(() => writeSeen(refusing, "u1", [room("a", "public")])).not.toThrow();
    expect(readSeen(undefined, "u1")).toBeUndefined();
  });

  // Repair (2026-12-02, privacy): sign-out forgets every person's map in this browser, nothing else.
  it("forgetSeen removes every commons.seenVisibility.* key and leaves other keys alone", () => {
    const store = new FakeStore();
    writeSeen(store, "u1", [room("a", "private")]);
    writeSeen(store, "u2", [room("b", "public")]);
    store.setItem("commons.mock.signedOut", "1");
    store.setItem("someone-else", "x");
    forgetSeen(store);
    expect([...store.data.keys()].sort()).toEqual(["commons.mock.signedOut", "someone-else"]);
    expect(readSeen(store, "u1")).toBeUndefined();
    expect(() => forgetSeen(undefined)).not.toThrow();
    const refusing: ForgetStore = { length: 1, key: () => { throw new Error("denied"); }, removeItem: () => undefined };
    expect(() => forgetSeen(refusing)).not.toThrow();
  });
});

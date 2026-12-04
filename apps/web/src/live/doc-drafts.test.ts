// The document drafts on this device (live/doc-drafts.ts): per person and document, oldest first, a refused storage
// kept in this tab's memory, and every draft forgotten at sign-out.
import { describe, expect, it } from "vitest";
import { DOC_DRAFT_PREFIX, docDrafts, forgetDocDrafts, type DraftStorage } from "./doc-drafts";

class FakeStorage implements DraftStorage {
  data = new Map<string, string>();
  refuse = false;
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { if (this.refuse) throw new Error("QuotaExceededError"); this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}

const bytes = (...b: number[]) => new Uint8Array(b);

describe("document drafts", () => {
  it("are kept per person and document, listed oldest first, and removed one by one", () => {
    const s = new FakeStorage();
    const mine = docDrafts("u1", "d1", s);
    const k1 = mine.save(1, bytes(1, 2, 3));
    const k2 = mine.save(1, bytes(4, 5));
    docDrafts("u2", "d1", s).save(1, bytes(9)); // another person, same document
    docDrafts("u1", "d2", s).save(1, bytes(8)); // me, another document
    expect(mine.list().map((d) => [d.key, d.epoch, [...d.update]])).toEqual([[k1, 1, [1, 2, 3]], [k2, 1, [4, 5]]]);
    expect(k1.startsWith(`${DOC_DRAFT_PREFIX}u1.d1.`)).toBe(true);
    mine.remove(k1);
    expect(mine.list().map((d) => d.key)).toEqual([k2]);
    expect(docDrafts("u2", "d1", s).list()).toHaveLength(1);
  });

  it("a storage that refuses the write keeps the draft in this tab's memory; an unreadable entry is skipped", () => {
    const s = new FakeStorage();
    s.refuse = true;
    const d = docDrafts("u1", "d3", s);
    const k = d.save(2, bytes(7, 7));
    expect(s.data.size).toBe(0);
    expect(d.list().map((x) => [x.key, x.epoch])).toEqual([[k, 2]]);
    s.refuse = false;
    s.setItem(`${DOC_DRAFT_PREFIX}u1.d3.broken`, "{not json");
    expect(d.list()).toHaveLength(1);
    d.remove(k);
    expect(d.list()).toEqual([]);
    const none = docDrafts("u1", "d4", undefined); // no storage at all: memory
    none.save(1, bytes(1));
    expect(none.list()).toHaveLength(1);
    forgetDocDrafts(undefined);
    expect(none.list()).toEqual([]);
  });

  it("sign-out forgets every person's drafts (storage and memory) and leaves other keys alone", () => {
    const s = new FakeStorage();
    docDrafts("u1", "d1", s).save(1, bytes(1));
    docDrafts("u2", "d9", s).save(1, bytes(2));
    s.setItem("commons.seenVisibility.u1", "{}");
    s.refuse = true;
    docDrafts("u1", "d5", s).save(1, bytes(3)); // in memory
    s.refuse = false;
    forgetDocDrafts(s);
    expect([...s.data.keys()]).toEqual(["commons.seenVisibility.u1"]);
    expect(docDrafts("u1", "d5", s).list()).toEqual([]);
    const refusing = { length: 1, key: () => { throw new Error("denied"); }, removeItem: () => undefined };
    expect(() => forgetDocDrafts(refusing)).not.toThrow();
  });
});

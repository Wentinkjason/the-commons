// Leaving a document with changes the server has not acknowledged (live/doc-session.ts destroy, keepDraft, and the
// replay of drafts on the next open), against a fake socket, a fake REST endpoint and a fake server holding a real
// Y.Doc. Each client's doc.update frames can be delivered, lost on the way (never stored), or stored with the ack lost;
// its POSTs can succeed, fail on the network or be refused. Drafts live in a fake localStorage (live/doc-drafts.ts).
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DOC_SOCKET_UPDATE_MAX } from "@commons/shared";
import {
  DocSession, LEAVE_TRIES, MERGE_MS, fromB64, takeLeftBehind, toB64, type DocSessionDeps,
} from "./doc-session";
import { docDrafts, type DocDraftStore, type DraftStorage } from "./doc-drafts";

/** A localStorage stand-in. */
class FakeStorage implements DraftStorage {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}

/** The server: one Y.Doc, a version, an epoch; relays every stored change to the other open editors. */
class FakeServer {
  doc = new Y.Doc();
  epoch = 1;
  version = 1;
  canEdit = true;
  clients: FakeClient[] = [];
  constructor(readonly docId: string, text = "") { if (text) this.doc.getText("content").insert(0, text); }
  text() { return this.doc.getText("content").toString(); }

  apply(u: Uint8Array, from?: FakeClient) {
    Y.applyUpdate(this.doc, u);
    this.version++;
    for (const c of this.clients) {
      if (c !== from && c.holds && c.up) c.inbox.push({ op: "doc.update", docId: this.docId, epoch: this.epoch, version: this.version, by: { type: "user", id: "u1" }, update: toB64(u) });
    }
  }

  frame(from: FakeClient, f: Record<string, unknown>) {
    if (f.op === "doc.open") {
      const sv = typeof f.sv === "string" ? fromB64(f.sv) : undefined;
      from.holds = true;
      from.inbox.push({
        op: "doc.state", docId: this.docId, epoch: this.epoch, version: this.version, canEdit: this.canEdit,
        sv: toB64(Y.encodeStateVector(this.doc)), present: [], update: toB64(Y.encodeStateAsUpdate(this.doc, sv)),
      });
    } else if (f.op === "doc.update") {
      if (from.updates === "lose") return; // lost on the way: never stored, never acked
      if (f.epoch !== this.epoch) { from.inbox.push({ op: "doc.rejected", docId: this.docId, reason: "reset", error: "The doc was reset. Open it again" }); return; }
      this.apply(fromB64(f.update as string)!, from);
      if (from.updates === "deliver") from.inbox.push({ op: "doc.ack", docId: this.docId, version: this.version });
    } else if (f.op === "doc.close") {
      from.holds = false;
      from.inbox.push({ op: "doc.closed", docId: this.docId, reason: "closed" });
    }
  }

  /** A compact: a new doc from the text at epoch + 1 (the editors that hold it are told). */
  compact() {
    const text = this.text();
    this.doc = new Y.Doc();
    this.doc.getText("content").insert(0, text);
    this.epoch++;
    for (const c of this.clients) if (c.holds && c.up) c.inbox.push({ op: "doc.reset", docId: this.docId, epoch: this.epoch });
  }
}

/** One page of the document: its socket (up or down), its REST calls, its timers, one session. */
class FakeClient {
  up = true;
  holds = false;
  inbox: Record<string, unknown>[] = [];
  sent: Record<string, unknown>[] = [];
  timers: { fn: () => void; at: number }[] = [];
  clock = 0;
  /** What happens to this page's doc.update frames. */
  updates: "deliver" | "lose" | "noack" = "deliver";
  /** What happens to this page's POST /docs/:id/updates. */
  rest: "ok" | "network" | { status: number } = "ok";
  posted: Uint8Array[] = [];
  session: DocSession;
  constructor(readonly server: FakeServer, readonly drafts: DocDraftStore, extra: Partial<DocSessionDeps> = {}) {
    server.clients.push(this);
    const deps: DocSessionDeps = {
      docId: server.docId,
      send: (f) => { if (!this.up) return false; this.sent.push(f); this.server.frame(this, f); return true; },
      isLive: () => this.up,
      fetchState: async () => { throw new Error("no stateUrl here"); },
      postUpdate: async (epoch, update) => {
        this.posted.push(update);
        if (this.rest === "network") throw new TypeError("Failed to fetch");
        if (typeof this.rest === "object") throw Object.assign(new Error("Refused"), { status: this.rest.status });
        if (epoch !== this.server.epoch) throw Object.assign(new Error("The doc was reset. Open it again"), { status: 409 });
        this.server.apply(update);
        return { version: this.server.version, epoch };
      },
      onChange: () => undefined,
      drafts,
      now: () => this.clock,
      setTimer: (fn, ms) => { const t = { fn, at: this.clock + ms }; this.timers.push(t); return t; },
      clearTimer: (h) => { this.timers = this.timers.filter((t) => t !== h); },
      ...extra,
    };
    this.session = new DocSession(deps);
  }
  /** Hand every queued frame to the session, as the socket would. */
  flush() { while (this.inbox.length) this.session.handle(this.inbox.shift()!); }
  tick(ms: number) {
    this.clock += ms;
    for (;;) {
      const due = this.timers.filter((t) => t.at <= this.clock).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timers = this.timers.filter((t) => t !== due);
      due.fn();
    }
  }
  open() { this.session.start(); this.flush(); expect(this.session.phase).toBe("open"); }
  type(text: string) {
    const prev = this.session.shown;
    expect(this.session.edit(prev + text, 200_000)).toBe(true);
  }
  drop() { this.up = false; this.holds = false; this.inbox = []; this.session.socketClosed(); }
}

const later = () => new Promise((r) => setTimeout(r, 0));

/** Run frames, merge timers, REST answers and the leave's retries until nothing moves. */
async function settle(...cs: FakeClient[]) {
  for (let i = 0; i < 12; i++) {
    for (const c of cs) { c.tick(10_000); c.flush(); }
    await later();
  }
}

const count = (text: string, part: string) => text.split(part).length - 1;
const BIG = "pasted paragraph ".repeat(4000); // ~68 KB: over DOC_SOCKET_UPDATE_MAX, so it goes by REST
let n = 0;
/** A fresh document id, server, and this person's drafts in a fresh storage. */
function setup(text = "") {
  const docId = `0e000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  const storage = new FakeStorage();
  const server = new FakeServer(docId, text);
  return { docId, storage, server, drafts: () => docDrafts("u1", docId, storage) };
}

describe("leaving a document before the server acknowledged a change", () => {
  it("a large paste left inside the merge window, every POST failing, comes back on the next open exactly once", async () => {
    const { docId, server, drafts } = setup("base\n");
    expect(BIG.length).toBeGreaterThan(DOC_SOCKET_UPDATE_MAX);
    const a = new FakeClient(server, drafts());
    a.rest = "network";
    a.open();
    a.type(BIG);
    // The person navigates away inside the 80 ms window: the paste is handed over (by REST) on the way out.
    const words = a.session.destroy();
    await later();
    expect(a.posted).toHaveLength(1); // the paste did go out, and its POST failed
    const kept = `${words}\n${takeLeftBehind(docId) ?? ""}`;
    expect(kept.includes(BIG), "the paste is kept (returned, or left behind for the next open)").toBe(true);
    await settle(a); // the retries
    expect(a.posted).toHaveLength(LEAVE_TRIES);
    expect(server.text()).toBe("base\n");
    expect(drafts().list()).toHaveLength(1); // kept on this device
    expect(takeLeftBehind(docId)).toBeUndefined(); // and never also in a copy box (it comes back by itself)

    const b = new FakeClient(server, drafts());
    b.open();
    expect(b.session.restored).toBe(1);
    expect(b.session.shown).toBe(`base\n${BIG}`);
    expect(b.session.notice).toBeUndefined();
    await settle(b);
    expect(server.text()).toBe(`base\n${BIG}`);
    expect(drafts().list()).toEqual([]); // acknowledged: the draft is gone
    expect(b.session.hasUnsent()).toBe(false);

    const c = new FakeClient(server, drafts());
    c.open();
    expect(c.session.restored).toBe(0);
    await settle(c);
    expect(server.text()).toBe(`base\n${BIG}`);
    expect(count(server.text(), "pasted paragraph ")).toBe(4000);
  });

  it("a change in flight on the socket when the page is left, its ack never coming, comes back on the next open once", async () => {
    const { docId, server, drafts } = setup();
    const a = new FakeClient(server, drafts());
    a.updates = "lose";
    a.rest = "network";
    a.open();
    a.type("the last sentence I typed");
    a.tick(MERGE_MS); // the change goes out as doc.update and waits for its ack
    expect(a.sent.filter((f) => f.op === "doc.update")).toHaveLength(1);
    expect(a.session.hasUnsent()).toBe(true);
    const words = a.session.destroy(); // the page is left before the ack...
    a.drop(); // ...and the socket drops: the server never stored it, and no ack will ever come
    const kept = `${words}\n${takeLeftBehind(docId) ?? ""}`;
    expect(kept).toContain("the last sentence I typed");
    await settle(a);
    expect(a.posted).toHaveLength(LEAVE_TRIES);
    expect(server.text()).toBe("");
    expect(drafts().list()).toHaveLength(1);

    const b = new FakeClient(server, drafts());
    b.open();
    expect(b.session.restored).toBe(1);
    await settle(b);
    expect(server.text()).toBe("the last sentence I typed");
    expect(drafts().list()).toEqual([]);
  });

  it("a change the server stored whose ack was lost is not doubled when the draft is replayed", async () => {
    const { server, drafts } = setup("start ");
    const a = new FakeClient(server, drafts());
    a.updates = "noack"; // stored, ack lost
    a.rest = "network";
    a.open();
    a.type("written once");
    a.tick(MERGE_MS);
    expect(server.text()).toBe("start written once");
    a.session.destroy();
    a.drop();
    await settle(a);
    expect(drafts().list()).toHaveLength(1); // no ack ever said so: kept

    const b = new FakeClient(server, drafts());
    const versionBefore = server.version;
    b.open();
    expect(b.session.restored).toBe(0); // the server already had all of it
    expect(b.session.hasUnsent()).toBe(false);
    expect(drafts().list()).toEqual([]);
    await settle(b);
    expect(b.sent.filter((f) => f.op === "doc.update")).toHaveLength(0);
    expect(server.version).toBe(versionBefore);
    expect(server.text()).toBe("start written once");
  });

  it("delivered on the way out, the draft goes and the next open restores nothing", async () => {
    const { server, drafts } = setup("base\n");
    const a = new FakeClient(server, drafts());
    a.open();
    a.type("small words ");
    a.type(BIG);
    a.session.destroy(); // inside the window: handed over, and the POST succeeds
    expect(drafts().list()).toHaveLength(1); // kept until the server answered
    await settle(a);
    expect(a.posted).toHaveLength(1);
    expect(drafts().list()).toEqual([]);
    expect(server.text()).toBe(`base\nsmall words ${BIG}`);

    // Small typing left inside the window goes on the socket before doc.close and is confirmed by REST.
    const b = new FakeClient(server, drafts());
    b.open();
    expect(b.session.restored).toBe(0);
    b.type("last words");
    b.session.destroy();
    expect(b.sent.map((f) => f.op).slice(-2)).toEqual(["doc.update", "doc.close"]);
    await settle(b);
    expect(drafts().list()).toEqual([]);
    expect(count(server.text(), "last words")).toBe(1);
  });

  it("a POST already in flight when the page is left is waited for, and sent again only if it failed", async () => {
    for (const outcome of ["ok", "fails"] as const) {
      const { server, drafts } = setup();
      let answer!: { ok: () => void; fail: () => void };
      let posts = 0;
      const a = new FakeClient(server, drafts(), {
        postUpdate: (epoch, update) => {
          posts++;
          if (posts > 1) { server.apply(update); return Promise.resolve({ version: server.version, epoch }); }
          return new Promise((resolve, reject) => {
            answer = {
              ok: () => { server.apply(update); resolve({ version: server.version, epoch }); },
              fail: () => reject(new TypeError("Failed to fetch")),
            };
          });
        },
      });
      a.open();
      a.type(BIG);
      a.tick(MERGE_MS); // the paste's POST is in flight
      expect(posts).toBe(1);
      a.session.destroy();
      await later();
      expect(posts).toBe(1); // not sent twice while the first is still on its way
      if (outcome === "ok") answer.ok(); else answer.fail();
      await settle(a);
      expect(posts).toBe(outcome === "ok" ? 1 : 2);
      expect(server.text()).toBe(BIG);
      expect(drafts().list()).toEqual([]);
    }
  });

  it("a refused POST is not tried again; a draft this person may no longer write comes back as words in the copy box", async () => {
    const { docId, server, drafts } = setup();
    const a = new FakeClient(server, drafts());
    a.rest = { status: 403 };
    a.open();
    a.type(BIG);
    a.session.destroy();
    await settle(a);
    expect(a.posted).toHaveLength(1);
    expect(drafts().list()).toHaveLength(1);
    server.canEdit = false; // made a guest meanwhile
    const b = new FakeClient(server, drafts());
    b.session.carryOver(takeLeftBehind(docId));
    b.open();
    expect(b.session.restored).toBe(0);
    expect(b.session.notice).toMatchObject({ kind: "left", unsent: BIG, lost: true });
    expect(drafts().list()).toEqual([]);
    await settle(b);
    expect(server.text()).toBe("");
  });

  it("a draft from before the document was compacted comes back as words in the copy box, not as changes", async () => {
    const { server, drafts } = setup("kept text\n");
    const a = new FakeClient(server, drafts());
    a.updates = "lose";
    a.rest = "network";
    a.open();
    a.type("typed before the compaction");
    a.tick(MERGE_MS);
    a.session.destroy();
    a.drop();
    await settle(a);
    server.compact();
    const b = new FakeClient(server, drafts());
    b.open();
    expect(b.session.epoch).toBe(2);
    expect(b.session.restored).toBe(0);
    expect(b.session.notice).toMatchObject({ kind: "left", unsent: "typed before the compaction", lost: true });
    expect(drafts().list()).toEqual([]);
    await settle(b);
    expect(server.text()).toBe("kept text\n");
  });

  it("two editors still converge when one leaves before its ack and comes back", async () => {
    const { server, drafts } = setup();
    const a = new FakeClient(server, drafts());
    const b = new FakeClient(server, docDrafts("u2", server.docId, new FakeStorage()));
    a.open(); b.open();
    a.type("A1 "); await settle(a, b);
    b.type("B1 "); await settle(a, b);
    expect(a.session.shown).toBe(b.session.shown);
    // A's next change is lost on the way, A leaves, and every POST fails; B keeps writing.
    a.updates = "lose";
    a.rest = "network";
    a.type("A2 ");
    a.tick(MERGE_MS);
    a.session.destroy();
    a.drop();
    b.type("B2 ");
    await settle(a, b);
    expect(server.text()).not.toContain("A2");
    // A comes back (a new page): the replay lands, and everyone agrees, each change once.
    const a2 = new FakeClient(server, drafts());
    a2.open();
    expect(a2.session.restored).toBe(1);
    b.type("B3 ");
    await settle(a2, b);
    expect(a2.session.shown).toBe(server.text());
    expect(b.session.shown).toBe(server.text());
    for (const part of ["A1 ", "B1 ", "A2 ", "B2 ", "B3 "]) expect(count(server.text(), part)).toBe(1);
    expect(drafts().list()).toEqual([]);
  });

  it("keepDraft (the page hidden or unloaded) keeps the unacknowledged change; its ack removes it; a reload replays it", async () => {
    const { server, drafts } = setup();
    const a = new FakeClient(server, drafts());
    a.open();
    a.type("saved in the end");
    a.tick(MERGE_MS); // sent; the ack waits in the inbox
    a.session.keepDraft();
    expect(drafts().list()).toHaveLength(1);
    a.flush(); // the ack
    expect(drafts().list()).toEqual([]);
    // Unloaded before an ack that was never going to come: the next page replays it.
    a.updates = "lose";
    a.type(" and this too");
    a.tick(MERGE_MS);
    a.session.keepDraft();
    a.session.keepDraft(); // a second one replaces the first
    expect(drafts().list()).toHaveLength(1);
    a.up = false; // the tab is gone: no destroy, no delivery
    const b = new FakeClient(server, drafts());
    b.open();
    expect(b.session.restored).toBe(1);
    await settle(b);
    expect(server.text()).toBe("saved in the end and this too");
    expect(drafts().list()).toEqual([]);
  });

  it("leaving while offline still leaves the words for the copy box and keeps no draft (never sent by itself)", async () => {
    const { docId, server, drafts } = setup("saved\n");
    const a = new FakeClient(server, drafts());
    a.open();
    a.drop();
    a.type("typed while the line was down");
    expect(a.session.wouldLoseOnLeave()).toBe(true);
    expect(a.session.destroy()).toBe("typed while the line was down");
    await settle(a);
    expect(a.posted).toHaveLength(0);
    expect(drafts().list()).toEqual([]);
    const b = new FakeClient(server, drafts());
    b.session.carryOver(takeLeftBehind(docId));
    b.open();
    expect(b.session.notice).toMatchObject({ kind: "left", unsent: "typed while the line was down" });
    expect(b.session.restored).toBe(0);
    await settle(b);
    expect(server.text()).toBe("saved\n");
  });
});

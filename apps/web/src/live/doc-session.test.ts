// The browser's doc provider (live/doc-session.ts) against a fake socket and a fake server that keeps a real Y.Doc and
// answers D2's frames the way apps/api/src/docs/socket.ts does (state with the gap for a vector, ack to the sender,
// the change to everyone else, no echo). PHASE3-SPEC D3's Tests line by name, and the page's other promises.
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DOC_SOCKETS_CLOSE, DOC_SOCKET_UPDATE_MAX } from "@commons/shared";
import {
  DocSession, LEFT_WORDS, MERGE_MS, REOPEN_MAX, fromB64, insertedText, takeLeftBehind, toB64, type DocSessionDeps,
} from "./doc-session";

const DOC = "11111111-1111-4111-8111-111111111111";

/** The server: one Y.Doc, a version, an epoch, and the frames each client's socket would carry. */
class FakeServer {
  doc = new Y.Doc();
  version = 1;
  epoch = 1;
  canEdit = true;
  clients: FakeClient[] = [];
  /** How many updates were applied (a resend that changes nothing still counts here). */
  writes = 0;
  /** Every update frame received, decoded, for "never resent" checks. */
  received: Uint8Array[] = [];
  /** Make the next update a refusal with this reason. */
  rejectNext?: { reason: string; error: string };
  text() { return this.doc.getText("content").toString(); }

  frame(from: FakeClient, f: Record<string, unknown>) {
    if (f.op === "doc.open") {
      const sv = typeof f.sv === "string" ? fromB64(f.sv) : undefined;
      from.holds = true;
      from.epoch = this.epoch;
      from.deliver({
        op: "doc.state", docId: DOC, epoch: this.epoch, version: this.version, canEdit: this.canEdit,
        sv: toB64(Y.encodeStateVector(this.doc)), present: [], update: toB64(Y.encodeStateAsUpdate(this.doc, sv)),
      });
    } else if (f.op === "doc.update") {
      const u = fromB64(f.update as string)!;
      this.received.push(u);
      if (this.rejectNext) {
        const r = this.rejectNext;
        this.rejectNext = undefined;
        from.holds = false;
        return from.deliver({ op: "doc.rejected", docId: DOC, ...r });
      }
      if (f.epoch !== this.epoch) { from.holds = false; return from.deliver({ op: "doc.rejected", docId: DOC, reason: "reset", error: "The doc was reset. Open it again" }); }
      this.apply(u, from);
    } else if (f.op === "doc.close") {
      from.holds = false;
      from.deliver({ op: "doc.closed", docId: DOC, reason: "closed" });
    }
  }

  apply(u: Uint8Array, from?: FakeClient, by = { type: "user", id: "u1" }) {
    Y.applyUpdate(this.doc, u);
    this.writes++;
    this.version++;
    from?.deliver({ op: "doc.ack", docId: DOC, version: this.version });
    for (const c of this.clients) if (c !== from && c.holds && c.epoch === this.epoch && c.up) c.deliver({ op: "doc.update", docId: DOC, epoch: this.epoch, version: this.version, by, update: toB64(u) });
  }

  /** An agent's REST write: a change made on the server, sent to every open editor. */
  agentWrites(text: string) {
    const d = new Y.Doc();
    Y.applyUpdate(d, Y.encodeStateAsUpdate(this.doc));
    const before = Y.encodeStateVector(d);
    d.getText("content").insert(d.getText("content").length, text);
    this.apply(Y.encodeStateAsUpdate(d, before), undefined, { type: "agent", id: "a1" });
  }

  /** A compact: a new doc from the text, epoch + 1, doc.reset to holders. */
  compact() {
    const text = this.text();
    this.doc = new Y.Doc();
    this.doc.getText("content").insert(0, text);
    this.epoch++;
    for (const c of this.clients) if (c.holds && c.up) c.deliver({ op: "doc.reset", docId: DOC, epoch: this.epoch });
  }
}

/** One browser: a socket (up or down), frames queued until flush() (so a test can lose or delay them), a session. */
class FakeClient {
  up = true;
  holds = false;
  epoch = 0;
  inbox: Record<string, unknown>[] = [];
  sent: Record<string, unknown>[] = [];
  shownByPage = "";
  timers: { fn: () => void; at: number }[] = [];
  clock = 0;
  session: DocSession;
  changes = 0;
  constructor(readonly server: FakeServer, extra: Partial<DocSessionDeps> = {}) {
    server.clients.push(this);
    const deps: DocSessionDeps = {
      docId: DOC,
      send: (f) => { if (!this.up) return false; this.sent.push(f); this.server.frame(this, f); return true; },
      isLive: () => this.up,
      fetchState: async () => { throw new Error("no stateUrl here"); },
      postUpdate: async (epoch, update) => { this.server.apply(update); return { version: this.server.version, epoch }; },
      onChange: () => { this.changes++; },
      onText: (t) => { this.shownByPage = t; },
      now: () => this.clock,
      setTimer: (fn, ms) => { const t = { fn, at: this.clock + ms }; this.timers.push(t); return t; },
      clearTimer: (h) => { this.timers = this.timers.filter((t) => t !== h); },
      ...extra,
    };
    this.session = new DocSession(deps);
  }
  deliver(f: Record<string, unknown>) { if (this.up) this.inbox.push(f); }
  /** Hand every queued frame to the session, as the socket would. */
  flush() { while (this.inbox.length) this.session.handle(this.inbox.shift()!); }
  /** Move the clock on, running due timers (the 80 ms merge). */
  tick(ms: number) {
    this.clock += ms;
    for (;;) {
      const due = this.timers.filter((t) => t.at <= this.clock).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timers = this.timers.filter((t) => t !== due);
      due.fn();
    }
  }
  type(at: number, s: string) {
    const prev = this.session.shown;
    expect(this.session.edit(prev.slice(0, at) + s + prev.slice(at), 200_000)).toBe(true);
  }
  drop(code?: number) { this.up = false; this.holds = false; this.inbox = []; this.session.socketClosed(code); }
  back() { this.up = true; this.session.live(); }
}

function open(c: FakeClient) {
  c.session.start();
  c.flush();
  expect(c.session.phase).toBe("open");
}

/** Run both clients until nothing moves (frames and merge timers). */
function settle(...cs: FakeClient[]) {
  for (let i = 0; i < 20; i++) {
    for (const c of cs) { c.tick(MERGE_MS); c.flush(); }
  }
}

describe("DocSession (PHASE3-SPEC D3 provider)", () => {
  it("opens, types and the other editor sees it, merged over 80 ms, one update in flight at a time", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    const b = new FakeClient(s);
    open(a); open(b);
    a.type(0, "h"); a.type(1, "e"); a.type(2, "llo");
    expect(s.received.length).toBe(0); // merged: nothing sent before 80 ms
    a.tick(MERGE_MS);
    expect(s.received.length).toBe(1);
    expect(s.text()).toBe("hello");
    b.flush();
    expect(b.session.shown).toBe("hello");
    expect(b.shownByPage).toBe("hello");
    // While one is in flight, the next waits for its ack.
    a.inbox = []; // the ack is held back
    a.type(5, " world");
    a.tick(MERGE_MS);
    expect(s.received.length).toBe(1);
  });

  it("reconnect with unsent edits converges (both sides typed while one was away)", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    const b = new FakeClient(s);
    open(a); open(b);
    a.type(0, "base\n"); settle(a, b);
    expect(b.session.shown).toBe("base\n");
    a.drop();
    expect(a.session.phase).toBe("offline");
    a.type(5, "from A offline\n"); // typed while away: kept
    a.tick(MERGE_MS * 3);
    b.type(0, "B first\n"); settle(b);
    a.back(); settle(a, b);
    expect(a.session.phase).toBe("open");
    expect(s.text()).toBe(a.session.shown);
    expect(b.session.shown).toBe(a.session.shown);
    expect(s.text()).toContain("from A offline");
    expect(s.text()).toContain("B first");
  });

  it("a lost ack is resent without doubling", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    a.type(0, "once");
    a.tick(MERGE_MS);
    expect(s.text()).toBe("once");
    a.inbox = []; // the ack never arrives
    a.drop();
    a.back(); settle(a);
    expect(s.received.length).toBe(2); // sent again after the re-open...
    expect(s.text()).toBe("once"); // ...and applied once
    expect(a.session.shown).toBe("once");
    expect(a.session.hasUnsent()).toBe(false);
  });

  it("a refusal surfaces the local text, opens fresh, and the refused change is never sent again", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    a.type(0, "kept\n"); settle(a);
    s.rejectNext = { reason: "forbidden", error: "You can't change boards or docs in this room" };
    s.canEdit = false; // demoted meanwhile
    a.type(5, "typed before the demotion");
    a.tick(MERGE_MS);
    const sentBefore = s.received.length;
    a.flush(); // doc.rejected, then the fresh open's doc.state
    a.flush();
    expect(a.session.notice).toMatchObject({ kind: "rejected", reason: "forbidden", error: "You can't change boards or docs in this room", unsent: "typed before the demotion", lost: true });
    expect(a.session.phase).toBe("open");
    expect(a.session.canEdit).toBe(false);
    expect(a.session.shown).toBe("kept\n");
    expect(a.shownByPage).toBe("kept\n");
    expect(a.session.edit("kept\nmore", 200_000)).toBe(false); // no right to edit now: the page puts the text back
    expect(a.session.notice?.unsent).toBe("typed before the demotionmore"); // ...and those keystrokes join the copy box
    settle(a);
    expect(s.received.length).toBe(sentBefore); // never sent again
    expect(s.text()).toBe("kept\n");
  });

  it("a reset (compact) opens fresh at the new epoch and keeps unsent typing as words", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    const b = new FakeClient(s);
    open(a); open(b);
    a.type(0, "line one\n"); settle(a, b);
    b.type(9, "unsent by B");
    s.compact();
    b.flush(); // doc.reset arrives before B's merge timer fires
    expect(b.session.notice?.kind).toBe("reset");
    expect(b.session.notice?.unsent).toBe("unsent by B");
    b.flush();
    expect(b.session.epoch).toBe(2);
    expect(b.session.shown).toBe("line one\n");
    b.tick(MERGE_MS * 2); b.flush();
    expect(s.text()).toBe("line one\n"); // the unsent text was not sent into the new epoch
    // B types again in the new epoch: it lands.
    b.type(9, "again"); settle(a, b);
    expect(s.text()).toBe("line one\nagain");
  });

  it("a reset and the refusal of the change in flight keep the copy box (and open once)", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    a.type(0, "line one\n"); settle(a);
    a.type(9, "typed as it was reset");
    s.compact(); // doc.reset is on its way to A...
    a.tick(MERGE_MS); // ...while A's change goes out in the old epoch and is refused "reset"
    const opensBefore = a.sent.filter((f) => f.op === "doc.open").length;
    a.flush();
    a.flush();
    expect(a.session.notice).toMatchObject({ unsent: "typed as it was reset", lost: true });
    expect(a.sent.filter((f) => f.op === "doc.open").length - opensBefore).toBe(1);
    expect(a.session.phase).toBe("open");
    expect(a.session.epoch).toBe(2);
    expect(a.session.shown).toBe("line one\n");
  });

  it("a later fresh open adds to a copy box the person has not dismissed, never wipes it", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    a.type(0, "base\n"); settle(a);
    s.rejectNext = { reason: "invalid", error: "That change uses another editor's id" };
    a.type(5, "first words");
    a.tick(MERGE_MS);
    a.flush(); a.flush();
    expect(a.session.notice?.unsent).toBe("first words");
    s.compact(); // a reset with nothing unsent
    a.flush(); a.flush();
    expect(a.session.notice).toMatchObject({ unsent: "first words", lost: true });
    a.type(5, "second words");
    s.rejectNext = { reason: "invalid", error: "That change uses another editor's id" };
    a.tick(MERGE_MS);
    a.flush(); a.flush();
    expect(a.session.notice).toMatchObject({ unsent: "first words\nsecond words", lost: true });
    a.session.clearNotice();
    s.compact();
    a.flush(); a.flush();
    expect(a.session.notice).toMatchObject({ kind: "reset", unsent: "", lost: false });
  });

  it("a stale doc.state (no open owed) is ignored", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    a.type(0, "mine"); settle(a);
    const v = a.session.version;
    a.session.handle({ op: "doc.state", docId: DOC, epoch: 9, version: 99, canEdit: false, sv: "", present: [], update: toB64(Y.encodeStateAsUpdate(new Y.Doc())) });
    expect(a.session.epoch).toBe(1);
    expect(a.session.version).toBe(v);
    expect(a.session.canEdit).toBe(true);
    expect(a.session.shown).toBe("mine");
  });

  it("two opens owed: the first answer is stale, the second is used", () => {
    const s = new FakeServer();
    s.doc.getText("content").insert(0, "server text");
    let held: Record<string, unknown>[] = [];
    const a = new FakeClient(s, {});
    // Capture the answers instead of auto-delivering, then send a second open before either answer is read.
    a.session.start();
    a.session.live(); // no-op while the first is owed
    held = a.inbox.splice(0);
    expect(held.length).toBe(1);
    a.session.retry(); // the person pressed TRY AGAIN: a second open
    const second = a.inbox.splice(0);
    a.session.handle({ ...held[0], canEdit: false }); // stale (two owed)
    expect(a.session.phase).toBe("opening");
    a.session.handle(second[0]);
    expect(a.session.phase).toBe("open");
    expect(a.session.canEdit).toBe(true);
    expect(a.session.shown).toBe("server text");
  });

  it("a stateUrl open fetches the bytes with its vector, then opens again for the gap", async () => {
    const s = new FakeServer();
    s.doc.getText("content").insert(0, "big document body");
    const fetched: Uint8Array[] = [];
    const a = new FakeClient(s, {
      fetchState: async (url, sv) => {
        expect(url).toBe(`/api/v1/docs/${DOC}/state`);
        fetched.push(sv);
        const got = { update: Y.encodeStateAsUpdate(s.doc, sv), epoch: s.epoch };
        s.doc.getText("content").insert(0, ">> "); // a change after the fetch: the re-open's answer carries it (the gap)
        return got;
      },
    });
    a.session.start();
    a.inbox = [{ op: "doc.state", docId: DOC, epoch: 1, version: 1, canEdit: true, sv: toB64(Y.encodeStateVector(s.doc)), present: [], stateUrl: `/api/v1/docs/${DOC}/state` }];
    a.flush();
    await Promise.resolve(); await Promise.resolve();
    expect(fetched.length).toBe(1);
    expect(a.sent.filter((f) => f.op === "doc.open").length).toBe(2); // opened again after the fetch
    a.flush();
    expect(a.session.phase).toBe("open");
    expect(a.session.shown).toBe(">> big document body");
  });

  describe("another editor's change too large for a frame, whose state fetch fails", () => {
    const URL = `/api/v1/docs/${DOC}/state`;
    /** A change made on the server that reaches `a` as a stateUrl only, as the hub sends one over the frame limit. */
    const largeChange = (s: FakeServer, a: FakeClient, text: string) => {
      s.doc.getText("content").insert(s.doc.getText("content").length, text);
      s.version++;
      a.session.handle({ op: "doc.update", docId: DOC, epoch: s.epoch, version: s.version, by: { type: "user", id: "u2" }, stateUrl: URL });
    };
    const settled = async () => { for (let i = 0; i < 3; i++) await Promise.resolve(); };

    it("one failure is tried again after 1 s, and the editor gets the change", async () => {
      const s = new FakeServer();
      let fails = 1;
      let fetches = 0;
      const a = new FakeClient(s, {
        fetchState: async (url, sv) => {
          expect(url).toBe(URL);
          fetches++;
          if (fails-- > 0) throw new Error("503 Service Unavailable");
          return { update: Y.encodeStateAsUpdate(s.doc, sv), epoch: s.epoch };
        },
      });
      open(a);
      largeChange(s, a, "a long paste from someone else");
      await settled();
      expect(fetches).toBe(1);
      expect(a.session.shown).toBe("");
      a.tick(999); await settled();
      expect(fetches).toBe(1);
      a.tick(1); await settled();
      expect(fetches).toBe(2);
      expect(a.session.shown).toBe("a long paste from someone else");
      expect(a.session.version).toBe(s.version);
      expect(a.session.phase).toBe("open");
    });

    it("every try failing: again after 1, 2 and 4 s, then the doc is opened again with its vector and the gap arrives", async () => {
      const s = new FakeServer();
      let fetches = 0;
      const a = new FakeClient(s, { fetchState: async () => { fetches++; throw new Error("network down"); } });
      open(a);
      a.type(0, "mine "); settle(a);
      const opens = () => a.sent.filter((f) => f.op === "doc.open").length;
      expect(opens()).toBe(1);
      largeChange(s, a, "theirs, large");
      await settled();
      // A second large change while a retry waits: covered by that retry, not a fetch of its own.
      largeChange(s, a, " and more");
      await settled();
      expect(fetches).toBe(1);
      for (const [ms, total] of [[1_000, 2], [2_000, 3], [4_000, 4]] as const) {
        a.tick(ms); await settled();
        expect(fetches).toBe(total);
      }
      expect(opens()).toBe(2); // after the last: opened again, with the vector
      expect(typeof a.sent.filter((f) => f.op === "doc.open")[1].sv).toBe("string");
      a.flush();
      expect(a.session.phase).toBe("open");
      expect(a.session.shown).toBe("mine theirs, large and more");
      a.tick(60_000); await settled();
      expect(fetches).toBe(4); // nothing more scheduled
      expect(opens()).toBe(2);
    });

    it("the socket dropping meanwhile cancels the retry: the open after the reconnect brings the gap", async () => {
      const s = new FakeServer();
      let fetches = 0;
      const a = new FakeClient(s, { fetchState: async () => { fetches++; throw new Error("network down"); } });
      open(a);
      largeChange(s, a, "theirs");
      await settled();
      a.drop();
      a.tick(10_000); await settled();
      expect(fetches).toBe(1);
      a.back(); a.flush();
      expect(a.session.shown).toBe("theirs");
    });

    it("an open whose own large state can't be fetched stops with TRY AGAIN and tries again by itself after 15 s", async () => {
      const s = new FakeServer();
      s.doc.getText("content").insert(0, "big document body");
      let fails = 1;
      const a = new FakeClient(s, {
        fetchState: async (_url, sv) => {
          if (fails-- > 0) throw new Error("503 Service Unavailable");
          return { update: Y.encodeStateAsUpdate(s.doc, sv), epoch: s.epoch };
        },
      });
      a.session.start();
      a.inbox = [{ op: "doc.state", docId: DOC, epoch: 1, version: 1, canEdit: true, sv: toB64(Y.encodeStateVector(s.doc)), present: [], stateUrl: URL }];
      a.flush();
      await settled();
      expect(a.session.phase).toBe("stopped");
      expect(a.session.stop).toMatchObject({ kind: "refused", reason: "busy" });
      a.tick(15_000); a.flush();
      expect(a.session.phase).toBe("open");
      expect(a.session.shown).toBe("big document body");
    });
  });

  it("an agent's REST write arrives live like anyone's", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    a.type(0, "Person wrote this. "); settle(a);
    s.agentWrites("Agent added this.");
    a.flush();
    expect(a.session.shown).toBe("Person wrote this. Agent added this.");
  });

  it("the person's selection is carried through a remote change", () => {
    const s = new FakeServer();
    let sel: [number, number] = [0, 0];
    let mapped: [number, number] | null = null;
    const a = new FakeClient(s, { selection: () => sel, onText: (_t, m) => { mapped = m; } });
    const b = new FakeClient(s);
    open(a); open(b);
    a.type(0, "abcdef"); settle(a, b);
    sel = [3, 3]; // between c and d
    b.type(0, "XYZ"); settle(b); a.flush();
    expect(a.session.shown).toBe("XYZabcdef");
    expect(mapped).toEqual([6, 6]);
  });

  it("close 4008 stops the session without re-opening; OPEN HERE AGAIN sends what was unsent", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    a.type(0, "typed");
    a.drop(DOC_SOCKETS_CLOSE);
    expect(a.session.phase).toBe("stopped");
    expect(a.session.stop).toEqual({ kind: "replaced" });
    const opens = a.sent.filter((f) => f.op === "doc.open").length;
    a.back(); // the socket came back by itself: no open
    expect(a.sent.filter((f) => f.op === "doc.open").length).toBe(opens);
    a.session.retry(); settle(a);
    expect(a.session.phase).toBe("open");
    expect(s.text()).toBe("typed");
  });

  it("busy is retried by itself; not_found stops with its reason", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    a.session.start();
    a.inbox = [{ op: "doc.refused", docId: DOC, reason: "busy", error: "busy now" }];
    a.flush();
    expect(a.session.stop).toEqual({ kind: "refused", reason: "busy", error: "busy now" });
    a.tick(15_000); a.flush();
    expect(a.session.phase).toBe("open");
    const b = new FakeClient(s);
    b.session.start();
    b.inbox = [{ op: "doc.refused", docId: DOC, reason: "not_found", error: "Doc not found" }];
    b.flush();
    b.tick(60_000);
    expect(b.session.phase).toBe("stopped");
  });

  it("a doc deleted while open stops with 'deleted' and keeps unsent typing as words", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    a.type(0, "not yet sent");
    a.session.handle({ op: "doc.closed", docId: DOC, reason: "deleted" });
    expect(a.session.stop).toEqual({ kind: "closed", reason: "deleted" });
    expect(a.session.notice?.unsent).toBe("not yet sent");
  });

  it("refusals in a row stop after REOPEN_MAX fresh opens instead of looping", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    for (let i = 0; i <= REOPEN_MAX; i++) {
      s.rejectNext = { reason: "slow", error: "Slow down" };
      a.type(0, "x");
      a.tick(MERGE_MS); a.flush(); a.flush();
    }
    expect(a.session.stop).toEqual({ kind: "looping", error: "Slow down" });
  });

  it("one change too big for a frame goes by REST", () => {
    const s = new FakeServer();
    let posted = 0;
    const a = new FakeClient(s, { postUpdate: async (epoch, u) => { posted++; s.apply(u); return { version: s.version, epoch }; } });
    open(a);
    a.type(0, "y".repeat(DOC_SOCKET_UPDATE_MAX + 10));
    a.tick(MERGE_MS);
    expect(posted).toBe(1);
    expect(s.received.length).toBe(0);
    expect(s.text().length).toBe(DOC_SOCKET_UPDATE_MAX + 10);
  });

  it("the cap: an edit past the most characters is refused, a shorter one is taken", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    expect(a.session.edit("12345", 4)).toBe(false);
    expect(a.session.edit("1234", 4)).toBe(true);
    expect(a.session.edit("123", 4)).toBe(true);
  });

  it("an edit never splits a surrogate pair", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    a.type(0, "a😀b"); settle(a);
    expect(a.session.edit("a😃b", 100)).toBe(true); // same high surrogate, different low one
    settle(a);
    expect(s.text()).toBe("a😃b");
    expect(Y.decodeUpdate(s.received[s.received.length - 1]).structs.length).toBeGreaterThan(0);
  });

  it("presence: names come in by the server's socket id, leave on left:true; a malformed cursor reads as no line", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    a.session.handle({ op: "doc.presence", docId: DOC, actor: { type: "user", id: "u2" }, socket: "s2", cursor: { anchor: { nonsense: true }, head: 5 } });
    expect(a.session.peers.get("s2")?.actor.id).toBe("u2");
    expect(() => a.session.peerLine(a.session.peers.get("s2")!)).not.toThrow();
    expect(a.session.peerLine(a.session.peers.get("s2")!)).toBeNull();
    a.session.handle({ op: "doc.presence", docId: DOC, actor: { type: "user", id: "u2" }, socket: "s2", cursor: null, left: true });
    expect(a.session.peers.size).toBe(0);
  });

  it("a peer's cursor reads as its line", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    const b = new FakeClient(s);
    open(a); open(b);
    a.type(0, "one\ntwo\nthree"); settle(a, b);
    b.session.cursor(9, 9); // in "three"
    const frame = b.sent.filter((f) => f.op === "doc.presence").pop()!;
    a.session.handle({ ...frame, actor: { type: "user", id: "u2" }, socket: "s2" });
    expect(a.session.peerLine(a.session.peers.get("s2")!)).toBe(3);
  });

  it("insertedText leaves out typing that a later unsent change deleted", () => {
    const d = new Y.Doc();
    const t = d.getText("content");
    const ups: Uint8Array[] = [];
    d.on("update", (u: Uint8Array) => ups.push(u));
    t.insert(0, "hello");
    t.delete(3, 2);
    t.insert(3, "p!");
    expect(insertedText(ups)).toBe("help!");
  });

  it("IME: remote changes wait while the person composes", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    const b = new FakeClient(s);
    open(a); open(b);
    a.session.hold(true);
    b.type(0, "remote"); settle(b); a.flush();
    expect(a.session.shown).toBe("");
    a.session.hold(false);
    expect(a.session.shown).toBe("remote");
  });

  it("fast typing with acks that come back at once still sends at most one change per 80 ms (the hub allows 30 ops a second)", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    for (let i = 0; i < 100; i++) { // 100 keys in one second, each ack delivered at once
      a.type(i, "k");
      a.tick(10);
      a.flush();
    }
    a.tick(MERGE_MS); a.flush();
    expect(s.received.length).toBeLessThanOrEqual(13);
    expect(s.text()).toBe("k".repeat(100));
  });

  it("closing the page sends typing still inside the 80 ms window before doc.close", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    a.type(0, "last words");
    a.session.destroy();
    expect(s.text()).toBe("last words");
    expect(a.sent.map((f) => f.op).slice(-2)).toEqual(["doc.update", "doc.close"]);
    expect(takeLeftBehind(DOC)).toBeUndefined(); // sent, so nothing is left behind
  });

  it("leaving while offline keeps the unsent typing, and the next page of the document shows it in the copy box", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    a.type(0, "saved\n"); settle(a);
    expect(a.session.wouldLoseOnLeave()).toBe(false);
    a.drop();
    a.type(6, "typed while the line was down");
    a.tick(MERGE_MS);
    expect(a.session.wouldLoseOnLeave()).toBe(true);
    expect(a.session.destroy()).toBe("typed while the line was down");
    // The person comes back to the document (a new page, a new session).
    const b = new FakeClient(s);
    b.session.carryOver(takeLeftBehind(DOC));
    open(b);
    expect(b.session.notice).toMatchObject({ kind: "left", error: LEFT_WORDS, unsent: "typed while the line was down", lost: true });
    expect(b.session.shown).toBe("saved\n");
    expect(takeLeftBehind(DOC)).toBeUndefined(); // shown once
    settle(b);
    expect(s.text()).toBe("saved\n"); // never sent by itself
  });

  it("leaving keeps the words of a copy box the person did not dismiss, and a stopped session's typing", () => {
    const s = new FakeServer();
    const a = new FakeClient(s);
    open(a);
    s.rejectNext = { reason: "invalid", error: "That change uses another editor's id" };
    a.type(0, "refused words");
    a.tick(MERGE_MS);
    a.flush(); a.flush();
    expect(a.session.notice?.unsent).toBe("refused words");
    a.drop(DOC_SOCKETS_CLOSE); // stopped: another tab took over
    expect(a.session.edit("x" + a.session.shown, 200_000)).toBe(false); // read only now: joins the copy box
    expect(a.session.destroy()).toBe("refused wordsx");
    const b = new FakeClient(s);
    b.session.carryOver(takeLeftBehind(DOC));
    expect(b.session.notice?.unsent).toBe("refused wordsx");
  });
});

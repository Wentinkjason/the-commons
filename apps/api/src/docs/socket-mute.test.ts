// What: PHASE3-SPEC D2's "muted member's update rejected", and the build brief's "a muted member can open and read and
// cannot write", on real sockets. A person's mute (M2a, M2b) is not built yet: assertCan has one line waiting for it
// (core/access.ts: "a muted person fails every verb"). This file stands that line in with vi.mock, so assertCan refuses
// every verb for the people in `muted` with M2b's words, and checks that D2 asks assertCan for each update at the moment
// it arrives (inside the store's write) and for nothing a reader needs.
// Why: muting is a flag, not a removal, so a muted member keeps the room and the doc; only the write verb stops them,
// and it must stop them mid-session, not at the next open.
// How to tell it works: `npm test -w apps/api` (real sockets on port 0, in-memory PGlite).
// What makes it stale: M2b (then the mute is real: replace the mock with a sanction made through the API, and delete it).
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { SESSION_COOKIE, type Doc } from "@commons/shared";
import { HttpError } from "../errors.js";

const muted = new Set<string>();
vi.mock("../core/access.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../core/access.js")>();
  return {
    ...real,
    assertCan: async (...args: Parameters<typeof real.assertCan>) => {
      const [, member] = args;
      if (member.memberType === "user" && muted.has(member.memberId)) throw new HttpError(403, real.MUTED);
      return real.assertCan(...args);
    },
  };
});

const { buildApp } = await import("../app.js");
const { testDb } = await import("../testing/db.js");
const { person, roomWith } = await import("../testing/people.js");
const { MUTED } = await import("../core/access.js");

let app: ReturnType<typeof buildApp>;
let close: () => Promise<void>;
let port: number;
beforeAll(async () => {
  const t = await testDb();
  close = t.close;
  app = buildApp({ db: t.db, docSweepMs: 0 });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

function sock(sid: string): Promise<{ ws: WebSocket; next: (p: (m: any) => boolean) => Promise<any>; received: any[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: `${SESSION_COOKIE}=${sid}` } });
    const received: any[] = [];
    const waiters: { p: (m: any) => boolean; r: (m: any) => void }[] = [];
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.p(m)) { waiters.splice(waiters.indexOf(w), 1); w.r(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      ws, received,
      next: (p) => {
        const hit = received.find(p);
        return hit ? Promise.resolve(hit) : new Promise((r, j) => {
          waiters.push({ p, r });
          setTimeout(() => j(new Error("timed out waiting for ws message")), 5000);
        });
      },
    }));
  });
}

describe("D2 and a muted member", () => {
  it("a muted member can open and read and cannot write; their update is rejected with no row", async () => {
    const o = await person(app, "Owner");
    const m = await person(app, "Muted Member");
    const roomId = await roomWith(o, [m], "muted room");
    const made = await o.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "notes", text: "hello" });
    const doc = made.json() as Doc;
    const so = await sock(o.sid);
    const sm = await sock(m.sid);
    so.ws.send(JSON.stringify({ op: "doc.open", docId: doc.id }));
    await so.next((x) => x.op === "doc.state");
    // Before the mute: the member's open says they may edit.
    sm.ws.send(JSON.stringify({ op: "doc.open", docId: doc.id }));
    const first = await sm.next((x) => x.op === "doc.state");
    expect(first.canEdit).toBe(true);
    const local = new Y.Doc();
    Y.applyUpdate(local, Buffer.from(first.update, "base64"));
    // Muted mid-session (no event reaches the socket: the next update meets it).
    muted.add(m.id);
    const parts: Uint8Array[] = [];
    local.on("update", (u: Uint8Array) => parts.push(u));
    local.getText("content").insert(5, " from the muted member");
    sm.ws.send(JSON.stringify({ op: "doc.update", docId: doc.id, epoch: first.epoch, update: b64(parts[0]) }));
    expect(await sm.next((x) => x.op === "doc.rejected")).toEqual({ op: "doc.rejected", docId: doc.id, reason: "forbidden", error: MUTED });
    expect((await o.req("GET", `docs/${doc.id}`)).json()).toMatchObject({ text: "hello", version: 1 });
    // They can open again and read; canEdit now says no; the owner's typing reaches them.
    sm.ws.send(JSON.stringify({ op: "doc.open", docId: doc.id }));
    const again = await sm.next((x) => x.op === "doc.state" && x !== first);
    expect(again.canEdit).toBe(false);
    const owner = new Y.Doc();
    Y.applyUpdate(owner, Buffer.from(first.update, "base64"));
    const op: Uint8Array[] = [];
    owner.on("update", (u: Uint8Array) => op.push(u));
    owner.getText("content").insert(5, ", world");
    so.ws.send(JSON.stringify({ op: "doc.update", docId: doc.id, epoch: first.epoch, update: b64(op[0]) }));
    await so.next((x) => x.op === "doc.ack");
    const seen = await sm.next((x) => x.op === "doc.update");
    expect(seen).toMatchObject({ version: 2, by: { type: "user", id: o.id } });
    // Over REST too: 403 with the same words.
    const rest = await m.req("POST", `docs/${doc.id}/updates`, { epoch: 1, update: b64(parts[0]) });
    expect(rest.statusCode).toBe(403);
    expect(rest.json()).toEqual({ error: MUTED });
    // Lifted: the next update lands with no reopen needed beyond the one the rejection asked for.
    muted.delete(m.id);
    const mine = new Y.Doc();
    Y.applyUpdate(mine, Buffer.from(again.update, "base64"));
    Y.applyUpdate(mine, Buffer.from(seen.update, "base64"));
    const mp: Uint8Array[] = [];
    mine.on("update", (u: Uint8Array) => mp.push(u));
    mine.getText("content").insert(0, ">> ");
    sm.ws.send(JSON.stringify({ op: "doc.update", docId: doc.id, epoch: again.epoch, update: b64(mp[0]) }));
    expect((await sm.next((x) => x.op === "doc.ack")).version).toBe(3);
    expect((await o.req("GET", `docs/${doc.id}`)).json().text).toBe(">> hello, world");
    so.ws.close();
    sm.ws.close();
  });
});

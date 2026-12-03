// The mock's docs (api/mock-docs.ts) answer a person as D1b's routes and D2's frames do, and the page's provider
// (live/doc-session.ts) runs against them unchanged.
import { describe, expect, it } from "vitest";
import type { Author, RoomRole } from "@commons/shared";
import { mockDocs } from "./mock-docs";
import { DocSession } from "../live/doc-session";

const me: Author = { type: "user", id: "u1", name: "Avery", isAgent: false };

function setup(role: RoomRole = "member", dm = false) {
  const events: { event: string; roomId: string; data: any }[] = [];
  const rooms: Record<string, { id: string; dm?: boolean; myRole: RoomRole }> = { r1: { id: "r1", myRole: role }, dm1: { id: "dm1", dm: true, myRole: "member" } };
  if (dm) rooms.r1.dm = true;
  const m = mockDocs({
    wait: async () => undefined, requireSession: () => undefined, me: () => me,
    room: (id) => { const r = rooms[id]; if (!r) throw new Error("no"); return r; },
    emit: (event, roomId, data) => events.push({ event, roomId, data }),
  });
  return { m, events, rooms };
}

const sleep = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number; message?: string }) => `${e.status} ${e.message}`);

describe("mock docs (D1b's rules)", () => {
  it("create, list newest first, read; the starters; the kind and title rules; DM and guest refused", async () => {
    const { m, events } = setup();
    const a = await m.api.createDoc("r1", { kind: "markdown", title: "  Plan  " });
    expect(a).toMatchObject({ title: "Plan", kind: "markdown", text: "", version: 1, canEdit: true, lineCount: 0 });
    await sleep(2);
    const b = await m.api.createDoc("r1", { kind: "mermaid", title: "Flow" });
    expect(b.text).toBe("flowchart TD\n  A[Start] --> B[Done]\n");
    expect((await m.api.listDocs("r1")).docs.map((d) => d.title)).toEqual(["Flow", "Plan"]);
    expect(events.filter((e) => e.event === "doc.created").length).toBe(2);
    expect(events.every((e) => !("text" in e.data))).toBe(true);
    expect(await status(m.api.createDoc("r1", { kind: "canvas", title: "x" }))).toBe("400 Canvas docs are not built yet");
    expect(await status(m.api.createDoc("r1", { kind: "nope" as never, title: "x" }))).toBe("400 kind must be markdown, mermaid or chart");
    expect(await status(m.api.createDoc("r1", { kind: "markdown", title: "   " }))).toBe("400 Doc title can't be empty");
    expect(await status(m.api.createDoc("r1", { kind: "markdown", title: "x".repeat(121) }))).toBe("400 Doc titles max out at 120 characters");
    expect(await status(m.api.createDoc("r1", { kind: "markdown", title: "ok", text: "x".repeat(200_001) }))).toBe("400 A doc holds at most 200,000 characters");
    expect(await status(m.api.createDoc("dm1", { kind: "markdown", title: "x" }))).toBe("403 A direct message has no docs");
    expect(await status(m.api.listDocs("nowhere"))).toBe("404 Room not found");
    expect(await status(m.api.getDoc("nope"))).toBe("404 Doc not found");
    const g = setup("guest");
    expect(await status(g.m.api.createDoc("r1", { kind: "markdown", title: "x" }))).toBe("403 You can't change boards or docs in this room");
  });

  it("PUT text checks the version; rename and the agents' switch; archive and restore", async () => {
    const { m, events } = setup();
    const d = await m.api.createDoc("r1", { kind: "markdown", title: "Plan" });
    const put = await m.api.putDocText(d.id, { text: "one\ntwo\n", baseVersion: 1 });
    expect(put).toMatchObject({ version: 2, lineCount: 2 });
    expect(await status(m.api.putDocText(d.id, { text: "x", baseVersion: 1 }))).toBe("409 The doc changed since version 1, read it again");
    expect((await m.api.getDoc(d.id, { startLine: 2, endLine: 2 })).text).toBe("two\n");
    const renamed = await m.api.updateDoc(d.id, { title: "Better plan" });
    expect(renamed).toMatchObject({ title: "Better plan", version: 2 });
    expect(events.at(-1)).toMatchObject({ event: "doc.updated", data: { title: "Better plan" } });
    expect(await status(m.api.updateDoc(d.id, { agentsWrite: false }))).toBe("403 Only the room owner or a mod can turn agents' writes on or off");
    expect(await status(m.api.updateDoc(d.id, {}))).toBe("400 Nothing to update (title, agentsWrite)");
    await m.api.deleteDoc(d.id);
    expect(events.at(-1)).toMatchObject({ event: "doc.deleted", data: { id: d.id } });
    expect((await m.api.listDocs("r1")).docs).toEqual([]);
    expect(await status(m.api.getDoc(d.id))).toBe("404 Doc not found");
    const back = await m.api.restoreDoc(d.id);
    expect(back.title).toBe("Better plan");
    expect(events.at(-1)).toMatchObject({ event: "doc.created" });
    const owner = setup("owner");
    const o = await owner.m.api.createDoc("r1", { kind: "markdown", title: "x" });
    expect((await owner.m.api.updateDoc(o.id, { agentsWrite: false })).agentsWrite).toBe(false);
  });
});

describe("mock docs (D2's frames) under the page's provider", () => {
  function session(m: ReturnType<typeof setup>["m"], docId: string, texts: string[]) {
    const s: DocSession = new DocSession({
      docId, send: (f) => m.sendOp(f as never), isLive: () => true,
      fetchState: async (_u, sv) => m.api.docState(docId, sv), postUpdate: (epoch, u) => m.api.postDocUpdate(docId, { epoch, update: btoa(String.fromCharCode(...u)) }),
      onChange: () => undefined, onText: (t) => texts.push(t),
    });
    m.onOp("doc.", (f) => s.handle(f));
    return s;
  }

  it("opens, types, is acked and the stored text follows; a guest's typing is refused and told why", async () => {
    const { m } = setup();
    const d = await m.api.createDoc("r1", { kind: "markdown", title: "Plan", text: "start\n" });
    const texts: string[] = [];
    const s = session(m, d.id, texts);
    s.start();
    await sleep(20);
    expect(s.phase).toBe("open");
    expect(s.shown).toBe("start\n");
    expect(s.edit("start\nmore", 200_000)).toBe(true);
    await sleep(150);
    expect(s.hasUnsent()).toBe(false);
    expect((await m.api.getDoc(d.id)).text).toBe("start\nmore");
    // A PUT (as an agent's REST write would) reaches the open editor live.
    await m.api.putDocText(d.id, { text: "start\nmore\nfrom REST", baseVersion: (await m.api.getDoc(d.id)).version });
    await sleep(20);
    expect(s.shown).toBe("start\nmore\nfrom REST");
    // Archive while open: the editor is told.
    await m.api.deleteDoc(d.id);
    await sleep(20);
    expect(s.stop).toEqual({ kind: "closed", reason: "deleted" });
  });

  it("a guest opens to read (canEdit false); an update from one is refused forbidden", async () => {
    const { m, rooms } = setup();
    const d = await m.api.createDoc("r1", { kind: "markdown", title: "Plan" });
    rooms.r1.myRole = "guest";
    const s = session(m, d.id, []);
    s.start();
    await sleep(20);
    expect(s.canEdit).toBe(false);
    expect(s.edit("x", 100)).toBe(false);
    const heard: any[] = [];
    m.onOp("doc.", (f) => heard.push(f));
    m.sendOp({ op: "doc.update", docId: d.id, epoch: 1, update: "AAA=" });
    await sleep(20);
    expect(heard.find((f) => f.op === "doc.rejected")).toMatchObject({ reason: "forbidden", error: "You can't change boards or docs in this room" });
  });
});

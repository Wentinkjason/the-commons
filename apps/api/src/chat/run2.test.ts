// What: chat against test crew run 2 (docs/testlab/2026-12-02-run2.json): the bare character and its VS16 form are
// one reaction (bug 13), "." and ".." are refused as reaction names (bug 14), and message.deleted's data is the
// tombstone GET returns, which a client puts in place of its copy (bug 17).
// Why: one person held two heart chips and two people's hearts split into two tallies; a "." or ".." chip could
// never be toggled from a browser (fetch resolves dot segments); a client merging message.deleted into an edited
// copy kept an editedAt that GET never shows.
// How to tell it works: every test passes on in-memory PGlite (no ports). Stale when: reactions get a cleanup
// migration to one spelling (then the legacy-row case can go), the emoji travels outside the URL path, or
// message.deleted's data changes shape.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { and, eq } from "drizzle-orm";
import { SESSION_COOKIE, type CreatedAgentKey, type MessageView, type Reaction } from "@commons/shared";
import { buildApp } from "../app.js";
import { reactions } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { canonEmoji, validEmoji } from "./reactions.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const events: BusEvent[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus });
  bus.subscribe((ev) => void events.push(ev));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const seg = (e: string) => encodeURIComponent(e);
const HEART = "❤️";
const BARE_HEART = "❤";

async function scene() {
  const a = await person(app);
  const b = await person(app);
  const roomId = await roomWith(a, [b]);
  const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "solo" })).json() as MessageView;
  const chips = () => a.req("GET", `rooms/${roomId}/messages`).then((r) => (r.json().messages[0] as MessageView).reactions);
  return { a, b, roomId, m, chips };
}

describe("bug 13: one reaction per emoji, whichever spelling arrives", () => {
  it("canonEmoji: the fully-qualified form for emoji missing VS16; everything else unchanged", () => {
    expect(canonEmoji(BARE_HEART)).toBe(HEART);
    expect(canonEmoji(HEART)).toBe(HEART);
    expect(canonEmoji("☺")).toBe("☺️");
    expect(canonEmoji("©")).toBe("©️");
    expect(canonEmoji("1⃣")).toBe("1️⃣");
    expect(canonEmoji(`${BARE_HEART}${BARE_HEART}`)).toBe(`${HEART}${HEART}`);
    for (const same of ["\u{1F44D}", "\u{1F44D}\u{1F3FD}", "☝\u{1F3FD}", "+1", "-1", "ok", "1", "a©", "..."]) {
      expect(canonEmoji(same), JSON.stringify(same)).toBe(same);
    }
  });

  // Outside review 2026-12-02 (OMNI_REVIEW C1): canonEmoji rebuilt the rest of the string once per character, before
  // any length check, so one MCP `react` carrying ~30,000 copyright signs stalled the event loop. Past 64 code units
  // (validEmoji's own cap) nothing is canonicalised: the input comes back as it is, at once, and an add is refused.
  it("canonEmoji: an over-long input comes back unchanged without the per-character work, and is not a valid emoji", () => {
    const c = String.fromCodePoint(0xa9);
    const long = c.repeat(30_000);
    const t0 = performance.now();
    expect(canonEmoji(long)).toBe(long);
    expect(performance.now() - t0).toBeLessThan(50);
    expect(validEmoji(canonEmoji(long))).toBe(false);
    expect(canonEmoji(c.repeat(65))).toBe(c.repeat(65));
    expect(canonEmoji(c.repeat(8))).toBe(`${c}${String.fromCodePoint(0xfe0f)}`.repeat(8));
  });

  it("one person: the bare heart after the VS16 heart is the same chip, and either spelling removes it", async () => {
    const { a, m, chips } = await scene();
    expect((await a.req("PUT", `messages/${m.id}/reactions/${seg(HEART)}`)).json()).toEqual([{ emoji: HEART, count: 1, mine: true }]);
    const again = await a.req("PUT", `messages/${m.id}/reactions/${seg(BARE_HEART)}`);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual([{ emoji: HEART, count: 1, mine: true }]);
    expect((await a.req("DELETE", `messages/${m.id}/reactions/${seg(BARE_HEART)}`)).json()).toEqual([]);
    expect(await chips()).toEqual([]);
  });

  it("two people sending the two spellings make one chip of 2; same for U+263A, keycap 1 and U+00A9", async () => {
    const { a, b, m, chips } = await scene();
    for (const [bare, full] of [[BARE_HEART, HEART], ["☺", "☺️"], ["1⃣", "1️⃣"], ["©", "©️"]]) {
      expect((await a.req("PUT", `messages/${m.id}/reactions/${seg(bare)}`)).statusCode).toBe(200);
      expect((await b.req("PUT", `messages/${m.id}/reactions/${seg(full)}`)).statusCode).toBe(200);
    }
    const got = (await chips()) as Reaction[];
    expect(got).toEqual([
      { emoji: HEART, count: 2, mine: true },
      { emoji: "☺️", count: 2, mine: true },
      { emoji: "1️⃣", count: 2, mine: true },
      { emoji: "©️", count: 2, mine: true },
    ]);
    const stored = await db.select().from(reactions).where(eq(reactions.messageId, m.id));
    expect(new Set(stored.map((r) => r.emoji))).toEqual(new Set([HEART, "☺️", "1️⃣", "©️"]));
    // The live event names the stored spelling.
    const added = events.filter((e) => e.event === "reaction.added" && (e.data as { messageId: string }).messageId === m.id);
    expect(added.map((e) => (e.data as { emoji: string }).emoji)).not.toContain(BARE_HEART);
  });

  it("rows stored under either spelling before this rule show as one chip and are removed by either spelling", async () => {
    const { a, b, m, chips } = await scene();
    // What the old rule let a person store: both spellings for a, the bare one for b.
    await db.insert(reactions).values([
      { messageId: m.id, memberType: "user", memberId: a.id, emoji: BARE_HEART },
      { messageId: m.id, memberType: "user", memberId: a.id, emoji: HEART },
      { messageId: m.id, memberType: "user", memberId: b.id, emoji: BARE_HEART },
    ]);
    expect(await chips()).toEqual([{ emoji: HEART, count: 2, mine: true }]);
    expect((await a.req("DELETE", `messages/${m.id}/reactions/${seg(HEART)}`)).json()).toEqual([{ emoji: HEART, count: 1, mine: false }]);
    const mine = await db.select().from(reactions).where(and(eq(reactions.messageId, m.id), eq(reactions.memberId, a.id)));
    expect(mine).toEqual([]);
    expect((await b.req("DELETE", `messages/${m.id}/reactions/${seg(HEART)}`)).json()).toEqual([]);
    expect(await chips()).toEqual([]);
  });
});

describe("bugs 13 and 14 for an agent's key", () => {
  it("an agent's bare heart is stored as the VS16 heart and joins a person's chip; \".\" is refused", async () => {
    const o = await person(app);
    const p = await person(app);
    const roomId = await roomWith(o, [p]);
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const { agent, key } = (await p.req("POST", "agents", { name: `Heart Bot ${Date.now()}` })).json() as CreatedAgentKey;
    expect((await p.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
    const m = (await o.req("POST", `rooms/${roomId}/messages`, { body: "hearts" })).json() as MessageView;
    expect((await o.req("PUT", `messages/${m.id}/reactions/${seg(HEART)}`)).statusCode).toBe(200);
    const auth = { authorization: `Bearer ${key}` };
    const put = await app.inject({ method: "PUT", url: `/api/v1/messages/${m.id}/reactions/${seg(BARE_HEART)}`, headers: auth });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json()).toEqual([{ emoji: HEART, count: 2, mine: true }]);
    const dot = await app.inject({ method: "PUT", url: `/api/v1/messages/${m.id}/reactions/%2E`, headers: auth });
    expect(dot.statusCode).toBe(400);
    const off = await app.inject({ method: "DELETE", url: `/api/v1/messages/${m.id}/reactions/${seg(HEART)}`, headers: auth });
    expect(off.json()).toEqual([{ emoji: HEART, count: 1, mine: false }]);
  });
});

describe("bug 14: \".\" and \"..\" are not reaction names", () => {
  it("PUT is 400 for both, raw and percent-encoded; nothing is stored", async () => {
    const { a, m, chips } = await scene();
    expect(validEmoji("..")).toBe(false);
    expect(validEmoji(".")).toBe(false);
    for (const name of [".", "%2E"]) {
      const res = await a.req("PUT", `messages/${m.id}/reactions/${name}`);
      expect(res.statusCode, name).toBe(400);
      expect(res.json()).toEqual({ error: "Not a valid emoji" });
    }
    // inject, like fetch, resolves ".." (and %2E%2E) before sending, so those go over a real socket, as the crew's
    // node http.request did.
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as AddressInfo).port;
    for (const name of ["..", "%2E%2E", ".%2E"]) {
      const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          { host: "127.0.0.1", port, method: "PUT", path: `/api/v1/messages/${m.id}/reactions/${name}`, headers: { "x-commons": "1", cookie: `${SESSION_COOKIE}=${a.sid}` } },
          (r) => {
            let body = "";
            r.on("data", (d) => (body += d));
            r.on("end", () => resolve({ status: r.statusCode!, body }));
          },
        );
        req.on("error", reject);
        req.end();
      });
      expect(res.status, name).toBe(400);
      expect(JSON.parse(res.body)).toEqual({ error: "Not a valid emoji" });
    }
    expect(await chips()).toEqual([]);
    // Other dots are text like any shortcode.
    expect((await a.req("PUT", `messages/${m.id}/reactions/...`)).statusCode).toBe(200);
  });
});

describe("bug 17: message.deleted carries the tombstone GET returns", () => {
  it("edited then deleted: the event data equals GET's row (no editedAt), so replacing the copy is right", async () => {
    const { a, roomId } = await scene();
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "edit then delete" })).json() as MessageView;
    expect((await a.req("PATCH", `messages/${m.id}`, { body: "edited" })).statusCode).toBe(200);
    expect((await a.req("DELETE", `messages/${m.id}`)).statusCode).toBe(204);
    const ofM = (name: string) => events.filter((e) => e.event === name && (e.data as MessageView).id === m.id).map((e) => e.data as MessageView);
    const [edited] = ofM("message.edited");
    const [deleted] = ofM("message.deleted");
    expect(edited.editedAt).toBeDefined();
    const page = (await a.req("GET", `rooms/${roomId}/messages?limit=1`)).json();
    const tombstone = page.messages[0] as MessageView;
    expect(deleted).toEqual(tombstone);
    expect("editedAt" in deleted).toBe(false);
    // The spec's rule for clients: on message.deleted, replace (a merge would keep the edit's editedAt).
    const merged = { ...edited, ...deleted };
    expect(merged).not.toEqual(tombstone);
  });
});

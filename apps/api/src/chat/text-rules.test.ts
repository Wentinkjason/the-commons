// What: the message-text rules against the test crew's run-1 repros: an emoji straddling the 140-unit excerpt cut
// (bug 5), one length rule with one number and one error shape (bug 16), invisible-only messages and reactions
// (bug 17), and a same-text edit (bug 18).
// Why: on the 2026-12-01 throwaway (docs/testlab/2026-12-01-run1.json) these answered 500 and lost the message, gave
// two limits in two wordings, accepted blank bubbles and blank reaction chips, and marked unchanged messages edited.
// Works when: every test passes on in-memory PGlite (one ephemeral port for the websocket checks).
// Stale when: the excerpt length, MAX_BODY or the composer's counting rule changes, or edits start re-sending mentions.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { SESSION_COOKIE, type MessageView } from "@commons/shared";
import { buildApp } from "../app.js";
import { auditLog, notifications } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { excerptOf } from "../notifications/service.js";
import { cutText, isBlankText } from "../core/text.js";
import { validEmoji } from "./reactions.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let wsUrl: string;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.listen({ port: 0, host: "127.0.0.1" });
  wsUrl = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const wellFormed = (s: string) => !/\p{Cs}/u.test(s);

/** A subscribed socket that collects every frame. */
async function listen(p: Person, roomId: string): Promise<{ frames: any[]; close: () => void }> {
  const ws = new WebSocket(wsUrl, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
  const frames: any[] = [];
  await new Promise<void>((resolve, reject) => {
    ws.on("error", reject);
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      frames.push(m);
      if (m.op === "subscribed") resolve();
    });
    ws.on("open", () => ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] })));
  });
  return { frames, close: () => ws.close() };
}

describe("bug 5: an emoji across the 140-unit excerpt cut", () => {
  it("excerptOf never splits a character and stays within 140 units", () => {
    for (let pad = 130; pad <= 141; pad++) {
      for (const emoji of ["😀", "👍🏽", "🇺🇸", "👨‍👩‍👧", "𠀀"]) {
        const body = "x".repeat(pad) + emoji + " tail tail tail";
        const ex = excerptOf(body);
        expect(wellFormed(ex), `${pad} ${emoji}`).toBe(true);
        expect(ex.length).toBeLessThanOrEqual(140);
        expect(ex.endsWith("…")).toBe(true);
        // Either the whole emoji is in, or none of it.
        const kept = ex.slice(pad, -1);
        expect(kept === "" || kept.startsWith(emoji), `${pad} ${emoji}`).toBe(true);
      }
    }
    expect(excerptOf("short")).toBe("short");
    expect(excerptOf("y".repeat(140))).toBe("y".repeat(140));
    expect(excerptOf("y".repeat(141))).toBe(`${"y".repeat(139)}…`);
    expect(cutText("ab😀", 3)).toBe("ab…");
  });

  it("a mention whose body puts an emoji's halves at units 138/139 is 201, delivered, and its bell row is well-formed", async () => {
    const a = await person(app, "Cut Author");
    const b = await person(app, "Cut Reader");
    const roomId = await roomWith(a, [b]);
    const head = "@Cut Reader ";
    const body = head + "x".repeat(138 - head.length) + "😀" + " tail tail tail";
    expect(body.charCodeAt(138)).toBe(0xd83d);
    const sb = await listen(b, roomId);
    try {
      const res = await a.req("POST", `rooms/${roomId}/messages`, { body });
      expect(res.statusCode).toBe(201);
      const list = (await b.req("GET", "notifications")).json();
      expect(list.notifications).toHaveLength(1);
      const excerpt = list.notifications[0].excerpt as string;
      expect(wellFormed(excerpt)).toBe(true);
      expect(excerpt).toBe(`${body.slice(0, 138)}…`);
      const [row] = await db.select().from(notifications).where(eq(notifications.userId, b.id));
      expect(wellFormed((row.payload as { excerpt: string }).excerpt)).toBe(true);
      await new Promise((r) => setTimeout(r, 100));
      expect(sb.frames.some((f) => f.event === "message.created" && f.data.id === res.json().id)).toBe(true);
    } finally {
      sb.close();
    }
  });

  it("read path: an edit into that body gives a whole-character excerpt; the lone-surrogate shortcut is a 400, not a 500", async () => {
    const a = await person(app, "Edit Author");
    const b = await person(app, "Edit Reader");
    const roomId = await roomWith(a, [b]);
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "@Edit Reader short" })).json() as MessageView;
    const body = "@Edit Reader " + "x".repeat(138 - 13) + "😀 tail tail tail";
    expect((await a.req("PATCH", `messages/${m.id}`, { body })).statusCode).toBe(200);
    const excerpt = (await b.req("GET", "notifications")).json().notifications[0].excerpt as string;
    expect(wellFormed(excerpt)).toBe(true);
    expect(excerpt.endsWith("x…")).toBe(true);
    const lone = await a.req("POST", `rooms/${roomId}/messages`, { body: "@Edit Reader a\ud83db" });
    expect(lone.statusCode).toBe(400);
  });
});

describe("bug 16: one length rule (trimmed, 4000 UTF-16 units, the composer's count), one wording, { error }", () => {
  it("POST and PATCH answer the same number and wording whatever the raw length", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const ok = (await a.req("POST", `rooms/${roomId}/messages`, { body: "start" })).json() as MessageView;
    const tooLong = { error: "Messages max out at 4000 characters" };
    for (const body of ["z".repeat(4001), "z".repeat(4200), "z".repeat(4201), "z".repeat(20_000), "😀".repeat(2001)]) {
      for (const res of [
        await a.req("POST", `rooms/${roomId}/messages`, { body }),
        await a.req("PATCH", `messages/${ok.id}`, { body }),
      ]) {
        expect(res.statusCode, `${body.length}`).toBe(400);
        expect(res.json()).toEqual(tooLong);
      }
    }
    // Padding doesn't count: 201 spaces + 4000 chars trims to exactly 4000.
    for (const body of [" ".repeat(201) + "y".repeat(4000), "\n".repeat(300) + "y".repeat(4000) + " ".repeat(300), "😀".repeat(2000)]) {
      expect((await a.req("POST", `rooms/${roomId}/messages`, { body })).statusCode).toBe(201);
    }
    const empty = await a.req("POST", `rooms/${roomId}/messages`, { body: "" });
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toEqual({ error: "Message is empty" });
  });
});

describe("bug 17: invisible-only text is empty, like whitespace-only", () => {
  const invisible = ["​", "⁠", "ㅤ", "⠀", "­", "﻿", "​ ‌‍", "\u0001", "‮", "️", "\u{E0020}"];

  it("isBlankText and validEmoji", () => {
    for (const s of invisible) expect(isBlankText(s), JSON.stringify(s)).toBe(true);
    for (const s of ["a", "😀", "​a", "é", "👨‍👩‍👧"]) expect(isBlankText(s), s).toBe(false);
    for (const e of ["👍", "+1", "👍🏽", "🇺🇸", "👨‍👩‍👧", "1️⃣", "🏴󠁧󠁢󠁳󠁣󠁴󠁿", "❤️", "ok"]) expect(validEmoji(e), e).toBe(true);
    for (const e of [...invisible, " ", "a b", "‍", "+1​", "x\u0007"]) expect(validEmoji(e), JSON.stringify(e)).toBe(false);
  });

  it("POST and PATCH refuse an invisible-only body; PUT refuses invisible or control reactions", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "visible" })).json() as MessageView;
    for (const body of invisible) {
      const post = await a.req("POST", `rooms/${roomId}/messages`, { body });
      expect(post.statusCode, JSON.stringify(body)).toBe(400);
      expect(post.json()).toEqual({ error: "Message is empty" });
      expect((await a.req("PATCH", `messages/${m.id}`, { body })).json()).toEqual({ error: "Message is empty (delete it instead)" });
    }
    for (const seg of ["%E2%80%8B", "%01", "%E3%85%A4", "%E2%A0%80", "%20"]) {
      const res = await a.req("PUT", `messages/${m.id}/reactions/${seg}`);
      expect(res.statusCode, seg).toBe(400);
      expect(res.json()).toEqual({ error: "Not a valid emoji" });
    }
    expect((await a.req("PUT", `messages/${m.id}/reactions/${encodeURIComponent("👨‍👩‍👧")}`)).statusCode).toBe(200);
    expect((await a.req("GET", `rooms/${roomId}/messages`)).json().messages).toHaveLength(1);
  });
});

describe("bug 18: a PATCH with the same text changes nothing", () => {
  it("no editedAt, no audit row, no message.edited; a real edit still does all three", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "same text" })).json() as MessageView;
    const sb = await listen(b, roomId);
    try {
      for (const body of ["same text", "  same text  "]) {
        const res = await a.req("PATCH", `messages/${m.id}`, { body });
        expect(res.statusCode).toBe(200);
        expect(res.json().editedAt).toBeUndefined();
        expect(res.json()).toMatchObject({ id: m.id, body: "same text", reactions: [] });
      }
      const edits = () => db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.action, "message.edit")));
      expect(await edits()).toHaveLength(0);
      const page = (await a.req("GET", `rooms/${roomId}/messages`)).json();
      expect(page.messages[0].editedAt).toBeUndefined();

      const real = await a.req("PATCH", `messages/${m.id}`, { body: "new text" });
      expect(real.json().editedAt).toBeDefined();
      await new Promise((r) => setTimeout(r, 150));
      const edited = sb.frames.filter((f) => f.event === "message.edited");
      expect(edited.map((f) => f.data.body)).toEqual(["new text"]);
      expect(await edits()).toHaveLength(1);
    } finally {
      sb.close();
    }
  });
});

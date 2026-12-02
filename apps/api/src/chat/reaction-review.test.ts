// What: the review of test-crew run 1's text rules (chat/reactions.ts validEmoji, core/text.ts isBlankText): a reaction
// stored under the old rule can still be removed by its owner, emoji "glue" (ZWJ, VS15/VS16, tag characters) is only
// accepted inside a real emoji sequence, and the Arabic/Syriac/Kaithi signs that are format characters but do draw
// (Prepended_Concatenation_Mark) are text, not blank.
// Why: the 2026-12-01 review found setReaction validated the emoji on DELETE too, so a U+200B or U+0001 chip stored
// before the fix could never be taken back; validEmoji stripped glue anywhere and checked the rest, so one person
// could put seven identical thumbs-up chips on a message; and isBlankText counted all of \p{Cf} as invisible, so a
// message of only U+06DD (end of ayah) was "Message is empty".
// Works when: every test here passes (in-memory PGlite, no ports).
// Stale when: Unicode adds RGI emoji Node's regex engine doesn't know yet (then a new emoji with glue is refused until
// Node updates), the web picker starts offering non-RGI sequences, or reactions get a cleanup migration (then the
// legacy-row case can go).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SESSION_COOKIE, type MessageView } from "@commons/shared";
import { buildApp } from "../app.js";
import { reactions } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { isBlankText } from "../core/text.js";
import { validEmoji } from "./reactions.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const THUMBS = "\u{1F44D}";
const seg = (e: string) => encodeURIComponent(e);

describe("a reaction stored under the old rule can still be removed by its owner", () => {
  it("U+200B and U+0001 chips: DELETE is 200 and the chip is gone; adding them is still refused", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "react to me" })).json() as MessageView;
    const legacy = [`${THUMBS}​`, "​", "\u0001"];
    // What the old validEmoji let a PUT store (bug 17's repro), written straight to the table.
    for (const emoji of legacy) await db.insert(reactions).values({ messageId: m.id, memberType: "user", memberId: a.id, emoji });
    const chips = () => a.req("GET", `rooms/${roomId}/messages`).then((r) => (r.json().messages[0] as MessageView).reactions);
    expect((await chips()).map((r) => r.emoji)).toEqual(legacy);

    // Someone else's DELETE removes nothing of a's.
    expect((await b.req("DELETE", `messages/${m.id}/reactions/${seg(legacy[0])}`)).statusCode).toBe(200);
    expect(await chips()).toHaveLength(3);

    for (const emoji of legacy) {
      const res = await a.req("DELETE", `messages/${m.id}/reactions/${seg(emoji)}`);
      expect(res.statusCode, JSON.stringify(emoji)).toBe(200);
      expect(res.json().map((r: { emoji: string }) => r.emoji)).not.toContain(emoji);
    }
    expect(await chips()).toEqual([]);
    for (const emoji of legacy) {
      const res = await a.req("PUT", `messages/${m.id}/reactions/${seg(emoji)}`);
      expect(res.statusCode, JSON.stringify(emoji)).toBe(400);
      expect(res.json()).toEqual({ error: "Not a valid emoji" });
    }
    // Removing a reaction that was never there is still a quiet 200.
    expect((await a.req("DELETE", `messages/${m.id}/reactions/${seg(THUMBS)}`)).statusCode).toBe(200);
  });
});

describe("emoji glue is accepted only inside a real emoji sequence", () => {
  const lookAlikes = [
    `${THUMBS}‍`, // trailing ZWJ
    `${THUMBS}️`, // VS16 on an emoji that is already emoji-presentation
    `${THUMBS}︎️`,
    `${THUMBS}\u{E0061}`, // a stray tag character
    `‍${THUMBS}`, // leading ZWJ
    `${THUMBS}‍‍‍`,
    `${THUMBS}\u{E0061}\u{E0062}`,
    `${THUMBS}︎`,
    "a\u{E0061}",
    "a‍b",
    "+1️",
  ];

  it("validEmoji: look-alike spellings are refused, real sequences and shortcodes still pass", () => {
    for (const e of lookAlikes) expect(validEmoji(e), JSON.stringify(e)).toBe(false);
    const real = [
      THUMBS, "+1", "ok", "\u{1F44D}\u{1F3FD}", "\u{1F1FA}\u{1F1F8}",
      "\u{1F468}‍\u{1F469}‍\u{1F467}", // family (ZWJ)
      "1️⃣", // keycap (VS16)
      "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}", // Scotland (tags)
      "❤️", // red heart (VS16)
      "\u{1F469}‍\u{1F4BB}", // woman technologist
      "\u{1F3F3}️‍\u{1F308}", // rainbow flag
      "\u{1F44D}❤️", // two emoji in one reaction, as before
      "❤", // text-style heart with no glue, as before
      "\u{1F44D}\u{1F44E}",
    ];
    for (const e of real) expect(validEmoji(e), JSON.stringify(e)).toBe(true);
    // What the web app's quick-reaction row sends (components/RoomView.tsx QUICK_REACTIONS).
    for (const e of ["\u{1F44D}", "❤️", "\u{1F602}", "\u{1F389}", "\u{1F527}", "\u{1F440}"]) expect(validEmoji(e), e).toBe(true);
  });

  it("PUT: only the plain thumbs-up makes a chip; every glued spelling is 400", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "one chip" })).json() as MessageView;
    expect((await a.req("PUT", `messages/${m.id}/reactions/${seg(THUMBS)}`)).statusCode).toBe(200);
    for (const e of lookAlikes.slice(0, 8)) {
      const res = await a.req("PUT", `messages/${m.id}/reactions/${seg(e)}`);
      expect(res.statusCode, JSON.stringify(e)).toBe(400);
    }
    const msg = (await a.req("GET", `rooms/${roomId}/messages`)).json().messages[0] as MessageView;
    expect(msg.reactions).toEqual([{ emoji: THUMBS, count: 1, mine: true }]);
  });
});

describe("format characters that draw are text, not blank", () => {
  // Prepended_Concatenation_Mark: Arabic number/year/page/footnote signs, end of ayah, Syriac abbreviation mark,
  // Arabic pound/piastre marks above, Kaithi number signs.
  const drawn = ["؀", "؁", "؂", "؃", "؄", "؅", "۝", "܏", "࢐", "࢑", "࣢", "\u{110BD}", "\u{110CD}"];

  it("isBlankText is false for each; truly invisible format characters are still blank", () => {
    for (const s of drawn) expect(isBlankText(s), s.codePointAt(0)!.toString(16)).toBe(false);
    for (const s of ["​", "‎", "⁠", "﻿", "‮", "­", "؜"]) expect(isBlankText(s), JSON.stringify(s)).toBe(true);
  });

  it("a message of only U+06DD posts (201), and U+06DD is a valid reaction", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const res = await app.inject({
      method: "POST", url: `/api/v1/rooms/${roomId}/messages`, headers: { "x-commons": "1" },
      cookies: { [SESSION_COOKIE]: a.sid }, payload: { body: "۝" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().body).toBe("۝");
    expect(validEmoji("۝")).toBe(true);
  });
});

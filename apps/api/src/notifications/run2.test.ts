// What: the bell after the reader leaves the room, against test crew run 2 bug 3 (docs/testlab/2026-12-02-run2.json):
// text the author edited out of a mention must not come back in the closed notification.
// Why: the closed view fell back to the excerpt stored when the mention arrived whenever the message still existed,
// so "@Blake Reader the alarm code is 4417", edited to "(removed)", reappeared in B's bell once B left.
// How to tell it works: passes on in-memory PGlite. Stale when: notifications gain kinds other than mention, or the
// closed view starts showing anything from the message.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NotificationView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";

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

let n = 0;

describe("bug 3: a closed notification never shows text edited away", () => {
  it("edited before the reader left: no excerpt; a later edit changes nothing; the room can't be opened", async () => {
    const reader = `Blake Reader ${++n}`;
    const a = await person(app);
    const b = await person(app, reader);
    const roomId = await roomWith(a, [b], "Repro Room");
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: `@${reader} the alarm code is 4417` })).json();
    expect((await a.req("PATCH", `messages/${m.id}`, { body: `@${reader} (removed)` })).statusCode).toBe(200);
    const open = (await b.req("GET", "notifications")).json().notifications as NotificationView[];
    expect(open[0].excerpt).toBe(`@${reader} (removed)`);
    expect((await b.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);

    const closed = (await b.req("GET", "notifications")).json().notifications as NotificationView[];
    expect(closed).toHaveLength(1);
    expect(closed[0].roomId).toBeUndefined();
    expect(closed[0].excerpt).toBeUndefined();
    expect(JSON.stringify(closed)).not.toContain("4417");

    expect((await a.req("PATCH", `messages/${m.id}`, { body: `@${reader} something new` })).statusCode).toBe(200);
    const later = (await b.req("GET", "notifications")).json().notifications as NotificationView[];
    expect(later[0].excerpt).toBeUndefined();
    expect(JSON.stringify(later)).not.toContain("something new");
  });

  it("edited after the reader left: the old excerpt goes, and the new text is not shown either", async () => {
    const reader = `Casey Reader ${++n}`;
    const a = await person(app);
    const b = await person(app, reader);
    const roomId = await roomWith(a, [b]);
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: `@${reader} first words` })).json();
    expect((await b.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    // Unedited: the excerpt B was shown when it arrived stays (the S5 rule, unchanged).
    expect(((await b.req("GET", "notifications")).json().notifications as NotificationView[])[0].excerpt).toBe(`@${reader} first words`);
    expect((await a.req("PATCH", `messages/${m.id}`, { body: `@${reader} retracted` })).statusCode).toBe(200);
    const after = ((await b.req("GET", "notifications")).json().notifications as NotificationView[])[0];
    expect(after.excerpt).toBeUndefined();
  });
});

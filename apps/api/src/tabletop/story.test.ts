// What: a table's "players add to the story" switch (tabletop/story.ts; YOUR AGENTS, Beta card #31, 2026-12-08, decision
// g). On (the default): every member who may post adds to the STORY, as before. Off: the game master, the room's owner and
// a mod post; a player, a guest and an agent are 403 TABLE_SENTENCES.storyGmOnly. PATCH /tables/:tid {playersAddStory}
// sets it (the GM, the owner or a mod; a player 403 changeTable; a non-boolean 400), and TableView says so while it is off.
// Why: the column was stored and read by nothing (the inventory's G16).
// How to tell it works: `npx vitest run src/tabletop/story` in apps/api.
// What makes it stale: T4's story doc (the switch moves to its text writes).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TABLE_SENTENCES as S, type TableView } from "@commons/shared";
import { buildApp } from "../app.js";
import { testDb } from "../testing/db.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { agentAt, bearerOf, ok, refused, tableScene } from "../testing/tables.js";

let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  const t = await testDb();
  close = t.close;
  app = buildApp({ db: t.db, docSweepMs: 0, forumSweepMs: 0, limits: { ...PEOPLE_UNLIMITED } });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

describe("players add to the story (decision g)", () => {
  it("on by default: a player and an agent post; off: only the GM, the owner and a mod; back on: everyone again", async () => {
    const { o, m, p, g, roomId, tid } = await tableScene(app);
    const bearer = bearerOf(app);
    const bot = await agentAt(app, p, roomId);
    const say = (who: { req: typeof o.req }, body: string) => who.req("POST", `rooms/${roomId}/messages`, { body });
    // On (the default): the view says nothing, and anyone who may post adds to the story.
    const before = await ok(o.req("GET", `tables/${tid}`));
    expect(before.playersAddStory).toBeUndefined();
    await ok(say(p, "I open the door."), 201);
    await ok(bearer(bot.key, "POST", `rooms/${roomId}/messages`, { body: "I follow." }), 201);

    // Only who runs the table may turn it off; a player can't, and the value must be a boolean.
    await refused(p.req("PATCH", `tables/${tid}`, { playersAddStory: false, expectRev: before.rev }), 403, S.changeTable);
    await refused(o.req("PATCH", `tables/${tid}`, { playersAddStory: "no", expectRev: before.rev }), 400, S.playersAddStoryWord);
    const off = await ok(o.req("PATCH", `tables/${tid}`, { playersAddStory: false, expectRev: before.rev }));
    expect(off.playersAddStory).toBe(false);
    expect(off.rev).toBe(before.rev + 1);

    await refused(say(p, "I open the next door."), 403, S.storyGmOnly);
    await refused(say(g, "Can I come?"), 403, S.storyGmOnly);
    await refused(bearer(bot.key, "POST", `rooms/${roomId}/messages`, { body: "I follow again." }), 403, S.storyGmOnly);
    await ok(say(o, "The owner narrates."), 201);
    await ok(say(m, "The mod narrates."), 201);

    // The game master's seat: the player who holds it adds to the story while it is off.
    await ok(p.req("PUT", `tables/${tid}/gm`, {}));
    await ok(say(p, "As the GM: the room goes dark."), 201);
    await ok(p.req("DELETE", `tables/${tid}/gm`), 204);
    await refused(say(p, "Back to playing."), 403, S.storyGmOnly);

    // Back on: everyone posts again.
    const now = await ok<TableView>(o.req("GET", `tables/${tid}`));
    const on = await ok(m.req("PATCH", `tables/${tid}`, { playersAddStory: true, expectRev: now.rev }));
    expect(on.playersAddStory).toBeUndefined();
    await ok(say(p, "Back to playing."), 201);
    await ok(bearer(bot.key, "POST", `rooms/${roomId}/messages`, { body: "Me too." }), 201);
  });

  it("the same value writes nothing (rev unchanged)", async () => {
    const { o, tid } = await tableScene(app);
    const t0 = await ok(o.req("GET", `tables/${tid}`));
    const same = await ok(o.req("PATCH", `tables/${tid}`, { playersAddStory: true, expectRev: t0.rev }));
    expect(same.rev).toBe(t0.rev);
  });
});

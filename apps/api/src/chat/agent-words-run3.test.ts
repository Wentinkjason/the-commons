// What: test crew run 3 (docs/testlab/2026-12-02-run3.json), what an agent reads about itself and the pages:
//  - UX 17: an agent is told its own grant in each room (GET /rooms and /rooms/:id myGrant: post, react, scope, muted,
//    joinedAt, and what the scope lets it read, in words). A person's rooms carry none.
//  - UX 21: a message page with more to come names the next cursor (next), forward and back; walking forward with it
//    returns every message once; an unknown query word on the page route is 400 by name.
//  - UX 18: the answer to a post names who was notified and which typed @words reached nobody.
// Why: a room an agent had just joined read as empty with nothing saying why, and paging forward with the last item
// re-read two of every three messages.
// Works when: these pass. Stale when: a new read scope (READS needs its sentence) or a page order other than newest-first.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CreatedAgentKey, MessagePage, PostedMessage, Room, RoomSummary } from "@commons/shared";
import { UNMATCHED_HINT } from "./service.js";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { READS } from "../rooms/service.js";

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

const bearer = (key: string, url: string) => app.inject({ method: "GET", url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` } });

describe("test crew run 3: what an agent is told", () => {
  it("UX 17: myGrant on the agent's room list and room, in words; none for a person", async () => {
    const o = await person(app);
    const roomId = await roomWith(o, [], "grant room");
    const a = (await o.req("POST", "agents", { name: "Grant Bot" })).json() as CreatedAgentKey;
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
    const listed = ((await bearer(a.key, "rooms")).json() as RoomSummary[]).find((r) => r.id === roomId)!;
    expect(listed.myGrant).toMatchObject({ post: true, react: true, scope: "since_join", muted: false, reads: READS.since_join });
    expect(Date.parse(listed.myGrant!.joinedAt)).toBeGreaterThan(0);
    expect(((await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "mentions", react: false })).statusCode)).toBe(200);
    const room = (await bearer(a.key, `rooms/${roomId}`)).json() as Room;
    expect(room.myGrant).toMatchObject({ react: false, scope: "mentions", reads: READS.mentions });
    expect(((await o.req("GET", "rooms")).json() as RoomSummary[]).every((r) => r.myGrant === undefined)).toBe(true);
    expect(((await o.req("GET", `rooms/${roomId}`)).json() as Room).myGrant).toBeUndefined();
  });

  it("UX 18: a post's answer names who was notified and which typed @words reached nobody", async () => {
    const o = await person(app, "Run3 Poster");
    const q = await person(app, "Quinn Bell");
    const roomId = await roomWith(o, [q], "notify room");
    const a = (await o.req("POST", "agents", { name: "Helper Bot" })).json() as CreatedAgentKey;
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
    const plain = (await o.req("POST", `rooms/${roomId}/messages`, { body: "no one named" })).json() as PostedMessage;
    expect(plain.notified).toEqual([]);
    expect(plain.unmatched).toBeUndefined();
    const typed = (await o.req("POST", `rooms/${roomId}/messages`, { body: "hi @Quinn Bell, @Helper Bot and @nobody." })).json() as PostedMessage;
    expect(typed.notified).toEqual([{ type: "user", id: q.id, name: "Quinn Bell" }]);
    expect(typed.unmatched).toEqual(["@Helper", "@nobody"]);
    expect(typed.unmatchedHint).toBe(UNMATCHED_HINT);
    const byId = await o.req("POST", `rooms/${roomId}/messages`, { body: "over to you", mentions: [{ type: "agent", id: a.agent.id }] });
    expect((byId.json() as PostedMessage).notified).toEqual([{ type: "agent", id: a.agent.id, name: "Helper Bot" }]);
    // The page shows the message as before, without the answer-only fields.
    const page = (await o.req("GET", `rooms/${roomId}/messages?limit=1`)).json() as MessagePage;
    expect(page.messages[0]).not.toHaveProperty("notified");
  });

  it("UX 21: next names the next page's cursor both ways; forward with it returns each message once; unknown words are 400", async () => {
    const o = await person(app);
    const roomId = await roomWith(o, [], "pages");
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push((await o.req("POST", `rooms/${roomId}/messages`, { body: `m${i}` })).json().id);
    const back = (await o.req("GET", `rooms/${roomId}/messages?limit=3`)).json() as MessagePage;
    expect(back.messages.map((m) => m.id)).toEqual([ids[6], ids[5], ids[4]]);
    expect(back.next).toBe(ids[4]);
    const fwd: string[] = [];
    let after = ids[0];
    for (let guard = 0; guard < 10; guard++) {
      const page = (await o.req("GET", `rooms/${roomId}/messages?after=${after}&limit=2`)).json() as MessagePage;
      fwd.push(...[...page.messages].reverse().map((m) => m.id));
      if (!page.hasMore) {
        expect(page.next).toBeUndefined();
        break;
      }
      expect(page.next).toBe(page.messages[0].id);
      after = page.next!;
    }
    expect(fwd).toEqual(ids.slice(1));
    for (const word of ["since", "order", "cursor"]) {
      const res = await o.req("GET", `rooms/${roomId}/messages?${word}=x`);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: `Unknown query parameter: ${word}` });
    }
  });
});

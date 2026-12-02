// What: the review of test crew run 2's repairs, message side (finding 2): a message carries the ids of the agents it
// mentions by id (MessageView.agentMentions) on the post's answer, its live event, every page and an edit, never on a
// tombstone, and never for an agent's name typed by hand.
// Why: bug 16's fix made the web highlight only what the typed-mention rule matches, which is people only, so an agent
// picked in the composer (mentioned by id, its mention row written) showed as plain text. The web can only highlight
// it if the message says who it mentioned by id.
// How to tell it works: every test passes on in-memory PGlite (no ports) and failed before the field existed.
// Stale when: mentions by id change shape (PHASE2-SPEC "A3 mentions by id"), or MessageView carries all mention ids.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CreatedAgentKey, MessageView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";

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

describe("finding 2: a message names the agents it mentions by id", () => {
  it("post, event, page and edit carry agentMentions; a hand-typed agent name and a tombstone don't", async () => {
    const o = await person(app);
    const b = await person(app);
    const roomId = await roomWith(o, [b]);
    const name = `Helper Bot ${Date.now()}`;
    const { agent, key } = (await o.req("POST", "agents", { name })).json() as CreatedAgentKey;
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);

    const picked = await o.req("POST", `rooms/${roomId}/messages`, {
      body: `@${name} please summarise`, mentions: [{ type: "agent", id: agent.id.toUpperCase() }],
    });
    expect(picked.statusCode, picked.body).toBe(201);
    const view = picked.json() as MessageView;
    expect(view.agentMentions).toEqual([agent.id]);
    const created = events.find((e) => e.event === "message.created" && (e.data as MessageView).id === view.id)!;
    expect((created.data as MessageView).agentMentions).toEqual([agent.id]);

    const typed = (await o.req("POST", `rooms/${roomId}/messages`, { body: `@${name} typed by hand` })).json() as MessageView;
    expect(typed.agentMentions).toBeUndefined();
    const person2 = (await o.req("POST", `rooms/${roomId}/messages`, { body: "hi", mentions: [{ type: "user", id: b.id }] })).json() as MessageView;
    expect(person2.agentMentions).toBeUndefined(); // people's mentions are the typed rule's to show

    // The page, read by a person and by the agent's own key.
    const page = (await b.req("GET", `rooms/${roomId}/messages`)).json().messages as MessageView[];
    expect(page.find((m) => m.id === view.id)!.agentMentions).toEqual([agent.id]);
    expect(page.find((m) => m.id === typed.id)!.agentMentions).toBeUndefined();
    const asAgent = await app.inject({ method: "GET", url: `/api/v1/rooms/${roomId}/messages`, headers: { authorization: `Bearer ${key}` } });
    expect(asAgent.statusCode, asAgent.body).toBe(200);
    expect((asAgent.json().messages as MessageView[]).find((m) => m.id === view.id)!.agentMentions).toEqual([agent.id]);

    // An edit keeps it (the edit adds no mentions; the message still mentioned the agent).
    const edited = await o.req("PATCH", `messages/${view.id}`, { body: `@${name} please summarise, thanks` });
    expect(edited.statusCode, edited.body).toBe(200);
    expect((edited.json() as MessageView).agentMentions).toEqual([agent.id]);
    const same = await o.req("PATCH", `messages/${view.id}`, { body: `@${name} please summarise, thanks` });
    expect((same.json() as MessageView).agentMentions).toEqual([agent.id]);

    // A tombstone carries none, on the page and in the event.
    expect((await o.req("DELETE", `messages/${view.id}`)).statusCode).toBe(204);
    const after = (await o.req("GET", `rooms/${roomId}/messages`)).json().messages as MessageView[];
    expect(after.find((m) => m.id === view.id)!.agentMentions).toBeUndefined();
    const deleted = events.find((e) => e.event === "message.deleted" && (e.data as MessageView).id === view.id)!;
    expect((deleted.data as MessageView).agentMentions).toBeUndefined();
  });
});

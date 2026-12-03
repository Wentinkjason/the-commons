// What: test crew run 3 (docs/testlab/2026-12-02-run3.json), the doors an agent knocks on:
//  - UX 24: a wrong verb on a real path is 405 with Allow (the methods an agent may use there); an address no route
//    answers is still 403, worded for both cases; a real people-only route keeps "Agents can't use this route".
//  - UX 37: the agents' own route with no credentials names the Bearer scheme, not the people's "Not signed in".
//  - UX 25: JSON sent as text/plain is the 415 every other wrong media type gets.
// Why: PUT instead of PATCH told an agent it was forbidden, so it stopped or asked its owner for a permission that
// doesn't exist; and the 400 for text/plain pointed at the payload, not the header.
// Works when: these pass. Stale when: the default-deny rule for agents changes (PHASE2-SPEC A1b).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { NO_AGENT_ROUTE, NOT_FOR_AGENTS, wrongMethod } from "./auth.js";
import { NO_AGENT_KEY } from "./routes.js";
import { UNSUPPORTED_MEDIA } from "../core/edge.js";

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

describe("test crew run 3: what an agent is told at the door", () => {
  it("UX 24: a wrong verb is 405 + Allow; an unknown address 403 worded for both; a people-only route keeps its 403", async () => {
    const o = await person(app);
    const roomId = await roomWith(o, [], "doors");
    const a = (await o.req("POST", "agents", { name: "Door Bot" })).json() as CreatedAgentKey;
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
    const msg = (await o.req("POST", `rooms/${roomId}/messages`, { body: "edit me?" })).json() as { id: string };
    const bearer = (method: "GET" | "PUT" | "POST" | "PATCH", url: string, payload?: object) =>
      app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${a.key}` }, ...(payload ? { payload } : {}) });

    const put = await bearer("PUT", `messages/${msg.id}`, { body: "x" });
    expect(put.statusCode).toBe(405);
    expect(put.headers.allow).toBe("DELETE, PATCH");
    expect(put.json()).toEqual({ error: wrongMethod("PUT", ["DELETE", "PATCH"]) });
    const getMe = await bearer("PUT", "agents/me", { avatar: null });
    expect([getMe.statusCode, getMe.headers.allow]).toEqual([405, "GET, PATCH"]);

    const typo = await bearer("GET", `rooms/${roomId}/message`);
    expect(typo.statusCode).toBe(403);
    expect(typo.json()).toEqual({ error: NO_AGENT_ROUTE });
    const people = await bearer("POST", "rooms", { name: "no" });
    expect(people.json()).toEqual({ error: NOT_FOR_AGENTS });
    // A person's wrong verb is the plain 404, as before.
    expect((await o.req("PUT", `messages/${msg.id}`, { body: "x" })).statusCode).toBe(404);
  });

  it("UX 37: /agents/me with no credentials names the Bearer scheme", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/agents/me" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: NO_AGENT_KEY });
    // Everyone else's routes keep the people's sentence.
    expect((await app.inject({ method: "GET", url: "/api/v1/me" })).json()).toEqual({ error: "Not signed in" });
  });

  it("UX 25: JSON sent as text/plain is 415, like every other wrong media type", async () => {
    const res = await app.inject({
      method: "POST", url: "/api/v1/auth/login", headers: { "x-commons": "1", "content-type": "text/plain;charset=UTF-8" },
      payload: JSON.stringify({ email: "a@b.c", password: "whatever long" }),
    });
    expect(res.statusCode).toBe(415);
    expect(res.json()).toEqual({ error: UNSUPPORTED_MEDIA });
  });
});

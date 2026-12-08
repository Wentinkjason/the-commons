// What: test crew run 3, bug 3 (docs/testlab/2026-12-02-run3.json): an unknown or misspelt key in a JSON body is
// refused with "Unknown field: <key>" on EVERY write route, found by walking the routes the app registers (not by a
// hand-kept list), plus the three worst symptoms the crew hit (a "one-use" invite that came out unlimited, an agent
// created with an address pin, an agent added with post:false) and PATCH /me {email, password}.
// Why: the body validator ran with Fastify's default removeAdditional, which deleted a forbidden key and let the
// request through; routes with no body schema ignored every key. core/edge.ts now closes every body schema.
// Works when: these pass. Stale when: a route needs to accept free-form keys (give it its own declared schema with
// additionalProperties, which closeBodySchema leaves alone) or a write route moves outside /api/v1 (as /mcp is).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { invites, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { closeBodySchema } from "./edge.js";
import { FILE_ROUTES } from "../files/routes.js";
import { isModelRoute } from "../models/routes.js";

const WRITE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const ID = "00000000-0000-4000-8000-000000000000";
const sample = (type: unknown): unknown => {
  const t = Array.isArray(type) ? type[0] : type;
  return t === "integer" || t === "number" ? 1 : t === "boolean" ? true : t === "object" ? {} : t === "array" ? [] : "x";
};

describe("test crew run 3, bug 3: unknown body keys are refused on every write route", () => {
  let db: Db;
  let close: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  const routes: { method: string; url: string; body?: { required?: string[]; properties?: Record<string, { type?: unknown }> } }[] = [];
  beforeAll(async () => {
    ({ db, close } = await testDb());
    app = buildApp({ db });
    // Added before the plugins load (they load at ready), so this sees every route they register.
    app.addHook("onRoute", (r) => {
      const body = (r.schema as { body?: (typeof routes)[number]["body"] } | undefined)?.body;
      for (const m of Array.isArray(r.method) ? r.method : [r.method]) if (WRITE.has(m)) routes.push({ method: m, url: r.url, body });
    });
    await app.ready();
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await close?.();
  });

  it("walks every write route under /api/v1: a junk key is 400 Unknown field (an agent-only route: its own refusal)", async () => {
    const p = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, p.id)); // the admin routes answer 404 otherwise
    const api = routes.filter((r) => r.url.startsWith("/api/v1/"));
    expect(api.length).toBeGreaterThanOrEqual(30); // the walk found the app's routes, not an empty list
    const missed: string[] = [];
    for (const r of api) {
      const url = r.url.replace(/:type/g, "user").replace(/:[A-Za-z]+/g, ID);
      // Required fields get a value of their declared type, so the refusal can only be about the junk key.
      const payload: Record<string, unknown> = {};
      for (const k of r.body?.required ?? []) payload[k] = sample(r.body?.properties?.[k]?.type);
      payload.zzJunk = 1;
      const res = await p.req(r.method as "POST", url, payload);
      // A house agent is not exposed when the pilot worker is off; its gate-on contract is tested separately.
      if (r.url === "/api/v1/me/openrouter/agent" && res.statusCode === 404 && res.json().error === "Not found") continue;
      const ok = res.statusCode === 400 && res.json().error === "Unknown field: zzJunk";
      // PATCH /agents/me is the agent's own route: a person is 404 there before the body is read (A1b).
      const agentOnly = r.url === "/api/v1/agents/me" && res.statusCode === 404;
      // UPLOADS-SPEC F1a: this app has files off, so every file route is the edge's 404 before its body is read. F1c-F1e
      // give each its body schema (and this walk an app with files on) as they build them.
      const filesOff = FILE_ROUTES.some((f) => f.method === r.method && f.url === r.url) && res.statusCode === 404 && res.json().error === "Not found";
      // MODEL-DOCS-SPEC CAD1a: the same for the model routes (models off here); CAD1c gives each its body schema.
      const modelsOff = isModelRoute(r.method, r.url) && res.statusCode === 404 && res.json().error === "Not found";
      // MOD-CONTROLS-SPEC (2026-12-04): issuing and lifting a sanction check their body in the service, AFTER the room's
      // 404 and the role's 403 (MC section 8's order of checks), with the same words; this walk's room doesn't exist, so
      // they answer the room's 404 here. Their unknown keys are 400 `Unknown field: ...` in moderation/mute.test.ts.
      const modOrder = (r.url === "/api/v1/rooms/:id/sanctions" || r.url === "/api/v1/rooms/:id/sanctions/:sid/lift")
        && res.statusCode === 404 && res.json().error === "Room not found";
      // My Corner's picture upload (files off here) and the OpenRouter pilot's connect (pilot off here) answer their
      // gate's 404 before the body is read, like F1's file routes. With the gate on, both refuse unknown keys through
      // refuseUnknownKeys (profiles/routes.ts, openrouter/routes.ts); a gate-on unknown-key test for each is owed (Scout).
      const gatedOff = (r.url === "/api/v1/me/corner/uploads" || r.url === "/api/v1/me/openrouter/connect")
        && res.statusCode === 404 && res.json().error === "Not found";
      if (!ok && !agentOnly && !filesOff && !modelsOff && !modOrder && !gatedOff) missed.push(`${r.method} ${r.url}: ${res.statusCode} ${res.body}`);
    }
    expect(missed).toEqual([]);
  });

  it("the worst symptoms: a misspelt invite limit, an address pin on create, post:false on add, PATCH /me {email}", async () => {
    const o = await person(app);
    const roomId = await roomWith(o);
    const inv = await o.req("POST", `rooms/${roomId}/invites`, { maxuses: 1, expiresin: 60 });
    expect(inv.statusCode).toBe(400);
    expect(inv.json()).toEqual({ error: "Unknown field: maxuses" });
    expect(await db.select().from(invites).where(eq(invites.roomId, roomId))).toHaveLength(0);
    const ok = await o.req("POST", `rooms/${roomId}/invites`, { maxUses: 1 });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().maxUses).toBe(1);

    const pinned = await o.req("POST", "agents", { name: "Pinned Bot", allowedCidrs: ["10.0.0.0/8"] });
    expect(pinned.statusCode).toBe(400);
    expect(pinned.json()).toEqual({ error: "Unknown field: allowedCidrs" });
    const agent = await o.req("POST", "agents", { name: "Pinned Bot" });
    expect(agent.statusCode).toBe(201);
    const agentId = agent.json().agent?.id ?? agent.json().id;
    const add = await o.req("POST", `rooms/${roomId}/agents`, { agentId, scope: "full", post: false });
    expect(add.statusCode).toBe(400);
    expect(add.json().error).toMatch(/^Unknown field: (scope|post)$/);

    const me = await o.req("PATCH", "me", { bio: "x", email: "new@example.com", password: "another long one" });
    expect(me.statusCode).toBe(400);
    expect(me.json().error).toMatch(/^Unknown field: (email|password)$/);
    const del = await o.req("DELETE", `rooms/${roomId}`, { confirm: "test room" });
    expect(del.json()).toEqual({ error: "Unknown field: confirm" });
  });

  it("no body, an empty object and null still pass on a route that takes no fields", async () => {
    const o = await person(app);
    const roomId = await roomWith(o, [], "plain");
    const post = await o.req("POST", `rooms/${roomId}/messages`, { body: "hi" });
    const id = post.json().id as string;
    expect((await o.req("PUT", `messages/${id}/reactions/%F0%9F%91%8D`)).statusCode).toBe(200);
    expect((await o.req("PUT", `messages/${id}/reactions/%F0%9F%91%8D`, {})).statusCode).toBe(200);
    expect((await o.req("DELETE", `messages/${id}/reactions/%F0%9F%91%8D`, null)).statusCode).toBe(200);
    expect((await o.req("POST", "auth/logout")).statusCode).toBe(204);
  });

  it("closeBodySchema closes nested objects and leaves a declared additionalProperties alone, without changing its input", () => {
    const input = {
      type: "object",
      properties: {
        agents: { type: "object", properties: { max: { type: "integer" } } },
        list: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } },
        free: { type: "object", additionalProperties: true, properties: { a: { type: "string" } } },
        avatar: { type: ["object", "null"] },
      },
    };
    const before = JSON.stringify(input);
    const out = closeBodySchema(input) as Record<string, any>;
    expect(JSON.stringify(input)).toBe(before);
    expect(out.additionalProperties).toBe(false);
    expect(out.properties.agents.additionalProperties).toBe(false);
    expect(out.properties.list.items.additionalProperties).toBe(false);
    expect(out.properties.free.additionalProperties).toBe(true);
    expect(out.properties.avatar.additionalProperties).toBeUndefined(); // no properties: the service checks it
  });
});

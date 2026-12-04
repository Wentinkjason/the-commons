// Test helper (excluded from the tsc build with the rest of src/testing): TABLETOP-SPEC T2a's tests share one way to make
// a table with people in every role and agents of a chosen scope, and one way to call the table routes as an agent.
// Stale when: the table routes move off /tables/:tid, or roles and agent permissions change shape.
import { expect } from "vitest";
import type { CreatedAgentKey, TableView } from "@commons/shared";
import type { buildApp } from "../app.js";
import { person, tableWith, type Person } from "./people.js";

type App = ReturnType<typeof buildApp>;
export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

let n = 0;
export const uniqueName = (base: string) => `${base} ${++n}`;

/** A request with an agent key (no cookie, no CSRF header: the agent door). */
export function bearerOf(app: App) {
  return (key: string, method: Method, u: string, payload?: unknown) => app.inject({
    method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

export interface TableScene { o: Person; m: Person; p: Person; g: Person; x: Person; roomId: string; tid: string }

/**
 * Owner O (who made the table), mod M, member P, guest G, and outsider X (in no room of theirs), at a new table. The
 * room's agent policy lets members bring agents (10 at most, 4 a member).
 */
export async function tableScene(app: App, name = uniqueName("The Sunken Library")): Promise<TableScene> {
  const o = await person(app, uniqueName("Owner"));
  const m = await person(app, uniqueName("Mod"));
  const p = await person(app, uniqueName("Member"));
  const g = await person(app, uniqueName("Guest"));
  const x = await person(app, uniqueName("Outsider"));
  const roomId = await tableWith(o, [m, p, g], name);
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" })).statusCode).toBe(200);
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" })).statusCode).toBe(200);
  expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members", max: 10, maxPerOwner: 4 } })).statusCode).toBe(200);
  const view = await o.req("GET", `rooms/${roomId}/table`);
  expect(view.statusCode, view.body).toBe(200);
  return { o, m, p, g, x, roomId, tid: (view.json() as TableView).id };
}

/** An agent of `owner` added to the room; `perms` (post, work, scope, muted...) set by `admin` (default its owner). */
export async function agentAt(app: App, owner: Person, roomId: string, perms: Record<string, unknown> = {}, admin: Person = owner): Promise<CreatedAgentKey> {
  const made = await owner.req("POST", "agents", { name: uniqueName("Table Bot") });
  expect(made.statusCode, made.body).toBe(201);
  const a = made.json() as CreatedAgentKey;
  const add = await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id });
  expect(add.statusCode, add.body).toBe(201);
  if (Object.keys(perms).length) {
    const res = await admin.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, perms);
    expect(res.statusCode, res.body).toBe(200);
  }
  return a;
}

/** A person's call that must answer `status`; returns the parsed body (null for a 204). */
export async function ok<T = TableView>(res: Promise<{ statusCode: number; body: string; json: () => unknown }>, status = 200): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  return (status === 204 ? null : r.json()) as T;
}

/** A call that must be refused with exactly this status and sentence. */
export async function refused(res: Promise<{ statusCode: number; body: string; json: () => unknown }>, status: number, error: string): Promise<void> {
  const r = await res;
  expect(r.statusCode, r.body).toBe(status);
  expect((r.json() as { error: string }).error).toBe(error);
}

// Test helper: sign a person up and hand back a request function that carries their cookie + CSRF header.
// Test-only (excluded from the tsc build with the rest of src/testing).
import { SESSION_COOKIE } from "@commons/shared";
import type { buildApp } from "../app.js";

type App = ReturnType<typeof buildApp>;
let n = 0;

export interface Person {
  id: string;
  name: string;
  sid: string;
  req: (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: unknown) => ReturnType<App["inject"]>;
}

export async function person(app: App, name = `Person ${++n}`): Promise<Person> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/signup",
    headers: { "x-commons": "1" },
    payload: { email: `p${++n}-${Date.now()}@example.com`, password: "correct horse battery", displayName: name },
  });
  if (res.statusCode !== 201) throw new Error(`signup failed: ${res.statusCode} ${res.body}`);
  const sid = res.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
  const id = res.json().id as string;
  return {
    id,
    name,
    sid,
    req: (method, url, payload) =>
      app.inject({
        method,
        url: url.startsWith("/") ? url : `/api/v1/${url}`,
        headers: { "x-commons": "1" },
        cookies: { [SESSION_COOKIE]: sid },
        ...(payload !== undefined ? { payload: payload as object } : {}),
      }),
  };
}

/**
 * SPACES-SPEC TT1: owner starts a table (POST /tables: a room of kind `table`), everyone else joins through one invite.
 * Returns the table room's id (what room routes and rolls take); the table's short id is on GET /rooms/:id/table.
 */
export async function tableWith(owner: Person, others: Person[] = [], name = "test table"): Promise<string> {
  const made = await owner.req("POST", "tables", { name });
  if (made.statusCode !== 201) throw new Error(`create table failed: ${made.body}`);
  const roomId = made.json().roomId as string;
  if (others.length) {
    const inv = await owner.req("POST", `rooms/${roomId}/invites`, {});
    const code = inv.json().code as string;
    for (const p of others) {
      const r = await p.req("POST", `invites/${code}/accept`);
      if (r.statusCode !== 200) throw new Error(`accept failed: ${r.body}`);
    }
  }
  return roomId;
}

/** Owner creates a room, everyone else joins through one invite. Returns the room id. */
export async function roomWith(owner: Person, others: Person[] = [], name = "test room"): Promise<string> {
  const room = await owner.req("POST", "rooms", { name, visibility: "private" });
  if (room.statusCode !== 201) throw new Error(`create room failed: ${room.body}`);
  const roomId = room.json().id as string;
  if (others.length) {
    const inv = await owner.req("POST", `rooms/${roomId}/invites`, {});
    const code = inv.json().code as string;
    for (const p of others) {
      const r = await p.req("POST", `invites/${code}/accept`);
      if (r.statusCode !== 200) throw new Error(`accept failed: ${r.body}`);
    }
  }
  return roomId;
}

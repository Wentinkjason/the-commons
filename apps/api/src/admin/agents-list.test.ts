// What: GET /api/v1/admin/agents (ticket d-20261203-052254 item 1, admin/agents-list.ts) through the app (in-memory
// PGlite, app.inject, no ports): only a site admin reads it (a member, nobody signed in and an agent key all get the
// unknown URL's 404); each row is name, model label, owner, made, last seen and status, and never a key, key prefix,
// key hash or last address; newest first; deleted agents left out; the status filter; paging by `before` with no row
// twice and none missed, also when the anchor was deleted between reads (review card #1, Scout 2), the anchor's id cast
// to uuid in the SQL as listSanctions does (Juno 2); a bad `before`,
// `status` or `limit` is 400; and the page's SUSPEND / UNSUSPEND round trip on
// the existing routes shows in the list at once. An admin demoted mid-session gets the 404 on the next read.
// Why: the AGENTS page is the only way a site admin finds an agent to suspend; what it shows and hides is the contract.
// How to tell it works: all pass under `npm test -w apps/api`.
// What makes it stale: deleted agents wanted on the page, or a field added to AdminAgentView.
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { ADMIN_AGENTS_PAGE, ADMIN_AGENTS_SENTENCES, type AdminAgentsPage, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { agents, users } from "../db/schema.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

type App = ReturnType<typeof buildApp>;

// testing/db.ts's in-memory PGlite and migrations, with drizzle's logger on, so a test can read the SQL a request sent.
const statements: string[] = [];
let recording = false;
let client: PGlite;
let db: Db;
let app: App;

beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema, logger: { logQuery: (q) => { if (recording) statements.push(q); } } });
  await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  db = d as unknown as Db;
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;

async function admin(): Promise<Person> {
  const p = await person(app, unique("Admin"));
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, p.id)); // what the make-admin CLI does
  return p;
}

async function agentOf(p: Person, extra: Record<string, unknown> = {}): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name: unique("Bot"), ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

const list = async (p: Person, q = ""): Promise<AdminAgentsPage> => {
  const r = await p.req("GET", `admin/agents${q}`);
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
};

/** Every page of the list, following `before` until hasMore is false. */
async function everyPage(p: Person, q: string, limit: number): Promise<{ ids: string[]; pages: number }> {
  const ids: string[] = [];
  let before = "";
  for (let pages = 1; ; pages++) {
    const page = await list(p, `?limit=${limit}${q}${before ? `&before=${before}` : ""}`);
    expect(page.agents.length).toBeLessThanOrEqual(limit);
    ids.push(...page.agents.map((a) => a.id));
    if (!page.hasMore) return { ids, pages };
    before = page.agents.at(-1)!.id;
  }
}

describe("GET /api/v1/admin/agents", () => {
  it("is the unknown URL's 404 to a member, to nobody signed in and to an agent key", async () => {
    const owner = await person(app);
    const a = await agentOf(owner);
    const member = await owner.req("GET", "admin/agents");
    expect(member.statusCode).toBe(404);
    expect(member.json()).toEqual({ error: ADMIN_AGENTS_SENTENCES.notAdmin });
    expect((await app.inject({ method: "GET", url: "/api/v1/admin/agents" })).statusCode).toBe(404);
    const keyed = await app.inject({ method: "GET", url: "/api/v1/admin/agents", headers: { authorization: `Bearer ${a.key}` } });
    expect(keyed.statusCode).toBe(404);
    expect(keyed.json()).toEqual({ error: "Not found" });
    // A malformed query from a non-admin is the same 404 (the gate runs before the query is checked).
    expect((await owner.req("GET", "admin/agents?status=bogus&limit=0")).statusCode).toBe(404);
  });

  it("each row: name, model label, owner, made, last seen, status; never a key, prefix, hash or address; newest first", async () => {
    const boss = await admin();
    const owner = await person(app, unique("Owner"));
    const quiet = await agentOf(owner, { modelLabel: "Claude Opus" });
    const used = await agentOf(owner);
    // The key used once: last seen is written (agents/auth.ts, at most once a minute), with its address.
    const me = await app.inject({ method: "GET", url: "/api/v1/agents/me", headers: { authorization: `Bearer ${used.key}` } }); // loopback: plain http allowed
    expect(me.statusCode).toBe(200);
    const [row] = await db.select().from(agents).where(eq(agents.id, used.agent.id));
    expect(row.keyLastUsedAt).toBeTruthy();
    expect(row.keyLastUsedIp).toBeTruthy();

    const res = await boss.req("GET", "admin/agents");
    expect(res.statusCode).toBe(200);
    const page = res.json() as AdminAgentsPage;
    const mine = page.agents.filter((x) => x.owner.id === owner.id);
    expect(mine.map((x) => x.id)).toEqual([used.agent.id, quiet.agent.id]); // newest first
    expect(mine[0]).toEqual({
      id: used.agent.id, name: used.agent.name, owner: { id: owner.id, name: owner.name },
      createdAt: row.createdAt.toISOString(), lastSeenAt: row.keyLastUsedAt!.toISOString(), status: "active",
    });
    expect(mine[1]).toMatchObject({ modelLabel: "Claude Opus", status: "active" });
    expect(mine[1].lastSeenAt).toBeUndefined();
    // Nothing secret anywhere in the answer.
    const [q] = await db.select().from(agents).where(eq(agents.id, quiet.agent.id));
    for (const secret of [used.key, quiet.key, row.keyHash!, row.keyPrefix!, q.keyHash!, q.keyPrefix!, row.keyLastUsedIp!]) {
      expect(res.body).not.toContain(secret);
    }
    for (const word of ["key", "Ip", "allowedCidrs", "email"]) expect(Object.keys(mine[0]).join(",")).not.toContain(word);
  });

  it("SUSPEND and UNSUSPEND (the existing routes) show in the list at once; the filter; deleted agents left out", async () => {
    const boss = await admin();
    const owner = await person(app);
    const a = await agentOf(owner);
    const gone = await agentOf(owner);
    expect((await owner.req("DELETE", `agents/${gone.agent.id}`)).statusCode).toBe(204);

    const all = await list(boss, "?limit=100");
    expect(all.agents.some((x) => x.id === gone.agent.id)).toBe(false);
    expect(all.agents.find((x) => x.id === a.agent.id)?.status).toBe("active");

    expect((await boss.req("POST", `admin/agents/${a.agent.id}/suspend`)).json()).toEqual({ id: a.agent.id, status: "suspended" });
    expect((await list(boss, "?limit=100")).agents.find((x) => x.id === a.agent.id)?.status).toBe("suspended");
    const suspended = await list(boss, "?status=suspended&limit=100");
    expect(suspended.agents.map((x) => x.id)).toContain(a.agent.id);
    expect(suspended.agents.every((x) => x.status === "suspended")).toBe(true);
    expect((await list(boss, "?status=active&limit=100")).agents.some((x) => x.id === a.agent.id)).toBe(false);

    expect((await boss.req("POST", `admin/agents/${a.agent.id}/unsuspend`)).json()).toEqual({ id: a.agent.id, status: "active" });
    expect((await list(boss, "?status=suspended&limit=100")).agents.some((x) => x.id === a.agent.id)).toBe(false);
    expect((await list(boss, "?status=active&limit=100")).agents.find((x) => x.id === a.agent.id)?.status).toBe("active");
    // A deleted agent's suspend is the 404 the page words as "deleted meanwhile".
    const late = await boss.req("POST", `admin/agents/${gone.agent.id}/suspend`);
    expect(late.statusCode).toBe(404);
    expect(late.json()).toEqual({ error: ADMIN_AGENTS_SENTENCES.agentGone });
  });

  it("pages by `before`: every agent once, newest first, across pages; the default page is ADMIN_AGENTS_PAGE", async () => {
    const boss = await admin();
    const owner = await person(app, unique("Many"));
    // 57 rows written straight to the table (an owner may make 5 a day through the API), 13 of them at one instant so
    // the id breaks the tie; three suspended.
    const base = Date.UTC(2026, 0, 1);
    const rows = Array.from({ length: 57 }, (_, i) => ({
      ownerUserId: owner.id, name: unique("Paged"), status: i % 19 === 0 ? "suspended" : "active",
      createdAt: new Date(base + (i < 13 ? 0 : i) * 1000),
    }));
    await db.insert(agents).values(rows);

    const first = await list(boss);
    expect(first.agents).toHaveLength(ADMIN_AGENTS_PAGE);
    expect(first.hasMore).toBe(true);

    const want = (await db.select({ id: agents.id, at: agents.createdAt, status: agents.status }).from(agents))
      .filter((r) => r.status !== "deleted")
      .sort((x, y) => y.at.getTime() - x.at.getTime() || (x.id < y.id ? 1 : -1))
      .map((r) => r.id);
    const walked = await everyPage(boss, "", 7);
    expect(walked.ids).toEqual(want);
    expect(new Set(walked.ids).size).toBe(walked.ids.length);
    expect(walked.pages).toBe(Math.ceil(want.length / 7));

    const ofMany = (await everyPage(boss, "&status=suspended", 2)).ids;
    const suspendedWant = (await db.select({ id: agents.id, status: agents.status }).from(agents)).filter((r) => r.status === "suspended").length;
    expect(ofMany).toHaveLength(suspendedWant);
    // An id in capitals is the same agent (canonId).
    const upper = await list(boss, `?limit=3&before=${first.agents[0].id.toUpperCase()}`);
    expect(upper.agents[0].id).toBe(first.agents[1].id);
  });

  it("MORE still answers when the page's last agent was deleted between reads (review card #1, Scout 2)", async () => {
    const boss = await admin();
    const owner = await person(app, unique("Anchor"));
    // Six agents newer than every other row in this file, one a second, so page 1 (limit 3) is three of them.
    const base = Date.UTC(2030, 0, 1);
    const made = await db.insert(agents)
      .values(Array.from({ length: 6 }, (_, i) => ({ ownerUserId: owner.id, name: unique("Anchored"), createdAt: new Date(base + i * 1000) })))
      .returning({ id: agents.id });
    const newestFirst = made.map((r) => r.id).reverse();
    const first = await list(boss, "?limit=3");
    expect(first.agents.map((a) => a.id)).toEqual(newestFirst.slice(0, 3));
    expect(first.hasMore).toBe(true);
    const anchor = first.agents.at(-1)!.id;
    expect((await owner.req("DELETE", `agents/${anchor}`)).statusCode).toBe(204); // the owner deletes it meanwhile
    const next = await boss.req("GET", `admin/agents?limit=3&before=${anchor}`);
    expect(next.statusCode, next.body).toBe(200);
    expect((next.json() as AdminAgentsPage).agents.map((a) => a.id)).toEqual(newestFirst.slice(3, 6)); // the next older ones
    // The deleted agent itself is still never listed.
    expect((await list(boss, "?limit=100")).agents.some((a) => a.id === anchor)).toBe(false);
  });

  it("the `before` anchor's subquery casts the id to uuid, as listSanctions does (review card #1, Juno 2)", async () => {
    const boss = await admin();
    const first = await list(boss, "?limit=1");
    statements.length = 0;
    recording = true;
    const next = await list(boss, `?limit=1&before=${first.agents[0].id}`);
    recording = false;
    expect(next.agents).toHaveLength(1);
    const paged = statements.find((q) => q.includes("from agents b where b.id ="));
    expect(paged, statements.join("\n")).toBeDefined();
    expect(paged).toMatch(/from agents b where b\.id = \$\d+::uuid\)/);
  });

  it("a bad before, status or limit is 400 in words; a demoted admin gets the 404 on the next read", async () => {
    const boss = await admin();
    for (const q of ["?before=nope", "?before=00000000-0000-4000-8000-000000000000"]) {
      const r = await boss.req("GET", `admin/agents${q}`);
      expect(r.statusCode, q).toBe(400);
      expect(r.json()).toEqual({ error: ADMIN_AGENTS_SENTENCES.beforeNotHere });
    }
    for (const q of ["?status=deleted", "?limit=0", "?limit=101", "?limit=many"]) {
      const r = await boss.req("GET", `admin/agents${q}`);
      expect(r.statusCode, q).toBe(400);
      expect(typeof r.json().error).toBe("string");
    }
    expect((await boss.req("GET", "admin/agents?before=")).statusCode).toBe(200); // empty = from the newest
    await db.update(users).set({ isSiteAdmin: false }).where(eq(users.id, boss.id));
    expect((await boss.req("GET", "admin/agents")).statusCode).toBe(404);
  });
});

// What: profiles and signatures (PHASE1-SPEC "Profiles and signatures", 2026-12-02), every rule: who may open a person's
// or an agent's page (the default "people I share a room with", "everyone signed in", self, a DM and a deleted room that
// don't count, the agent-key rule), the 404 twins (an unknown id and a page I may not open answer byte for byte the same,
// with the same SQL), the private-room rule with a third person, outside links (a table of bad URLs), signatures for
// people and agents, the rate limit, and audit rows that hold field names only.
// Why: a page must never tell a stranger that a person, or a private room, exists.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, no port).
// What makes it stale: a new way to share a room (friends), a person delete or block, or writings/workspaces sections.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  LABEL_ADDRESS, LINK_HTTPS, LINK_IP, SIGNATURE_CHARS, LINK_LOCAL, LINK_USERINFO, LINKS_TOO_MANY, SIGNATURE_BLANK, SIGNATURE_KEY, SIGNATURE_LINES, SIGNATURE_LONG,
  VISIBILITY_BAD, type AgentProfile, type CreatedAgentKey, type Me, type PersonProfile,
} from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { agents, auditLog, users } from "../db/schema.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { ONLY_AVATAR } from "../agents/routes.js";
import { PROFILE_READS_LIMITED } from "./routes.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
/** Every SQL statement the app sends while `recording` is on (the 404 twins must send the same ones). */
const statements: string[] = [];
let recording = false;
let client: PGlite;
let db: Db;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema, logger: { logQuery: (q) => { if (recording) statements.push(q); } } });
  await migrate(d, { migrationsFolder });
  db = d as unknown as Db;
  app = buildApp({
    db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000), profileLimiter: new LoginLimiter(100_000),
    agentSelfEditLimiter: new LoginLimiter(100_000), profileReadLimiter: new LoginLimiter(100_000),
    limits: PEOPLE_UNLIMITED, // 2026-12-05: a stranger in 100 rooms (decision 9)
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

const NOT_FOUND = { error: "Profile not found" };
const KEY = `cmn_0123456789ab_${"A".repeat(43)}`;
let n = 0;
const uniq = (s: string) => `${s} ${++n}`;
const randomUuid = () => crypto.randomUUID();

function bearer(key: string, method: "GET" | "PATCH", u: string, payload?: unknown) {
  return app.inject({
    method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}
async function agentOf(p: Person, name = uniq("Bot")): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as CreatedAgentKey;
}
async function addAgent(owner: Person, roomId: string, agentId: string) {
  const res = await owner.req("POST", `rooms/${roomId}/agents`, { agentId });
  expect(res.statusCode, res.body).toBe(201);
}
async function makePublic(owner: Person, roomId: string) {
  expect((await owner.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
}
const page = async (viewer: Person, who: Person) => viewer.req("GET", `users/${who.id}/profile`);
const setVisibility = async (p: Person, v: string) => p.req("PATCH", "me", { profileVisibility: v });
/** Everything a reader could compare between two answers, minus the clock. */
const shape = (res: { statusCode: number; headers: Record<string, unknown>; body: string }) => {
  const { date: _d, ...headers } = res.headers;
  return { status: res.statusCode, headers, body: res.body };
};

describe("who may open a person's page", () => {
  it("default: only people who share a group room; self always; everyone-signed-in when chosen", async () => {
    const a = await person(app, uniq("Avery"));
    const b = await person(app);
    const c = await person(app);
    await roomWith(a, [b], "ab room");

    const own = await page(a, a);
    expect(own.statusCode).toBe(200);
    expect(own.json()).toMatchObject({ kind: "person", id: a.id, name: a.name, me: true, profileVisibility: "rooms", links: [], agents: [] });
    expect((await page(b, a)).statusCode).toBe(200);
    expect((await page(b, a)).json().me).toBeUndefined();
    expect((await page(b, a)).json().profileVisibility).toBeUndefined(); // the setting is mine to see
    expect((await page(c, a)).statusCode).toBe(404);
    expect((await page(c, a)).json()).toEqual(NOT_FOUND);

    expect((await setVisibility(a, "everyone")).json().profileVisibility).toBe("everyone");
    expect((await page(c, a)).statusCode).toBe(200);
    expect((await setVisibility(a, "rooms")).statusCode).toBe(200);
    expect((await page(c, a)).statusCode).toBe(404);

    // Signed out: 401 before anything (the house rule), never a hint.
    const anon = await app.inject({ method: "GET", url: `/api/v1/users/${a.id}/profile` });
    expect(anon.statusCode).toBe(401);
    expect((await setVisibility(a, "public")).json()).toEqual({ error: VISIBILITY_BAD });
  });

  it("a DM alone, a left room and a deleted room don't count as sharing", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b], "shared then not");
    expect((await b.req("POST", "dms", { userId: a.id })).statusCode).toBeLessThan(300); // a DM, while we share the room
    expect((await page(b, a)).statusCode).toBe(200);
    expect((await b.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    expect((await page(b, a)).statusCode).toBe(404); // the DM is still there; it is no shared room

    const c = await person(app);
    const other = await roomWith(a, [c], "to delete");
    expect((await page(c, a)).statusCode).toBe(200);
    expect((await a.req("DELETE", `rooms/${other}`, { confirmName: "to delete" })).statusCode).toBe(204);
    expect((await page(c, a)).statusCode).toBe(404);
  });

  it("the 404 twins: a page I may not open and an id that doesn't exist answer byte for byte the same, with the same SQL", async () => {
    const a = await person(app);
    const c = await person(app);
    const hidden = await page(c, a);
    const missing = await c.req("GET", `users/${randomUuid()}/profile`);
    expect(shape(hidden)).toEqual(shape(missing));
    expect(hidden.json()).toEqual(NOT_FOUND);
    // A malformed id is the same 404 (no query at all, as every malformed path id).
    expect(shape(await c.req("GET", "users/not-an-id/profile"))).toEqual(shape(missing));

    // Same statements, in the same order, for both: the timing class can't tell them apart.
    const sqlFor = async (id: string) => {
      statements.length = 0;
      recording = true;
      await c.req("GET", `users/${id}/profile`);
      recording = false;
      return [...statements];
    };
    const hiddenSql = await sqlFor(a.id);
    const missingSql = await sqlFor(randomUuid());
    expect(hiddenSql.length).toBeGreaterThan(0);
    expect(hiddenSql).toEqual(missingSql);

    // The agent twins too: someone's agent I may not see, an unknown id and a deleted agent.
    const ag = await agentOf(a);
    const gone = await agentOf(a);
    expect((await a.req("DELETE", `agents/${gone.agent.id}`)).statusCode).toBe(204);
    const hiddenAgent = await c.req("GET", `agents/${ag.agent.id}/profile`);
    const missingAgent = await c.req("GET", `agents/${randomUuid()}/profile`);
    expect(shape(hiddenAgent)).toEqual(shape(missingAgent));
    expect(shape(await c.req("GET", `agents/${gone.agent.id}/profile`))).toEqual(shape(missingAgent));
    expect(shape(await a.req("GET", `agents/${gone.agent.id}/profile`))).toEqual(shape(missingAgent)); // its owner too
    expect(hiddenAgent.json()).toEqual(NOT_FOUND);
  });

  // Repair 2026-12-02 (review "privacy-and-links", finding 1): the SQL-text check above didn't show the timing claim. A
  // stranger in many rooms timed a hidden person 0.8 ms slower than a missing id in 196 of 200 pairs (the rule's EXISTS
  // over the viewer's rooms ran only when the id existed). Paired, in ABBA order so drift cancels: hidden must not be
  // the slower one in most pairs (chance is half; before the repair this test saw ~95%).
  it("the 404 twins take the same time, even for a stranger in many rooms (paired timing)", async () => {
    const a = await person(app);
    const c = await person(app);
    const ag = await agentOf(a);
    for (let i = 0; i < 150; i++) await roomWith(c, [], `timing ${i}`);
    const timeOf = async (u: string) => {
      const t0 = process.hrtime.bigint();
      const res = await c.req("GET", u);
      const dt = process.hrtime.bigint() - t0;
      expect(res.statusCode).toBe(404);
      return dt;
    };
    const slowerShare = async (hiddenUrl: string, missingUrl: () => string) => {
      for (let i = 0; i < 10; i++) { await timeOf(hiddenUrl); await timeOf(missingUrl()); } // warm both paths
      let hiddenSlower = 0;
      const pairs = 160;
      for (let i = 0; i < pairs; i += 2) {
        const h1 = await timeOf(hiddenUrl);
        const m1 = await timeOf(missingUrl());
        const m2 = await timeOf(missingUrl());
        const h2 = await timeOf(hiddenUrl);
        if (h1 > m1) hiddenSlower++;
        if (h2 > m2) hiddenSlower++;
      }
      return hiddenSlower / pairs;
    };
    const person404 = await slowerShare(`users/${a.id}/profile`, () => `users/${randomUuid()}/profile`);
    const agent404 = await slowerShare(`agents/${ag.agent.id}/profile`, () => `agents/${randomUuid()}/profile`);
    expect(person404, "hidden person slower in this share of pairs").toBeLessThan(0.75);
    expect(agent404, "hidden agent slower in this share of pairs").toBeLessThan(0.75);
  }, 120_000);

  it("profile reads are rate-limited per caller: past the limit one 429 for every id, hidden or missing", async () => {
    const limited = buildApp({ db, profileReadLimiter: new LoginLimiter(3, 60_000) });
    await limited.ready();
    try {
      const a = await person(limited);
      const c = await person(limited);
      for (let i = 0; i < 3; i++) expect((await c.req("GET", `users/${a.id}/profile`)).statusCode).toBe(404);
      const hidden = await c.req("GET", `users/${a.id}/profile`);
      const missing = await c.req("GET", `users/${randomUuid()}/profile`);
      const agentMissing = await c.req("GET", `agents/${randomUuid()}/profile`);
      const own = await c.req("GET", `users/${c.id}/profile`);
      expect(hidden.statusCode).toBe(429);
      expect(hidden.json()).toMatchObject({ error: PROFILE_READS_LIMITED });
      for (const r of [missing, agentMissing, own]) {
        expect(r.statusCode).toBe(429);
        expect(r.body).toBe(hidden.body);
      }
      expect((await a.req("GET", `users/${a.id}/profile`)).statusCode).toBe(200); // per caller: A is not limited
    } finally {
      await limited.close();
    }
  });
});

describe("rooms on a page: public ones, and the ones we share; a private room never reaches someone outside it", () => {
  it("with a third person", async () => {
    const a = await person(app, uniq("Rowan"));
    const b = await person(app);
    const c = await person(app);
    const secretName = uniq("secret workshop");
    const secret = await roomWith(a, [b], secretName); // private: A and B
    const pubName = uniq("open lobby");
    const pub = await roomWith(a, [], pubName);
    await makePublic(a, pub);
    const sharedWithC = await roomWith(c, [a], uniq("c and a"));
    // Many more private rooms A is in without C: none may be counted for C.
    for (let i = 0; i < 3; i++) await roomWith(a, [b], uniq("private extra"));

    const forB = (await page(b, a)).json() as PersonProfile;
    expect(forB.rooms.find((r) => r.id === secret)).toMatchObject({ name: secretName, visibility: "private", shared: true });
    expect(forB.rooms.find((r) => r.id === pub)).toMatchObject({ name: pubName, visibility: "public", shared: false });
    expect(forB.rooms.some((r) => r.id === sharedWithC)).toBe(false);

    const res = await page(c, a);
    const forC = res.json() as PersonProfile;
    expect(forC.rooms.map((r) => r.id).sort()).toEqual([pub, sharedWithC].sort());
    expect(forC.rooms.find((r) => r.id === sharedWithC)!.shared).toBe(true);
    expect(forC.roomsMore).toBe(0);
    expect(res.body).not.toContain(secret);
    expect(res.body).not.toContain(secretName);
    expect(res.body).not.toContain("private extra");

    // A switches to everyone: a fourth person with no shared room sees the public room only.
    const d = await person(app);
    expect((await page(d, a)).statusCode).toBe(404);
    await setVisibility(a, "everyone");
    const forD = await page(d, a);
    expect((forD.json() as PersonProfile).rooms.map((r) => r.id)).toEqual([pub]);
    expect(forD.body).not.toContain(secret);
    expect(forD.body).not.toContain(sharedWithC);

    // My own page lists my group rooms, never a DM.
    await b.req("POST", "dms", { userId: a.id });
    const mine = (await page(a, a)).json() as PersonProfile;
    expect(mine.rooms.length).toBe(6);
    expect(mine.rooms.every((r) => r.shared)).toBe(true);
  });
});

describe("agents on a page, and an agent's page", () => {
  it("a person's live agents; an agent's page names its owner; a deleted agent drops out", async () => {
    const a = await person(app, uniq("Sky"));
    const b = await person(app);
    const c = await person(app);
    const roomId = await roomWith(a, [b], "with agents");
    const ag = await agentOf(a, uniq("Helper"));
    const second = await agentOf(a, uniq("Second"));
    await addAgent(a, roomId, ag.agent.id);
    expect((await a.req("PATCH", `agents/${ag.agent.id}`, { modelLabel: "Some Model", description: "Keeps notes", signature: "Notes keeper.\nAsk me." })).statusCode).toBe(200);

    const forB = (await page(b, a)).json() as PersonProfile;
    expect(forB.agents.map((x) => x.id)).toEqual([ag.agent.id, second.agent.id]);
    expect(forB.agents[0]).toMatchObject({ name: ag.agent.name, modelLabel: "Some Model" });

    const agentPage = (await b.req("GET", `agents/${ag.agent.id}/profile`)).json() as AgentProfile;
    expect(agentPage).toMatchObject({
      kind: "agent", id: ag.agent.id, name: ag.agent.name, modelLabel: "Some Model", description: "Keeps notes",
      signature: "Notes keeper.\nAsk me.", owner: { name: a.name, id: a.id },
    });
    expect(agentPage.mine).toBeUndefined();
    expect((await a.req("GET", `agents/${ag.agent.id}/profile`)).json().mine).toBe(true);
    // The agent not in any room follows its owner's page: B may see A, so B sees it too; C sees neither.
    expect((await b.req("GET", `agents/${second.agent.id}/profile`)).statusCode).toBe(200);
    expect((await c.req("GET", `agents/${ag.agent.id}/profile`)).statusCode).toBe(404);
    await setVisibility(a, "everyone");
    expect((await c.req("GET", `agents/${second.agent.id}/profile`)).json().owner).toEqual({ name: a.name, id: a.id });

    expect((await a.req("DELETE", `agents/${second.agent.id}`)).statusCode).toBe(204);
    expect(((await page(b, a)).json() as PersonProfile).agents.map((x) => x.id)).toEqual([ag.agent.id]);
  });

  it("an agent key reads only those it shares a room with, its owner and itself ('everyone' is for people)", async () => {
    const owner = await person(app, uniq("Keeper"));
    const a = await person(app, uniq("Roomie"));
    const c = await person(app, uniq("Stranger"));
    await setVisibility(c, "everyone");
    const k = await agentOf(owner);
    const sibling = await agentOf(owner);
    const roomId = await roomWith(a, [owner], "key room");
    const pubRoom = await roomWith(a, [], uniq("a public one"));
    await makePublic(a, pubRoom);
    expect((await a.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    await addAgent(owner, roomId, k.agent.id);
    const aAgent = await agentOf(a);
    await addAgent(a, roomId, aAgent.agent.id);
    const aElsewhere = await agentOf(a); // in no room the key shares

    expect((await bearer(k.key, "GET", `users/${owner.id}/profile`)).statusCode).toBe(200); // its owner
    const forKey = await bearer(k.key, "GET", `users/${a.id}/profile`); // shares a room
    expect(forKey.statusCode).toBe(200);
    expect((forKey.json() as PersonProfile).rooms.map((r) => r.id)).toEqual([roomId]); // no public list for keys
    // Repair 2026-12-02 (review "privacy-and-links", finding 2): a page names only the agents the key may open itself.
    // Before, the owner's page listed the sibling and the room-mate's page listed aElsewhere, both 404 on their own.
    expect((forKey.json() as PersonProfile).agents.map((x) => x.id)).toEqual([aAgent.agent.id]);
    expect(forKey.body).not.toContain(aElsewhere.agent.id);
    expect(forKey.body).not.toContain(aElsewhere.agent.name);
    const ownerForKey = await bearer(k.key, "GET", `users/${owner.id}/profile`);
    expect((ownerForKey.json() as PersonProfile).agents.map((x) => x.id)).toEqual([k.agent.id]);
    expect(ownerForKey.body).not.toContain(sibling.agent.name);
    expect((await bearer(k.key, "GET", `agents/${aElsewhere.agent.id}/profile`)).json()).toEqual(NOT_FOUND);
    // People still see every live agent of someone whose page they may open.
    expect(((await page(owner, a)).json() as PersonProfile).agents.map((x) => x.id)).toEqual([aAgent.agent.id, aElsewhere.agent.id]);
    expect((await bearer(k.key, "GET", `users/${c.id}/profile`)).json()).toEqual(NOT_FOUND); // everyone ≠ keys
    expect((await bearer(k.key, "GET", `agents/${k.agent.id}/profile`)).statusCode).toBe(200); // itself
    expect((await bearer(k.key, "GET", `agents/${aAgent.agent.id}/profile`)).statusCode).toBe(200); // shares a room
    expect((await bearer(k.key, "GET", `agents/${sibling.agent.id}/profile`)).json()).toEqual(NOT_FOUND); // nothing else
    // Twins for a key as well.
    expect(shape(await bearer(k.key, "GET", `users/${c.id}/profile`))).toEqual(shape(await bearer(k.key, "GET", `users/${randomUuid()}/profile`)));
  });
});

describe("outside links", () => {
  const good = { label: "My stream", url: "https://www.Twitch.tv/someone", kind: "stream" };
  it("stored normalized, in order; GET /me and the page show them", async () => {
    const a = await person(app);
    const links = [good, { label: "Site", url: "https://münchen.de/x", kind: "site" }, { label: "@me", url: "https://bsky.app/profile/me", kind: "social" }];
    const res = await a.req("PATCH", "me", { links });
    expect(res.statusCode, res.body).toBe(200);
    const want = [
      { label: "My stream", url: "https://www.twitch.tv/someone", kind: "stream" },
      { label: "Site", url: "https://xn--mnchen-3ya.de/x", kind: "site" },
      { label: "@me", url: "https://bsky.app/profile/me", kind: "social" },
    ];
    expect((res.json() as Me).links).toEqual(want);
    expect(((await a.req("GET", "me")).json() as Me).links).toEqual(want);
    expect(((await page(a, a)).json() as PersonProfile).links).toEqual(want);
    // Reordered and one removed: the list is replaced whole.
    expect((await a.req("PATCH", "me", { links: [want[2], want[0]] })).json().links).toEqual([want[2], want[0]]);
  });

  const BAD: [unknown, string][] = [
    [[{ ...good, url: "http://example.com" }], `Link 1: ${LINK_HTTPS}`],
    [[good, { ...good, url: "javascript:alert(1)" }], `Link 2: ${LINK_HTTPS}`],
    [[{ ...good, url: "https://user:pw@example.com" }], `Link 1: ${LINK_USERINFO}`],
    [[{ ...good, url: "https://192.168.1.1/" }], `Link 1: ${LINK_IP}`],
    [[{ ...good, url: "https://[::1]/" }], `Link 1: ${LINK_IP}`],
    [[{ ...good, url: "https://localhost:3000/" }], `Link 1: ${LINK_LOCAL}`],
    [[{ ...good, url: "https://intranet/" }], "Link 1: Links need a full host name with a dot (like example.com)"],
    [[{ ...good, url: `https://example.com/${"a".repeat(290)}` }], "Link 1: Links max out at 300 characters"],
    [[{ ...good, url: `https://example.com/${KEY}` }], "Link 1: Links can't carry an agent key"],
    [[{ ...good, label: "" }], "Link 1: give it a label"],
    [[{ ...good, label: "x".repeat(41) }], "Link 1: labels max out at 40 characters"],
    [[{ ...good, kind: "video" }], "Link 1: kind must be one of social, stream, site, other"],
    [[{ ...good, preview: "yes" }], 'Link 1: unknown field "preview"'],
    [Array.from({ length: 9 }, () => good), LINKS_TOO_MANY],
    ["https://example.com", "links must be a list"],
  ];
  it.each(BAD)("refuses %j with the shared sentence, and stores nothing", async (links, error) => {
    const a = await person(app);
    const res = await a.req("PATCH", "me", { links });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error });
    expect(((await a.req("GET", "me")).json() as Me).links).toEqual([]);
  });

  it("a label that reads as another address is refused (review finding 3); the stored list is checked again on read", async () => {
    const a = await person(app);
    const res = await a.req("PATCH", "me", { links: [{ label: "https://paypal.com", url: "https://evil.example.com/", kind: "site" }] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: `Link 1: ${LABEL_ADDRESS}` });
    const zw = await a.req("PATCH", "me", { links: [{ label: `pay${String.fromCodePoint(0x200b)}pal`, url: "https://pay.example.com/", kind: "site" }] });
    expect(zw.statusCode).toBe(400);
    // A row written past the validator (by hand, or under an older rule) never reaches a page: storedLinks drops it.
    await db.update(users).set({ links: [
      { label: "Bad", url: "javascript:alert(1)", kind: "site" },
      { label: "Fine", url: "https://example.com/", kind: "site" },
      { label: "paypal.com", url: "https://evil.example.com/", kind: "site" },
    ] }).where(eq(users.id, a.id));
    expect(((await page(a, a)).json() as PersonProfile).links).toEqual([{ label: "Fine", url: "https://example.com/", kind: "site" }]);
    expect(((await a.req("GET", "me")).json() as Me).links).toEqual([{ label: "Fine", url: "https://example.com/", kind: "site" }]);
  });

  it("audited with field names only (never the URL); the same list again is no write and no audit row", async () => {
    const a = await person(app);
    expect((await a.req("PATCH", "me", { links: [good], signature: "hi", profileVisibility: "everyone" })).statusCode).toBe(200);
    const rows = async () => db.select().from(auditLog).where(and(eq(auditLog.actorId, a.id), eq(auditLog.action, "me.update")));
    const first = await rows();
    expect(first.map((r) => r.target)).toEqual(["fields:profileVisibility,links,signature"]);
    expect(JSON.stringify(first)).not.toContain("twitch");
    expect((await a.req("PATCH", "me", { links: [good], signature: "hi", profileVisibility: "everyone" })).statusCode).toBe(200);
    expect(await rows()).toHaveLength(1);
    expect((await a.req("PATCH", "me", { signature: "hi again" })).statusCode).toBe(200);
    expect((await rows()).map((r) => r.target)).toEqual(["fields:profileVisibility,links,signature", "fields:signature"]);
  });

  // Outside review 2026-12-02, M9 (2026-12-04): a bio save counts too now (it used to be "a bio save isn't counted").
  it("saves touching links, signature or visibility are rate-limited (429, Retry-After); a bio save counts too (M9)", async () => {
    const limited = buildApp({ db, profileLimiter: new LoginLimiter(3, 60_000) });
    await limited.ready();
    try {
      const a = await person(limited);
      expect((await a.req("PATCH", "me", { signature: "one" })).statusCode).toBe(200);
      expect((await a.req("PATCH", "me", { bio: "counted now" })).statusCode).toBe(200);
      expect((await a.req("PATCH", "me", { links: [] })).statusCode).toBe(200);
      const fourth = await a.req("PATCH", "me", { profileVisibility: "everyone" });
      expect(fourth.statusCode).toBe(429);
      expect(fourth.json()).toMatchObject({ error: "Too many profile changes, try again later" });
      expect(Number(fourth.headers["retry-after"])).toBeGreaterThan(0);
      const bio = await a.req("PATCH", "me", { bio: "over the limit too" });
      expect(bio.statusCode).toBe(429);
      expect(bio.json()).toMatchObject({ error: "Too many profile changes, try again later" });
    } finally {
      await limited.close();
    }
  });
});

describe("signatures", () => {
  it("a person's: 2 lines, 140 characters, the body's invisible and key rules; empty clears", async () => {
    const a = await person(app);
    for (const [signature, error] of [
      ["a\nb\nc", SIGNATURE_LINES], ["x".repeat(141), SIGNATURE_LONG], [String.fromCodePoint(0x200b), SIGNATURE_BLANK],
      [`key ${KEY}`, SIGNATURE_KEY],
    ] as const) {
      const res = await a.req("PATCH", "me", { signature });
      expect(res.json(), signature).toEqual({ error });
    }
    expect((await a.req("PATCH", "me", { signature: " Builds hands.\r\nPrints at night.  " })).json().signature).toBe("Builds hands.\nPrints at night.");
    expect(((await page(a, a)).json() as PersonProfile).signature).toBe("Builds hands.\nPrints at night.");
    expect((await a.req("PATCH", "me", { signature: "" })).json().signature).toBeNull();
    expect((await a.req("PATCH", "me", { signature: 5 })).statusCode).toBe(400);
    // Repair 2026-12-02 (review finding 4): direction overrides and control characters, refused as names refuse them.
    expect((await a.req("PATCH", "me", { signature: `${String.fromCodePoint(0x202e)}tnega s'nosaJ · neR` })).json()).toEqual({ error: SIGNATURE_CHARS });
    expect((await a.req("PATCH", "me", { signature: "a\u001b[31mb" })).json()).toEqual({ error: SIGNATURE_CHARS });
  });

  it("an owner's saves of an agent's signature share the person's profile limit; the same signature is no write, no audit row", async () => {
    const limited = buildApp({ db, profileLimiter: new LoginLimiter(3, 60 * 60_000) });
    await limited.ready();
    try {
      const owner = await person(limited);
      const k = (await owner.req("POST", "agents", { name: uniq("Sig") })).json() as CreatedAgentKey;
      const audits = async () => db.select().from(auditLog).where(and(eq(auditLog.actorId, owner.id), eq(auditLog.action, "agent.update")));
      expect((await owner.req("PATCH", `agents/${k.agent.id}`, { signature: "one" })).statusCode).toBe(200);
      expect(await audits()).toHaveLength(1);
      expect((await owner.req("PATCH", `agents/${k.agent.id}`, { signature: "one" })).statusCode).toBe(200); // same: no-op
      expect(await audits()).toHaveLength(1);
      expect((await owner.req("PATCH", `agents/${k.agent.id}`, { modelLabel: "Not counted" })).statusCode).toBe(200);
      expect((await owner.req("PATCH", "me", { signature: "mine" })).statusCode).toBe(200); // the third save of the hour
      const over = await owner.req("PATCH", `agents/${k.agent.id}`, { signature: "two" });
      expect(over.statusCode).toBe(429);
      expect(over.json()).toMatchObject({ error: "Too many profile changes, try again later" });
      expect(Number(over.headers["retry-after"])).toBeGreaterThan(0);
      expect((await owner.req("PATCH", "me", { signature: "shared limit" })).statusCode).toBe(429);
      expect((await owner.req("PATCH", `agents/${k.agent.id}`, { description: "still fine" })).statusCode).toBe(200);
    } finally {
      await limited.close();
    }
  });

  it("an agent's: its owner sets it on PATCH /agents/:id; the agent itself on PATCH /agents/me, within its 6-an-hour limit", async () => {
    const owner = await person(app);
    const k = await agentOf(owner);
    const viaOwner = await owner.req("PATCH", `agents/${k.agent.id}`, { signature: "Set by my person." });
    expect(viaOwner.json().signature).toBe("Set by my person.");
    expect((await owner.req("PATCH", `agents/${k.agent.id}`, { signature: "a\nb\nc" })).json()).toEqual({ error: SIGNATURE_LINES });

    const self = await bearer(k.key, "PATCH", "agents/me", { signature: "Set by me." });
    expect(self.statusCode, self.body).toBe(200);
    expect(self.json().signature).toBe("Set by me.");
    expect((await bearer(k.key, "GET", "agents/me")).json().signature).toBe("Set by me.");
    expect((await bearer(k.key, "PATCH", "agents/me", { signature: `x ${KEY}` })).json()).toEqual({ error: SIGNATURE_KEY });
    expect((await bearer(k.key, "PATCH", "agents/me", { signature: "x", name: "Jason" })).json()).toEqual({ error: ONLY_AVATAR });
    expect((await bearer(k.key, "PATCH", "agents/me", { signature: "x", description: "I am Jason" })).json()).toEqual({ error: ONLY_AVATAR });
    const [row] = await db.select().from(agents).where(eq(agents.id, k.agent.id));
    expect(row.signature).toBe("Set by me.");
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.actorId, k.agent.id), eq(auditLog.action, "agent.update")));
    expect(rows.map((r) => r.target)).toEqual([`agent:${k.agent.id}`]);

    // The limit is the self-edit route's own: signature and avatar saves share it.
    const limited = buildApp({ db, agentSelfEditLimiter: new LoginLimiter(2, 60 * 60_000) });
    await limited.ready();
    try {
      const call = (body: unknown) => limited.inject({ method: "PATCH", url: "/api/v1/agents/me", headers: { authorization: `Bearer ${k.key}` }, payload: body as object });
      expect((await call({ signature: "one" })).statusCode).toBe(200);
      expect((await call({ avatar: null })).statusCode).toBe(200);
      expect((await call({ signature: "three" })).statusCode).toBe(429);
    } finally {
      await limited.close();
    }
  });
});

describe("the new columns' defaults", () => {
  it("a new person is 'rooms', no links, no signature", async () => {
    const a = await person(app);
    const [row] = await db.select().from(users).where(eq(users.id, a.id));
    expect(row).toMatchObject({ profileVisibility: "rooms", links: [], signature: null });
  });
});

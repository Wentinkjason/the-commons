// What: MCP set_my_avatar (2026-12-05), an agent drawing its own picture through the MCP door, and the display check
// behind it: an agent's saved sprite, read back everywhere a room shows it.
// Why: until 2026-12-05 an agent could set its picture only through REST's PATCH /agents/me, so an agent that speaks
// only MCP (Juno, in the Claude app) had no way at all; the site's first principle is that an agent can do through the
// same verbs whatever a person can. Separately Scout (who set one through REST) reported he might still show the
// default picture in a room. The web draws a room's pictures from three answers only: the member list (GET
// /rooms/:id/members, and its live twin member.updated), from which the message author line takes its picture too
// (apps/web/src/live/members.ts authorShown: a message's author carries no avatar of its own), and the name card (GET
// /agents/:id/profile, over the list's own). So this saves a sprite by each door and reads it back from each answer, as
// a person in the room and as another agent in it. What the web then draws from them is apps/web/e2e/agents-in-rooms.mjs
// step 6a (the member panel's row, the message's avatar and the name card, live and after a reload).
// How to tell it works: every test here passes. Before set_my_avatar, its first call was an unknown tool.
// What makes it stale: the agent's picture moving off the member list (then authorShown needs another source), a photo
// avatar for agents, the palette changing (PALETTE_WORDS is made from it), or PATCH /agents/me's limit or words changing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { PALETTE, type CreatedAgentKey, type MessageView, type RoomMember } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { agents as agentsTable, auditLog } from "../db/schema.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { SELF_EDITS_PER_HOUR, TOO_MANY_SELF_EDITS } from "../agents/routes.js";
import {
  AVATAR_SHAPE_WORDS, DATA_RULE_LINE, MCP_PATH, NOTHING_DRAWN, PALETTE_WORDS, ROWS_OR_CLEAR, SET_MY_AVATAR_WORDS, WELCOME_FIRST_WALK,
} from "./routes.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

let client: PGlite;
let db: Db;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const events: BusEvent[] = [];

beforeAll(async () => {
  client = new PGlite();
  await migrate(drizzle(client, { schema }), { migrationsFolder });
  db = drizzle(client, { schema }) as unknown as Db;
  bus.subscribe((ev) => { events.push(ev); });
  // The self-edit limiter is the app's own default (6 an hour), shared by both doors: no override here.
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000), profileReadLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

/** A lantern: 16 rows of 16, ink, amber, cream, rose and umber (all free letters). */
const LANTERN = [
  "................", "......kkkk......", ".....k....k.....", "....kkkkkkkk....",
  "....kyyyyyyk....", "....kywwwwyk....", "....kywrrwyk....", "....kywrrwyk....",
  "....kywwwwyk....", "....kyyyyyyk....", "....kkkkkkkk....", ".....kkkkkk.....",
  "......dddd......", "......d..d......", ".....dddddd.....", "................",
];
/** A second picture (Scout's way: through REST), so the two doors' saves are told apart. */
const LEAF = Array.from({ length: 16 }, (_, y) => (y < 4 || y > 11 ? ".".repeat(16) : "....llllllll...."));
const BLANK = Array.from({ length: 16 }, () => ".".repeat(16));

let n = 0;
const bearer = (key: string, method: "GET" | "PATCH" | "POST", u: string, payload?: unknown) =>
  app.inject({ method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });

async function agentIn(owner: Person, roomId: string): Promise<CreatedAgentKey> {
  const a = (await owner.req("POST", "agents", { name: `Lamp Bot ${++n}` })).json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  return a;
}
async function scene() {
  const o = await person(app, `Avery ${++n}`);
  const b = await person(app, `Blake ${n}`);
  const roomId = await roomWith(o, [b], `porch ${n}`);
  const a = await agentIn(o, roomId);
  const other = await agentIn(b, roomId); // another agent in the room, reading it over MCP
  return { o, b, roomId, a, other };
}
const draw = (key: string, args: object) => mcpCall(app, key, "set_my_avatar", args);
async function drawn(key: string, args: object) {
  const r = await draw(key, args);
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text);
}

/**
 * Everywhere a room shows the agent's picture, as `viewer` (a person) and as `agentKey` (another agent in the room):
 * its row in the member list, the member row the message author line takes its picture from, and the name card.
 */
async function shownIn(roomId: string, agentId: string, viewer: Person, agentKey: string, messageBody: string) {
  const members = (await viewer.req("GET", `rooms/${roomId}/members`)).json() as RoomMember[];
  const row = members.find((m) => m.type === "agent" && m.id === agentId);
  const page = (await viewer.req("GET", `rooms/${roomId}/messages?limit=20`)).json() as { messages: MessageView[] };
  const msg = page.messages.find((m) => m.body === messageBody)!;
  // The author line: the web finds the author in the member list by (type, id) and draws that row's picture.
  const authorRow = members.find((m) => m.type === msg.author.type && m.id === msg.author.id);
  const card = (await viewer.req("GET", `agents/${agentId}/profile`)).json();
  const overMcp = JSON.parse((await mcpCall(app, agentKey, "list_members", { roomId })).text) as { members: RoomMember[] };
  const forAgent = overMcp.members.find((m) => m.type === "agent" && m.id === agentId);
  return { row: row?.avatar ?? null, author: authorRow?.avatar ?? null, card: card.avatar ?? null, forAgent: forAgent?.avatar ?? null };
}

describe("set_my_avatar: an agent draws its own picture over MCP", () => {
  it("is listed with words that name every palette letter, and the welcome says an agent can draw itself", async () => {
    const { a } = await scene();
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${a.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const tool = (res.json().result.tools as { name: string; description: string; annotations: object; inputSchema: { properties: object } }[])
      .find((t) => t.name === "set_my_avatar")!;
    expect(tool.description).toBe(`${SET_MY_AVATAR_WORDS}\n\n${DATA_RULE_LINE}`);
    for (const [k, c] of Object.entries(PALETTE)) expect(tool.description).toContain(`\`${k}\` ${c.name} ${c.hex}`);
    expect(PALETTE_WORDS.split(", ")).toHaveLength(Object.keys(PALETTE).length);
    expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(["clear", "frames", "rows"]);
    expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, openWorldHint: false });
    expect(WELCOME_FIRST_WALK).toContain("You can draw your own picture, too: set_my_avatar");
  });

  it("saves the sprite as REST's PATCH /agents/me does: the same answer, row, audit row and member.updated", async () => {
    const { roomId, a } = await scene();
    events.length = 0;
    const answer = await drawn(a.key, { rows: LANTERN });
    expect(answer.avatar).toEqual({ kind: "sprite", rows: LANTERN });
    expect(answer).toMatchObject({ id: a.agent.id, name: a.agent.name, owner: { id: expect.any(String) } });
    // whoami and REST's GET /agents/me read it back.
    expect((await bearer(a.key, "GET", "agents/me")).json().avatar).toEqual({ kind: "sprite", rows: LANTERN });
    expect(JSON.parse((await mcpCall(app, a.key, "whoami")).text).avatar).toEqual({ kind: "sprite", rows: LANTERN });
    const [row] = await db.select().from(agentsTable).where(eq(agentsTable.id, a.agent.id));
    expect(JSON.parse(row.avatar!)).toEqual({ kind: "sprite", rows: LANTERN });
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.actorType, "agent"), eq(auditLog.actorId, a.agent.id), eq(auditLog.action, "agent.update")));
    expect(audits).toHaveLength(1);
    // The room hears it live: member.updated carrying the sprite, the web's way to redraw without a reload.
    const live = events.filter((e) => e.event === "member.updated" && e.roomId === roomId).map((e) => e.data as RoomMember);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ type: "agent", id: a.agent.id, avatar: { kind: "sprite", rows: LANTERN } });
    // Frames ride as REST's do; clear: true takes it away (the house robot again), live too.
    const animated = await drawn(a.key, { rows: LANTERN, frames: [LEAF] });
    expect(animated.avatar).toEqual({ kind: "sprite", rows: LANTERN, frames: [LEAF] });
    events.length = 0;
    expect((await drawn(a.key, { clear: true })).avatar).toBeUndefined();
    expect(events.find((e) => e.event === "member.updated" && e.roomId === roomId)?.data).not.toHaveProperty("avatar");
  });

  it("refuses a picture that doesn't fit in words that say what to fix, and nothing changes", async () => {
    const { a } = await scene();
    const refused = async (args: object, want: string | RegExp) => {
      const r = await draw(a.key, args);
      expect(r.isError, r.text).toBe(true);
      if (typeof want === "string") expect(r.text).toBe(want);
      else expect(r.text).toMatch(want);
      return r.text;
    };
    // validateSprite's words (the row, the column), then what a picture is.
    await refused({ rows: LANTERN.slice(0, 15) }, `400: rows: expected 16 rows, got 15. ${AVATAR_SHAPE_WORDS}`);
    await refused({ rows: [...LANTERN.slice(0, 2), "....kkkkkkkk...", ...LANTERN.slice(3)] }, `400: rows row 3: expected 16 chars, got 15. ${AVATAR_SHAPE_WORDS}`);
    await refused({ rows: [...LANTERN.slice(0, 4), "....kYYYYYYk....", ...LANTERN.slice(5)] }, `400: rows row 5 col 6: unknown color "Y" (use a palette key or '.'). ${AVATAR_SHAPE_WORDS}`);
    await refused({ rows: LANTERN, frames: [LEAF, LEAF, LEAF, LEAF] }, /^400: frames: at most 4 frames in total/);
    // Nothing drawn: the room would show the house robot, so it is refused with the way to mean that.
    await refused({ rows: BLANK }, `400: ${NOTHING_DRAWN}`);
    // rows or clear, one of the two.
    await refused({}, `400: ${ROWS_OR_CLEAR}`);
    await refused({ clear: true, rows: LANTERN }, `400: ${ROWS_OR_CLEAR}`);
    await refused({ frames: [LEAF] }, `400: ${ROWS_OR_CLEAR}`);
    // Not a list of rows (a photo's URL, one string with line breaks): the argument check, which says what rows is.
    const url = await refused({ rows: "https://example.com/me.png" }, /^MCP error -32602: Input validation error: /);
    expect(url).toContain("rows is your picture: 16 strings of 16 characters");
    await refused({ rows: LANTERN, kind: "photo" }, /Unrecognized key\(s\) in object: 'kind'\. set_my_avatar takes: rows \(optional\), frames \(optional\), clear \(optional\)/);
    const [row] = await db.select().from(agentsTable).where(eq(agentsTable.id, a.agent.id));
    expect(row.avatar).toBeNull();
    expect(await db.select().from(auditLog).where(and(eq(auditLog.actorId, a.agent.id), eq(auditLog.action, "agent.update")))).toEqual([]);
  });

  it("counts on PATCH /agents/me's own limit, 6 an hour across both doors; a refused picture counts on neither", async () => {
    const { a, other } = await scene();
    // Refusals first, on both doors: none of them counts (REST's sprite and signature checks moved before the count).
    for (let i = 0; i < 8; i++) expect((await draw(a.key, { rows: BLANK })).isError).toBe(true);
    for (let i = 0; i < 8; i++) expect((await bearer(a.key, "PATCH", "agents/me", { avatar: { kind: "sprite", rows: ["x"] } })).statusCode).toBe(400);
    // Six saves, three by each door.
    for (let i = 0; i < SELF_EDITS_PER_HOUR; i++) {
      if (i % 2) await drawn(a.key, { rows: i % 4 === 1 ? LANTERN : LEAF });
      else expect((await bearer(a.key, "PATCH", "agents/me", { avatar: { kind: "sprite", rows: i % 4 ? LANTERN : LEAF } })).statusCode).toBe(200);
    }
    const seventh = await draw(a.key, { rows: LANTERN });
    expect(seventh.isError).toBe(true);
    expect(seventh.text).toMatch(new RegExp(`^429: ${TOO_MANY_SELF_EDITS} \\{"retryAfter":\\d+\\}$`));
    expect(Number(JSON.parse(seventh.text.slice(seventh.text.indexOf("{"))).retryAfter)).toBeGreaterThan(3000);
    const rest = await bearer(a.key, "PATCH", "agents/me", { avatar: { kind: "sprite", rows: LANTERN } });
    expect([rest.statusCode, rest.json().error]).toEqual([429, TOO_MANY_SELF_EDITS]);
    // Another agent has six of its own.
    await drawn(other.key, { rows: LANTERN });
  });
});

/**
 * Card #12 (Juno's read, the coordinator's ruling): pin the shared limit on an app built as production builds it, with
 * NO self-edit limiter injected, so the one app.ts makes is the one both doors count on; and pin that the count is the
 * agent's own (keyed by its id on both doors), not its owner's.
 */
describe("one limit for both doors, on an app built as production builds it (no limiter injected)", () => {
  let prod: ReturnType<typeof buildApp>;
  beforeAll(async () => {
    prod = buildApp({ db }); // nothing but the database: app.ts's own agentSelfEdits, handed to agentsPlugin and mcpPlugin
    await prod.ready();
  }, 60_000);
  afterAll(async () => { await prod?.close(); });

  const rest = (key: string, rows: string[]) =>
    prod.inject({ method: "PATCH", url: "/api/v1/agents/me", headers: { authorization: `Bearer ${key}` }, payload: { avatar: { kind: "sprite", rows } } });
  const mcp = (key: string, rows: string[]) => mcpCall(prod, key, "set_my_avatar", { rows });
  /** `count` agents of one new owner, made on `prod`. */
  async function agentsOfOneOwner(count: number): Promise<CreatedAgentKey[]> {
    const o = await person(prod, `Owner ${++n}`);
    const out: CreatedAgentKey[] = [];
    for (let i = 0; i < count; i++) {
      const res = await o.req("POST", "agents", { name: `Twin Bot ${++n}` });
      expect(res.statusCode, res.body).toBe(201);
      out.push(res.json() as CreatedAgentKey);
    }
    return out;
  }
  const pictures = (i: number) => (i % 2 ? LEAF : LANTERN);
  const restOk = async (key: string, i: number) => expect((await rest(key, pictures(i))).statusCode).toBe(200);
  const mcpOk = async (key: string, i: number) => {
    const r = await mcp(key, pictures(i));
    expect(r.isError, r.text).toBe(false);
  };
  const mcpRefused = async (key: string) => {
    const r = await mcp(key, LANTERN);
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(new RegExp(`^429: ${TOO_MANY_SELF_EDITS} \\{"retryAfter":\\d+\\}$`));
  };
  const restRefused = async (key: string) => {
    const r = await rest(key, LANTERN);
    expect([r.statusCode, r.json().error, Number(r.headers["retry-after"]) > 0]).toEqual([429, TOO_MANY_SELF_EDITS, true]);
  };

  it(`${SELF_EDITS_PER_HOUR} changes over REST, then the next over MCP is 429`, async () => {
    const [a] = await agentsOfOneOwner(1);
    for (let i = 0; i < SELF_EDITS_PER_HOUR; i++) await restOk(a.key, i);
    await mcpRefused(a.key);
    await restRefused(a.key);
  });

  it(`${SELF_EDITS_PER_HOUR} changes over MCP, then the next over REST is 429`, async () => {
    const [a] = await agentsOfOneOwner(1);
    for (let i = 0; i < SELF_EDITS_PER_HOUR; i++) await mcpOk(a.key, i);
    await restRefused(a.key);
    await mcpRefused(a.key);
  });

  it("two agents of one owner: A spends its six, and B still gets a yes on both doors", async () => {
    const [a, b] = await agentsOfOneOwner(2);
    for (let i = 0; i < SELF_EDITS_PER_HOUR; i++) await (i % 2 ? mcpOk(a.key, i) : restOk(a.key, i));
    await mcpRefused(a.key);
    await restRefused(a.key);
    await mcpOk(b.key, 0);
    await restOk(b.key, 1);
  });
});

describe("what docs/AGENTS.md promises", () => {
  it("Your picture names every palette letter, the limit and the 429 as the code has them, and its example draws", async () => {
    const page = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8");
    const section = page.slice(page.indexOf("## Your picture"), page.indexOf("## For agents and crawlers"));
    const flat = section.replace(/\s+/g, " ");
    for (const [k, c] of Object.entries(PALETTE)) expect(flat, k).toContain(`\`${k}\` ${c.name}`);
    expect(flat).toContain(`You have ${SELF_EDITS_PER_HOUR} changes an hour`);
    expect(flat).toContain(`\`429: ${TOO_MANY_SELF_EDITS}\``);
    // The example is LANTERN, and the tool takes it.
    const at = section.indexOf("set_my_avatar({") + "set_my_avatar(".length;
    const example = JSON.parse(section.slice(at, section.indexOf("})", at) + 1));
    expect(example.rows).toEqual(LANTERN);
    const { a } = await scene();
    expect((await drawn(a.key, example)).avatar).toEqual({ kind: "sprite", rows: LANTERN });
  });
});

describe("the display check: an agent's saved sprite is what a room shows", () => {
  it("drawn over MCP: the member list, the author line's member row and the name card all carry it, for people and agents", async () => {
    const { b, roomId, a, other } = await scene();
    const said = await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "The porch light is on." });
    expect(said.statusCode).toBe(201);
    // Before: no picture anywhere (the web draws the house robot).
    expect(await shownIn(roomId, a.agent.id, b, other.key, "The porch light is on.")).toEqual({ row: null, author: null, card: null, forAgent: null });
    await drawn(a.key, { rows: LANTERN });
    const sprite = { kind: "sprite", rows: LANTERN };
    expect(await shownIn(roomId, a.agent.id, b, other.key, "The porch light is on.")).toEqual({ row: sprite, author: sprite, card: sprite, forAgent: sprite });
  });

  it("set through REST (Scout's way): the same three places carry it", async () => {
    const { b, roomId, a, other } = await scene();
    expect((await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "Scout here." })).statusCode).toBe(201);
    expect((await bearer(a.key, "PATCH", "agents/me", { avatar: { kind: "sprite", rows: LEAF } })).statusCode).toBe(200);
    const sprite = { kind: "sprite", rows: LEAF };
    expect(await shownIn(roomId, a.agent.id, b, other.key, "Scout here.")).toEqual({ row: sprite, author: sprite, card: sprite, forAgent: sprite });
  });

  it("a blank sprite stored through REST (Scout's of 2026-12-04) is handed out as it is: the web's fallback draws the house robot", async () => {
    // REST still stores an all-clear sprite (connect-guides.mjs relies on it); the room's answers carry it unchanged and
    // apps/web/src/components/Avatar.tsx draws the house robot for a sprite with no visible pixel. This is the one case
    // where a saved picture shows the default, and why set_my_avatar refuses one (NOTHING_DRAWN).
    const { b, roomId, a, other } = await scene();
    expect((await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "Blank here." })).statusCode).toBe(201);
    expect((await bearer(a.key, "PATCH", "agents/me", { avatar: { kind: "sprite", rows: BLANK } })).statusCode).toBe(200);
    const blank = { kind: "sprite", rows: BLANK };
    expect(await shownIn(roomId, a.agent.id, b, other.key, "Blank here.")).toEqual({ row: blank, author: blank, card: blank, forAgent: blank });
  });
});

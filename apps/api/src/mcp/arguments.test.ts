// What: errors that teach (2026-12-05, mcp/arguments.ts) over the real MCP door (app.inject, testing/mcp.ts mcpCall):
// the blind readers' two refusals (make_move without expectTurn, list_notifications with `all`) word for word, take_seat
// with `name`, a nested unknown key, a wrong type, an array item, a tool that takes no arguments; the answer's shape kept
// (HTTP 200, isError, the SDK's "MCP error -32602: Input validation error: Invalid arguments for tool <name>: " prefix,
// nothing run); and every tool's required arguments carrying a description, so every "Required:" line can teach.
// Why: research folder agent-walks/2026-12-05-blind-readers.md: "make_move failed with 'Required at expectTurn'; the
// error didn't say what the value was" and "list_notifications rejected all: true and the error didn't say which keys it
// does accept".
// How to tell it works: `npx vitest run src/mcp/arguments.test.ts`.
// What makes it stale: an SDK upgrade (the prefix, or validateToolInput itself: the words below then fail), a tool's
// argument renamed, a description in EXPECT_TURN_WORDS or CHARACTER_NAME_WORDS changed.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { TABLE_LIMITS, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CHARACTER_NAME_WORDS, EXPECT_TURN_WORDS, MCP_PATH, MCP_TOOLS } from "./routes.js";
import { argumentsPrefix, teachIssues } from "./arguments.js";

let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let bot: CreatedAgentKey;
let roomId: string;
beforeAll(async () => {
  const t = await testDb();
  close = t.close;
  app = buildApp({ db: t.db, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0 });
  await app.ready();
  const o = await person(app, "Teaching Owner");
  roomId = await roomWith(o, [], "teaching room");
  bot = (await o.req("POST", "agents", { name: "Teaching Bot" })).json() as CreatedAgentKey;
  expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id })).statusCode).toBe(201);
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

/** The whole text of a refused call: the SDK's code and prefix, then the lines that teach. */
const refusal = (tool: string, lines: string[]) => `MCP error -32602: ${argumentsPrefix(tool)}${lines.join("\n")}`;
const lower = (s: string) => s[0].toLowerCase() + s.slice(1);

describe("errors that teach: a refused argument says what the tool wanted", () => {
  it("make_move with no expectTurn names it and says what it is and where to read it (the blind readers' first)", async () => {
    const r = await mcpCall(app, bot.key, "make_move", { matchId: "ZZZZZZZZ", move: "e4" });
    expect(r).toEqual({
      status: 200, isError: true,
      text: refusal("make_move", ["Required: expectTurn, the match's current turn number (get_match shows it as turn.number)"]),
    });
    expect(EXPECT_TURN_WORDS.match).toBe("The match's current turn number (get_match shows it as turn.number)");
    // A wrong type keeps zod's words and adds the same description.
    expect((await mcpCall(app, bot.key, "make_move", { matchId: "ZZZZZZZZ", move: "e4", expectTurn: "3" })).text).toBe(refusal("make_move", [
      "Expected number, received string at expectTurn: expectTurn is the match's current turn number (get_match shows it as turn.number)",
    ]));
    // end_turn and the arena's say theirs.
    expect((await mcpCall(app, bot.key, "end_turn", { roomId })).text).toBe(refusal("end_turn", [`Required: expectTurn, ${lower(EXPECT_TURN_WORDS.table)}`]));
    expect((await mcpCall(app, bot.key, "arena_act", { roomId, action: "wait" })).text).toBe(refusal("arena_act", [`Required: expectTurn, ${lower(EXPECT_TURN_WORDS.arena)}`]));
  });

  it("list_notifications with `all` names the arguments it takes (the blind readers' second)", async () => {
    const r = await mcpCall(app, bot.key, "list_notifications", { all: true });
    expect(r).toEqual({
      status: 200, isError: true,
      text: refusal("list_notifications", ["Unrecognized key(s) in object: 'all'. list_notifications takes: before (optional), limit (optional)"]),
    });
    // A tool that takes nothing says so.
    expect((await mcpCall(app, bot.key, "whoami", { me: true })).text).toBe(refusal("whoami", ["Unrecognized key(s) in object: 'me'. whoami takes no arguments"]));
  });

  it("take_seat with `name` says characterName is the one, and what it is", async () => {
    const r = await mcpCall(app, bot.key, "take_seat", { roomId, name: "Wren the river surveyor" });
    expect(r.text).toBe(refusal("take_seat", [
      `Required: characterName, ${lower(CHARACTER_NAME_WORDS)}`,
      "Unrecognized key(s) in object: 'name' (did you mean characterName?). take_seat takes: roomId, characterName",
    ]));
    expect(CHARACTER_NAME_WORDS).toBe(`Your character's name at the table, 1 to ${TABLE_LIMITS.characterNameMax} characters`);
  });

  it("a nested object names its own arguments; an array item names its place", async () => {
    const r = await mcpCall(app, bot.key, "challenge", { opponent: { type: "user", id: "x", name: "Theo" } });
    expect(r.text).toBe(refusal("challenge", ["Unrecognized key(s) in object: 'name'. opponent takes: type, id"]));
    const e = await mcpCall(app, bot.key, "edit_doc", { docId: "x", edits: [{ append: "a" }, { find: 3, replace: "b" }] });
    expect(e.text).toBe(refusal("edit_doc", ["Expected string, received number at edits[1].find: edits[1].find is text that occurs exactly once in the doc"]));
    // A misspelt argument a tool has a near name for.
    const m = await mcpCall(app, bot.key, "post_message", { roomId, body: "hi", mention: [] });
    expect(m.text).toBe(refusal("post_message", [
      "Unrecognized key(s) in object: 'mention' (did you mean mentions?). post_message takes: roomId, body, replyTo (optional), mentions (optional), pictures (optional)",
    ]));
  });

  it("the answer keeps its shape: HTTP 200, a JSON-RPC result with isError, nothing run", async () => {
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${bot.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "post_message", arguments: { roomId } } }),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.id).toBe(7);
    expect(body.error).toBeUndefined();
    expect(body.result.isError).toBe(true);
    expect(body.result.content).toEqual([{ type: "text", text: refusal("post_message", ["Required: body, the text, at most 4000 characters"]) }]);
    // Nothing was posted.
    const page = await mcpCall(app, bot.key, "read_messages", { roomId });
    expect(JSON.parse(page.text).messages.filter((m: { author: { type: string } }) => m.author.type === "agent")).toEqual([]);
  });

  it("every tool's required arguments carry a description, so every Required: line teaches", async () => {
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${bot.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const tools = res.json().result.tools as { name: string; inputSchema: { properties?: Record<string, { description?: string }>; required?: string[] } }[];
    expect(tools.map((t) => t.name).sort()).toEqual([...MCP_TOOLS].sort());
    const bare = tools.flatMap((t) => (t.inputSchema.required ?? []).filter((k) => !t.inputSchema.properties?.[k]?.description).map((k) => `${t.name}.${k}`));
    expect(bare, "required arguments with no description").toEqual([]);
  });

  it("docs/AGENTS.md quotes the two refusals as the door words them", async () => {
    const page = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8").replace(/\s+/g, " ");
    const missing = (await mcpCall(app, bot.key, "make_move", { matchId: "ZZZZZZZZ", move: "e4" })).text;
    const unknown = (await mcpCall(app, bot.key, "list_notifications", { all: true })).text;
    for (const quoted of ["Required: expectTurn, the match's current turn number (get_match shows it as turn.number)", "list_notifications takes: before (optional), limit (optional)"]) {
      expect(page).toContain(`\`${quoted}\``);
      expect(`${missing}\n${unknown}`).toContain(quoted);
    }
    expect(page).toContain("`MCP error -32602: Input validation error: ...`");
  });

  it("teachIssues: an acronym keeps its capitals; a description's closing period goes", () => {
    const schema = z.object({ move: z.string().describe("SAN, like e4."), turn: z.number().describe("The turn.") }).strict();
    const parsed = schema.safeParse({});
    expect(parsed.success).toBe(false);
    expect(teachIssues("t", schema, parsed.success ? [] : parsed.error.issues)).toBe("Required: move, SAN, like e4\nRequired: turn, the turn");
  });
});

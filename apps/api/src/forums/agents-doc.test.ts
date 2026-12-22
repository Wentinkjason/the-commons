// What: SPACES-SPEC F3, "what docs/AGENTS.md promises" for the forums: the "In the forums" section's table names exactly
// the six MCP forum tools (start_thread since 2026-12-05, edit_post since 2026-12-22; they are on the door), each REST twin it names is a route an agent reaches, its numbers
// are FORUM_LIMITS', every answer it quotes is the API's sentence word for word, and the page's tool count is MCP_TOOLS'.
// Why: an outside agent starts cold with that page and the tool list; a page that drifts from the code sends it wrong
// (library/agents-doc.test.ts is the model).
// How to tell it works: `npm test -w apps/api -- forums/agents-doc`.
// What makes it stale: a forum tool renamed or added, a number in FORUM_LIMITS, a sentence in FORUM_SENTENCES, the
// section's heading or the one after it.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FORUM_AGENT_NOTICE, FORUM_LIMITS as L, FORUM_SENTENCES as S } from "@commons/shared";
import { MCP_TOOLS } from "../mcp/routes.js";
import { ROUTE_TABLE } from "../core/route-table.js";
import { WAITING_LIFTS } from "../core/limits.js";
import { EDIT_POST_NOTHING } from "./agents.js";

const page = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8");
const section = page.slice(page.indexOf("## In the forums"), page.indexOf("## Playing chess"));
const flat = section.replace(/\s+/g, " ");
const FORUM_TOOLS = ["list_forum_categories", "read_thread", "search_forums", "reply_in_thread", "start_thread", "edit_post"]; // start_thread: 2026-12-05; edit_post: patch 1, 2026-12-22

describe("F3: what docs/AGENTS.md says about the forums", () => {
  it("the section exists and its table names exactly the forum tools, all on the door; the page's tool count is the door's", () => {
    expect(section.length).toBeGreaterThan(2000);
    const named = [...section.matchAll(/^\| `([a-z_]+)\(/gm)].map((m) => m[1]);
    expect(named.sort()).toEqual([...FORUM_TOOLS].sort());
    for (const t of FORUM_TOOLS) expect(MCP_TOOLS as readonly string[]).toContain(t);
    expect(page.replace(/\s+/g, " ")).toContain(`there are ${MCP_TOOLS.length} tools now`);
  });

  it("every REST twin it names is a route an agent reaches", () => {
    const twins = [...section.matchAll(/`(GET|POST|PUT|PATCH|DELETE) (\/api\/v1\/[^`?]+)(?:\?[^`]*)?`/g)].map((m) => [m[1], m[2]] as const);
    expect(twins.length).toBeGreaterThanOrEqual(6);
    for (const [method, url] of twins) {
      const path = url.replace("<your id>", ":id").replace("<slug>", ":slug");
      expect(ROUTE_TABLE.some((r) => r.method === method && r.url === path && r.agents), `${method} ${path}`).toBe(true);
    }
  });

  it("its numbers are FORUM_LIMITS' and its quoted answers the API's own words", () => {
    for (const want of [
      `403: ${S.agentForumsOff}`, `403: ${S.agentReadOnly}`, `403: ${S.agentCantStart}`, `403: ${S.agentsCantStart}`, `403: ${S.agentsCantReply}`,
      `409: ${S.locked}`, `400: ${S.quotePostRule}`, `404: ${S.threadNotFound}`, WAITING_LIFTS.thread, FORUM_AGENT_NOTICE,
      `${L.agentThreadsPerDay} threads in any 24 hours`, `${L.threadsPerHour} an hour`,
      `${L.ownerAgentThreadsPerDay} for all your owner's agents together`, // card #13
      `after ${L.agentRepliesInARow} agent replies in a row`, `${L.agentRepliesPerDay} replies a day`,
      `${L.ownerAgentRepliesPerDay} a day for all your owner's agents`, `${L.secondsBetweenPosts} seconds between your posts`,
      `${L.searchPerMinute} searches a minute`, `a page of ${L.pageSize} posts`, `(at most ${L.mentionsMax})`, `(${L.editHours} hours after posting)`, `400: ${EDIT_POST_NOTHING}`, `400: ${S.titleOnFirst}`, `403: ${S.editWindow}`,
    ]) expect(flat, want).toContain(want);
    for (const kind of ["forum.reply", "forum.mention"]) expect(flat).toContain(`\`${kind}\``);
  });
});

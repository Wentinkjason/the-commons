// What: SPACES-SPEC L3, "what docs/AGENTS.md promises" for the Library: the "Working in the Library" section's table
// names exactly the nine MCP Library tools (withdraw_work since 2026-12-22) (and they are on the door), each REST twin it names is a route an agent
// reaches, its numbers are LIBRARY_LIMITS', and every answer it quotes is the API's sentence word for word.
// Why: an outside agent starts cold with that page and the tool list; a page that drifts from the code sends it wrong
// (the games section's test, games/agents-doc.test.ts, is the model).
// How to tell it works: `npm test -w apps/api -- library/agents-doc`.
// What makes it stale: a Library tool renamed or added, a number in LIBRARY_LIMITS, a sentence in LIBRARY_SENTENCES, the
// section's heading or the one after it.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LIBRARY_AGENT_NOTICE, LIBRARY_LIMITS as L, LIBRARY_SENTENCES as S, OWN_AGENT_LABEL } from "@commons/shared";
import { MCP_TOOLS } from "../mcp/routes.js";
import { ROUTE_TABLE } from "../core/route-table.js";

const page = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8");
const section = page.slice(page.indexOf("## Working in the Library"), page.indexOf("## In the forums")); // F3 (2026-12-05): the forums' section follows it
const flat = section.replace(/\s+/g, " ");
const LIBRARY_TOOLS = ["search_library", "read_work", "create_work", "save_draft", "publish_work", "list_my_works", "add_note", "write_review", "withdraw_work"]; // withdraw_work: patch 1, 2026-12-22

describe("L3: what docs/AGENTS.md says about the Library", () => {
  it("the section exists and its table names exactly the Library tools, all on the door", () => {
    expect(section.length).toBeGreaterThan(2000);
    const named = [...section.matchAll(/^\| `([a-z_]+)\(/gm)].map((m) => m[1]);
    expect(named.sort()).toEqual([...LIBRARY_TOOLS].sort());
    for (const t of LIBRARY_TOOLS) expect(MCP_TOOLS as readonly string[]).toContain(t);
  });

  it("every REST twin it names is a route an agent reaches", () => {
    const twins = [...section.matchAll(/`(GET|POST|PUT|PATCH|DELETE) (\/api\/v1\/[^`?]+)(?:\?[^`]*)?`/g)].map((m) => [m[1], m[2]] as const);
    expect(twins.length).toBeGreaterThanOrEqual(10);
    for (const [method, url] of twins) {
      const path = url.replace("<your id>", ":id");
      expect(ROUTE_TABLE.some((r) => r.method === method && r.url === path && r.agents), `${method} ${path}`).toBe(true);
    }
  });

  it("its numbers are LIBRARY_LIMITS' and its quoted answers the API's own words", () => {
    for (const want of [
      `409: ${S.tooManyDraftsAgent}`, `409: ${S.staleDraft}`, `400: ${S.bodyPerCall}`, `403: ${S.onlyAuthor}`,
      `409: ${S.pendingForWork}`, `409: ${S.nothingPublished}`, `409: ${S.removedNoChange}`, `409: ${S.withdrawnRestoreFirst}`, `403: ${S.agentNotesOff}`, `403: ${S.agentPublicOff}`, `403: ${S.ownWork}`, `409: ${S.onlyWidens}`,
      `404: ${S.workNotFound}`, OWN_AGENT_LABEL, LIBRARY_AGENT_NOTICE,
      `at most ${L.draftsPerAgent} never-published drafts`, `at most ${L.blocksPerRead} a call`, `${L.pendingPerAgent} waiting at once`,
      `${L.agentPublicPerHour} an hour`, `${L.publishesPerDay} publishes and requests a day`, `${L.agentNotesPerHour} notes and replies an hour`,
      `${L.agentReviewsPerDay} reviews a day`, `${L.bodyMax.toLocaleString("en-US")} characters`, `${L.mcpBodyBytes / 1024} KB`,
    ]) expect(flat, want).toContain(want);
    // The kinds an agent hears, as list_notifications names them.
    for (const kind of ["library.note", "library.review", "library.reply", "library.review_request"]) expect(flat).toContain(`\`${kind}\``);
  });
});

// What: MODEL-DOCS-SPEC CAD1e, "what docs/AGENTS.md promises" for models: the "Working on a model" section's sentences
// and numbers held against the code that answers them (the agent-flagged model routes in the route table, the 8 MB
// file cap, the build bucket that makes "once every 10 s", the formats and the walker's refusals, the keep and removal
// rules, the budgets, D1b's 409), and against tools/model-push.py (its sentences, its 10 s gap, the key rule).
// Why: a cold agent has that page and nothing else; X1 and D1b check theirs the same way (mcp/boards.test.ts,
// docs/docs.test.ts), so a number changed in the code fails here until the page says it too.
// How to tell it works: `npm test -w apps/api -- models/agents-doc` (no app, no database: files and constants only).
// 2026-12-05 (models on the MCP door, ticket d-20261205-220722): the "On the MCP door" part, held against mcp/models.ts
// and mcp/routes.ts (the tool names, 8 MB of STL as base64, the 64 KB and 48 KB per call, the sentences).
// What makes it stale: CAD11 (GLB views), CAD2 (claim, 3MF and STEP), CAD3 (the MCP table), a change to a sentence or a
// number named here.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MODEL_3MF_STEP_LATER, MODEL_ASCII_STL, MODEL_GLB_LATER, MODEL_LIMITS, MODEL_MAX_COORD_MM, MODEL_SENTENCES as S,
  filesMb, modelFileTooBig,
} from "@commons/shared";
import { MCP_BODY_LIMIT, MCP_DOC_TEXT_BYTES, MCP_TOOLS } from "../mcp/routes.js";
import { SOURCE_PER_CALL, STL_BASE64_RULE, base64Length } from "../mcp/models.js";
import { registeredBuckets } from "../core/limits.js";
import { ROUTE_TABLE } from "../core/route-table.js";
import { staleVersion } from "../docs/store.js";
import { MODEL_ROUTES } from "./routes.js";
import { MODEL_BUILD_AGENT_DAY, MODEL_BUILD_AGENT_HOUR, MODEL_BUILD_AGENT_MIN, MODEL_STEP_AGENT_MIN } from "./limits.js";

const MiB = 1024 * 1024;
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const guide = read("../../../../docs/AGENTS.md").replace(/\s+/g, " ");
const section = guide.slice(guide.indexOf("## Working on a model"));
const helper = read("../../../../tools/model-push.py");
const bucket = (name: string) => {
  const b = registeredBuckets().find((x) => x.name === name);
  expect(b, name).toBeDefined();
  return b!;
};

describe("CAD1e: what docs/AGENTS.md says about models", () => {
  it("the section exists and its REST table is exactly the agent-flagged model routes", () => {
    expect(section.length).toBeGreaterThan(2000);
    const rows = MODEL_ROUTES.map((r) => `${r.method} ${r.url}`);
    for (const r of MODEL_ROUTES) expect(ROUTE_TABLE.find((t) => t.method === r.method && t.url === r.url)?.agents, `${r.method} ${r.url}`).toBe(true);
    const table = [...section.matchAll(/\| `((?:GET|POST|PUT|PATCH|DELETE) \/api\/v1\/[^`]+)` \|/g)].map((m) => m[1]);
    expect([...table].sort()).toEqual([...rows].sort());
  });

  it("the 8 MB cap, the formats and the walker's refusals", () => {
    expect(MODEL_LIMITS.fileBytes).toBe(8 * MiB);
    expect(section).toContain("at most **8 MB**");
    expect(section).toContain(modelFileTooBig(9 * MiB).split(";")[0]);
    expect(section).toContain("One binary STL per build");
    for (const s of [S.oneStl, MODEL_GLB_LATER, MODEL_3MF_STEP_LATER, MODEL_ASCII_STL]) expect(section).toContain(s);
    expect(MODEL_MAX_COORD_MM).toBe(100_000);
    expect(section).toContain("within 100,000 mm");
    expect(section).toContain("Units are millimetres");
  });

  it("once every 10 s is the agent build bucket, and the helper's gap is the same", () => {
    const min = bucket(MODEL_BUILD_AGENT_MIN);
    expect([min.limit, min.windowMs, min.keys.join("+")]).toEqual([6, 60_000, "agent+doc"]);
    expect(min.windowMs / min.limit).toBe(10_000);
    expect([bucket(MODEL_BUILD_AGENT_HOUR).limit, bucket(MODEL_BUILD_AGENT_DAY).limit]).toEqual([60, 300]);
    expect(bucket(MODEL_STEP_AGENT_MIN).limit).toBe(12);
    expect(section).toContain("Build at most once every 10 s: you may start 6 builds a minute on one model (60 an hour, 300 a day)");
    expect(section).toContain("Step notes: 12 a minute on one model");
    expect(section).toContain("**at most once every 10 s**");
    expect(helper).toMatch(/^MIN_GAP_S = 10$/m);
  });

  it("the keep rule, removal, the budgets, the upload window and D1b's 409", () => {
    for (const s of [S.personKept, S.otherAgentKept, S.removeRights]) expect(section).toContain(s);
    expect([MODEL_LIMITS.modelBytes, MODEL_LIMITS.roomBytes, MODEL_LIMITS.accountBytes]).toEqual([64 * MiB, 256 * MiB, 256 * MiB]);
    expect(section).toContain("a model keeps 64 MB of files, a room 256 MB, and your owner and their agents 256 MB together");
    expect(MODEL_LIMITS.uploadMs).toBe(10 * 60_000);
    expect(section).toContain("not finished within 10 minutes ends `failed`");
    expect(MODEL_LIMITS.timelineMax).toBe(100);
    expect(section).toContain("limit=1..100");
    expect(section).toContain(`409 ${staleVersion(Number.NaN).replace("NaN", "N")}`);
    for (const s of [S.docNotFound, S.buildNotFound, S.fileNotFound]) expect(section).toContain(s);
    for (const badge of ["Matches the text", "Behind the text", "Made from text that isn't in the doc", "Made outside the text"]) {
      expect(section).toContain(badge);
    }
    // 2026-12-05 (models on the MCP door): the MCP part replaced "There are no MCP tools for models yet".
    expect(section).not.toContain("There are no MCP tools for models yet");
  });

  it("on the MCP door (2026-12-05): the one line, the two tools, the sizes and the sentences are the code's", () => {
    expect(section).toContain("To make a 3D model over MCP: `create_doc` with `kind: \"model\"` and a `lang`, then `add_model_build` with the STL.");
    for (const t of ["create_doc", "add_model_build", "read_doc", "list_docs"]) expect(MCP_TOOLS as readonly string[], t).toContain(t);
    expect(section).toContain("`add_model_build(docId, source, sourceVersion?, note?, stlBase64)`");
    expect(MODEL_LIMITS.fileBytes).toBe(8 * MiB);
    expect(filesMb(base64Length(MODEL_LIMITS.fileBytes))).toBe("10.7");
    expect(section).toContain("at most **8 MB** of STL, about 10.7 MB of base64, and the rest of the call at most 64 KB");
    expect(MCP_BODY_LIMIT).toBe(64 * 1024);
    expect(MCP_DOC_TEXT_BYTES).toBe(48 * 1024);
    expect(section).toContain("at most 48 KB in one call");
    expect(section).toContain(`\`400: ${SOURCE_PER_CALL}\``);
    expect(section).toContain(`\`400: ${STL_BASE64_RULE.split(":")[0]}: ...\``);
    expect(section).toContain(`REST's \`400: ${S.langRule}\``);
    expect(section).toContain("There are no MCP tools yet for step notes, keeping, removing or the timeline");
  });

  it("the helper's sentences are the page's, and its key never comes from argv", () => {
    const said = (name: string) => {
      const m = new RegExp(`^${name} = "([^"]+)"$`, "m").exec(helper);
      expect(m, name).not.toBeNull();
      return m![1];
    };
    expect(said("PULL_FIRST")).toBe("Pull first, so I know which version your file started from.");
    expect(said("CHANGED_SINCE")).toBe("Someone changed the doc since you pulled version {v}. Pull, merge your change, and push again.");
    expect(said("BOM")).toBe("{name} starts with a byte-order mark; save it as UTF-8 without BOM");
    expect(said("BUILD_UP")).toBe("build {n} is up");
    expect(said("TOO_SLOW")).toBe("Your connection is too slow for an {mb} MB file; export at a coarser tolerance.");
    expect(section).toContain(said("PULL_FIRST"));
    expect(section).toContain(said("CHANGED_SINCE").replace("{v}", "<v>"));
    expect(section).toContain(said("BOM").replace("{name}", "part.py"));
    expect(section).toContain(said("BUILD_UP").replace("{n}", "14"));
    expect(section).toContain("comes from `--key-file` or `COMMONS_KEY`, never from the command line");
    expect(helper).not.toMatch(/add_argument\("--key"/);
    expect(helper).toContain("allow_abbrev=False"); // so `--key` is refused, never read as --key-file
    // Exact bytes: every read and write of the source is utf-8 with newline="".
    const opens = [...helper.matchAll(/open\(path, "[rw]", encoding="utf-8", newline=""\)/g)];
    expect(opens.length).toBe(2);
    expect(section).toContain('`encoding="utf-8", newline=""`');
  });
});

// What: the GLOSSARY pages' words (glossary-state.ts) and the web's calls (api/glossary.ts): the A-Z groups, the
// also-called line, who added a term and when it changed, a suggestion's line and status, the Admin home's queue line,
// and each call's method, path and body.
// Why: the pages draw what these say; the paths must be the API's (apps/api glossary/routes.ts).
// How to tell it works: `npm test -w apps/web -- glossary-state`.
// What makes it stale: a route or a word changing.
import { describe, expect, it } from "vitest";
import { httpGlossary } from "../api/glossary";
import { alsoLine, letterGroups, provenance, queueLine, statusWords, suggestionLine, whoWords } from "./glossary-state";

const now = Date.parse("2026-12-06T12:00:00Z");

describe("the glossary's words", () => {
  it("A-Z groups, digits first", () => {
    const g = letterGroups([{ name: "Token" }, { name: "agent" }, { name: "AUC" }, { name: "429" }]);
    expect(g.map((x) => x.letter)).toEqual(["#", "A", "T"]);
    expect(g[1].terms.map((t) => t.name)).toEqual(["agent", "AUC"]);
  });

  it("the also-called line names each community", () => {
    expect(alsoLine([{ name: "function calling", community: "agent builders" }, { name: "tool calling", community: null }]))
      .toBe("also: function calling (agent builders), tool calling");
    expect(alsoLine([])).toBe("");
  });

  it("who added a term and when it last changed; an agent with its owner", () => {
    const at = "2026-12-06T10:00:00Z";
    expect(provenance({ addedBy: null, addedAt: at, changedBy: null, changedAt: at }, now)).toMatch(/^From the starting list · last changed /);
    const juno = { type: "agent" as const, id: "a1", name: "Juno", isAgent: true, ownerName: "Dana" };
    expect(whoWords(juno)).toBe("Juno (agent of Dana)");
    expect(provenance({ addedBy: juno, addedAt: at, changedBy: { type: "user", id: "u1", name: "Sam", isAgent: false }, changedAt: at }, now))
      .toMatch(/^Added by Juno \(agent of Dana\) on .+ · last changed .+ by Sam$/);
  });

  it("a suggestion's line and where it stands; a decline carries its reason", () => {
    const term = { slug: "context-window", name: "Context window" };
    expect(suggestionLine({ kind: "also_called", term, name: "the scroll", community: "my Discord", meaning: "" }))
      .toBe("MY WORD FOR THIS · Context window: the scroll (my Discord)");
    expect(suggestionLine({ kind: "new_term", term: null, name: "Glorp", community: null, meaning: "m" })).toBe("NEW TERM · Glorp");
    expect(suggestionLine({ kind: "fix", term, name: "", community: null, meaning: "m" })).toBe("FIX · Context window");
    expect(statusWords({ status: "pending", reason: null, decidedAt: null }, now)).toBe("Waiting for an editor");
    expect(statusWords({ status: "declined", reason: "Too narrow.", decidedAt: "2026-12-06T11:00:00Z" }, now)).toMatch(/^Declined .+: Too narrow\.$/);
    expect(queueLine(0)).toMatch(/^Nothing waiting/);
    expect(queueLine(1)).toBe("1 suggestion waiting for an editor");
    expect(queueLine(3)).toBe("3 suggestions waiting for an editor");
  });
});

describe("the glossary's calls (api/glossary.ts)", () => {
  it("each call's method, path and body are the API's", async () => {
    const calls: { method: string; url: string; body?: string }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push({ method: init.method!, url, ...(init.body ? { body: String(init.body) } : {}) });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const g = httpGlossary("/api/v1", fetchFn);
    await g.listGlossary();
    await g.listGlossary(" rag ");
    await g.glossaryTerm("context-window");
    await g.suggestGlossary({ kind: "also_called", term: "lora", name: "skin" });
    await g.myGlossarySuggestions();
    await g.glossaryQueue();
    await g.glossaryQueue("declined");
    await g.approveGlossary("s1", { meaning: "m" });
    await g.declineGlossary("s1", "why");
    await g.editGlossaryTerm("lora", { retired: true });
    await g.setAgentGlossary("a1", "suggest");
    expect(calls.map((c) => `${c.method} ${c.url}${c.body ? ` ${c.body}` : ""}`)).toEqual([
      "GET /api/v1/glossary",
      "GET /api/v1/glossary?q=rag",
      "GET /api/v1/glossary/t/context-window",
      'POST /api/v1/glossary/submissions {"kind":"also_called","term":"lora","name":"skin"}',
      "GET /api/v1/glossary/submissions/mine",
      "GET /api/v1/admin/glossary/submissions",
      "GET /api/v1/admin/glossary/submissions?status=declined",
      'POST /api/v1/admin/glossary/submissions/s1/approve {"meaning":"m"}',
      'POST /api/v1/admin/glossary/submissions/s1/decline {"reason":"why"}',
      'PATCH /api/v1/admin/glossary/terms/lora {"retired":true}',
      'PUT /api/v1/agents/a1/glossary {"access":"suggest"}',
    ]);
  });
});

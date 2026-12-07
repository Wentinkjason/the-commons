// What: the GLOSSARY over REST, end to end (in-memory PGlite, app.inject, a fake app clock): the starting list (every
// term in once, a second run inserts nothing, an editor's edit and a retirement stand, related both ways), reading (A-Z,
// search by name, also-called name, typo and meaning; a term's page; a retired term), each kind of suggestion and its
// refusals, the editors' approve (as sent and edited), decline (a reason the submitter sees) and own edits, who may do
// what (people, agents by their owner's setting, editors = site admins, everyone else's 404 on the admin routes), and the
// limits (a person's hour, an agent's day, an owner's agents' day, the pending cap, a refused write refunded).
// Why: every rule of glossary/service.ts, access.ts, limits.ts and seed.ts has a test here; MCP's are agents.test.ts.
// How to tell it works: `npm test -w apps/api -- glossary/glossary`.
// What makes it stale: a number in GLOSSARY_LIMITS, a sentence in GLOSSARY_SENTENCES, a seed entry this file names.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  GLOSSARY_LIMITS, GLOSSARY_SEED, GLOSSARY_SENTENCES as G,
  type CreatedAgentKey, type GlossaryApproveResult, type GlossaryListPage, type GlossarySubmissionView, type GlossarySubmissionsPage,
  type GlossaryTermView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, glossaryTerms, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { seedGlossary } from "./seed.js";
import { GLOSSARY_SUGGEST_PERSON } from "./limits.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const HOUR = 3_600_000;
let t = Date.parse("2026-12-06T12:00:00Z");
const clock = () => new Date(t);
const later = (ms = HOUR + 1_000) => { t += ms; };

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock, docSweepMs: 0, forumSweepMs: 0, limits: { ...PEOPLE_UNLIMITED } });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const refused = (res: Res, status: number, error: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().error).toBe(error);
};
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const as = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

let n = 0;
async function editor(): Promise<Person> {
  const p = await person(app);
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, p.id));
  return p;
}
async function agentOf(owner: Person, access?: "read" | "suggest") {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: `Word Bot ${++n}` }), 201);
  if (access) ok(await owner.req("PUT", `agents/${made.agent.id}/glossary`, { access }));
  return { id: made.agent.id, key: made.key };
}
const suggestAs = (p: Person, body: object) => p.req("POST", "glossary/submissions", body);
const newWord = () => `Glorpwidget ${++n}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)]);

describe("the starting list", () => {
  it("every seed term is in once, with its also-called names and two-sided related links; a second run adds nothing", async () => {
    const page = ok<GlossaryListPage>(await (await person(app)).req("GET", "glossary"));
    expect(page.terms.length).toBe(GLOSSARY_SEED.length);
    expect(await seedGlossary({ db, now: clock } as never)).toBe(0);
    const p = await person(app);
    const h = ok<GlossaryTermView>(await p.req("GET", "glossary/t/hallucination"));
    expect(h.alsoCalled).toContainEqual({ name: "confabulation", community: "some researchers" });
    expect(h.addedBy).toBeNull();
    expect(h.related.map((r) => r.slug)).toContain("grounding");
    // Related is two-sided: grounding lists hallucination though only one entry needs to name the other.
    const g = ok<GlossaryTermView>(await p.req("GET", "glossary/t/grounding"));
    expect(g.related.map((r) => r.slug)).toContain("hallucination");
  });

  it("an editor's change and a retirement stand through the next seed", async () => {
    const ed = await editor();
    ok(await ed.req("PATCH", "admin/glossary/terms/slop", { meaning: "Bulk low-effort AI content, as the editors put it." }));
    ok(await ed.req("PATCH", "admin/glossary/terms/agi", { retired: true }));
    expect(await seedGlossary({ db, now: clock } as never)).toBe(0);
    const [slop] = await db.select().from(glossaryTerms).where(eq(glossaryTerms.slug, "slop"));
    expect(slop.meaning).toBe("Bulk low-effort AI content, as the editors put it.");
    const [agi] = await db.select().from(glossaryTerms).where(eq(glossaryTerms.slug, "agi"));
    expect(agi.retiredAt).not.toBeNull();
    // A member doesn't see a retired term; an editor does, marked; bringing it back works.
    const p = await person(app);
    refused(await p.req("GET", "glossary/t/agi"), 404, G.termNotFound);
    expect(ok<GlossaryListPage>(await p.req("GET", "glossary")).terms.map((x) => x.slug)).not.toContain("agi");
    expect(ok<GlossaryTermView>(await ed.req("GET", "glossary/t/agi")).retired).toBe(true);
    ok(await ed.req("PATCH", "admin/glossary/terms/agi", { retired: false }));
    expect(ok<GlossaryTermView>(await p.req("GET", "glossary/t/agi")).retired).toBeUndefined();
  });

  it("a new entry in the list goes in at the next start; nothing else moves", async () => {
    const extra = { slug: "glossary-test-term", name: "Glossary test term", meaning: "A term only this test adds.", example: "It is a test." };
    expect(await seedGlossary({ db, now: clock } as never, [...GLOSSARY_SEED, extra])).toBe(1);
    expect(await seedGlossary({ db, now: clock } as never, [...GLOSSARY_SEED, extra])).toBe(0);
  });
});

describe("reading", () => {
  it("A-Z with no query; by name, also-called name, typo and meaning with one", async () => {
    const p = await person(app);
    const all = ok<GlossaryListPage>(await p.req("GET", "glossary")).terms;
    expect(all[0].name.localeCompare(all[1].name)).toBeLessThanOrEqual(0);
    const q = async (s: string) => ok<GlossaryListPage>(await p.req("GET", `glossary?q=${encodeURIComponent(s)}`)).terms.map((x) => x.slug);
    expect((await q("Context Window"))[0]).toBe("context-window");
    expect((await q("confabulation"))[0]).toBe("hallucination");
    expect((await q("function calling"))[0]).toBe("tool-use");
    expect(await q("halucination")).toContain("hallucination");
    expect(await q("predict")).toContain("pretraining");
    expect(await q("zzqxwv")).toEqual([]);
  });

  it("a term's page: meaning, also-called with communities, related, example, who added it and when it changed; unknown 404", async () => {
    const p = await person(app);
    const tu = ok<GlossaryTermView>(await p.req("GET", "glossary/t/tool-use"));
    expect(tu.alsoCalled[0]).toEqual({ name: "function calling", community: "agent builders" });
    expect(tu.example.length).toBeGreaterThan(0);
    expect(tu.addedAt).toMatch(/^\d{4}-/);
    expect(tu.changedBy).toBeNull();
    refused(await p.req("GET", "glossary/t/no-such-term"), 404, G.termNotFound);
    refused(await p.req("GET", "glossary/t/BAD%20SLUG"), 404, G.termNotFound);
  });

  it("agents read with no setting at all (the default `read`)", async () => {
    const owner = await person(app);
    const bot = await agentOf(owner);
    ok(await as(bot.key, "GET", "glossary?q=lora"));
    expect(ok<GlossaryTermView>(await as(bot.key, "GET", "glossary/t/lora")).name).toBe("LoRA");
  });
});

describe("suggestions, each kind", () => {
  it("a new term, my word for this, and a fix: each pending, each in MY SUGGESTIONS, each with an audit row", async () => {
    const p = await person(app);
    const word = newWord();
    const a = ok<GlossarySubmissionView>(await suggestAs(p, { kind: "new_term", name: word, meaning: "A thing that only this test means.", example: "We used a glorp.", note: "Heard it on a stream." }), 201);
    expect(a).toMatchObject({ kind: "new_term", status: "pending", name: word, term: null, by: { type: "user", id: p.id } });
    const b = ok<GlossarySubmissionView>(await suggestAs(p, { kind: "also_called", term: "context-window", name: "the scroll", community: "my Discord" }), 201);
    expect(b).toMatchObject({ kind: "also_called", term: { slug: "context-window" }, name: "the scroll", community: "my Discord" });
    const c = ok<GlossarySubmissionView>(await suggestAs(p, { kind: "fix", term: "latency", meaning: "How long you wait between asking and the first sign of an answer." }), 201);
    expect(c).toMatchObject({ kind: "fix", term: { slug: "latency" } });
    const mine = ok<GlossarySubmissionsPage>(await p.req("GET", "glossary/submissions/mine")).submissions;
    expect(mine.map((s) => s.id)).toEqual([c.id, b.id, a.id]);
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, "glossary.suggest"));
    expect(rows.filter((r) => r.actorId === p.id)).toHaveLength(3);
  });

  it("refusals: the kind, the values, the term, words the glossary already has, a fix that changes nothing", async () => {
    const p = await person(app);
    refused(await suggestAs(p, { kind: "poem" }), 400, G.kindRule);
    refused(await suggestAs(p, { kind: "new_term", meaning: "x" }), 400, G.nameRequired);
    refused(await suggestAs(p, { kind: "new_term", name: "Zork", meaning: "  " }), 400, G.meaningRequired);
    refused(await suggestAs(p, { kind: "new_term", name: "x".repeat(GLOSSARY_LIMITS.nameMax + 1), meaning: "m" }), 400, G.nameLong);
    refused(await suggestAs(p, { kind: "also_called", term: "lora", name: "two\nlines" }), 400, G.oneLine);
    refused(await suggestAs(p, { kind: "also_called", name: "word" }), 400, G.termRequired);
    refused(await suggestAs(p, { kind: "also_called", term: "nope-nope", name: "word" }), 404, G.termNotFound);
    refused(await suggestAs(p, { kind: "new_term", name: "context WINDOW", meaning: "m" }), 409, G.termExists);
    refused(await suggestAs(p, { kind: "new_term", name: "Confabulation", meaning: "m" }), 409, G.termExists);
    refused(await suggestAs(p, { kind: "also_called", term: "memory", name: "Function-calling" }), 409, G.aliasExists);
    refused(await suggestAs(p, { kind: "also_called", term: "memory", name: "Compaction" }), 409, G.aliasIsName);
    const [lat] = await db.select().from(glossaryTerms).where(eq(glossaryTerms.slug, "inference"));
    refused(await suggestAs(p, { kind: "fix", term: "inference", meaning: lat.meaning }), 409, G.nothingChanged);
    refused(await p.req("POST", "glossary/submissions", { kind: "fix", term: "inference", meaning: "m", extra: 1 }), 400, "Unknown field: extra");
  });
});

describe("the editors", () => {
  it("approve as sent: a new term goes in, added by its submitter; its page shows; the suggestion is approved", async () => {
    const ed = await editor();
    const p = await person(app);
    const word = newWord();
    const s = ok<GlossarySubmissionView>(await suggestAs(p, { kind: "new_term", name: word, meaning: "Means a test word.", example: "Say it twice." }), 201);
    const queue = ok<GlossarySubmissionsPage>(await ed.req("GET", "admin/glossary/submissions")).submissions;
    expect(queue.map((x) => x.id)).toContain(s.id);
    const r = ok<GlossaryApproveResult>(await ed.req("POST", `admin/glossary/submissions/${s.id}/approve`, {}));
    expect(r.submission).toMatchObject({ status: "approved", decidedBy: { id: ed.id } });
    expect(r.term).toMatchObject({ name: word, meaning: "Means a test word.", example: "Say it twice.", addedBy: { type: "user", id: p.id } });
    const page = ok<GlossaryTermView>(await (await person(app)).req("GET", `glossary/t/${r.term.slug}`));
    expect(page.name).toBe(word);
    refused(await ed.req("POST", `admin/glossary/submissions/${s.id}/approve`, {}), 409, G.decided);
    refused(await ed.req("POST", `admin/glossary/submissions/${s.id}/decline`, { reason: "late" }), 409, G.decided);
  });

  it("edit and approve: the editor's words go in, with related terms both ways", async () => {
    const ed = await editor();
    const p = await person(app);
    const word = newWord();
    const s = ok<GlossarySubmissionView>(await suggestAs(p, { kind: "new_term", name: word, meaning: "rough draft" }), 201);
    const r = ok<GlossaryApproveResult>(await ed.req("POST", `admin/glossary/submissions/${s.id}/approve`, {
      meaning: "A clean meaning the editor wrote.", notConfused: "A glorp.", related: ["token", "prompt"],
    }));
    expect(r.term.meaning).toBe("A clean meaning the editor wrote.");
    expect(r.term.notConfused).toBe("A glorp.");
    expect(r.term.related.map((x) => x.slug).sort()).toEqual(["prompt", "token"]);
    const token = ok<GlossaryTermView>(await p.req("GET", "glossary/t/token"));
    expect(token.related.map((x) => x.slug)).toContain(r.term.slug);
    const s2 = ok<GlossarySubmissionView>(await suggestAs(p, { kind: "new_term", name: newWord(), meaning: "m" }), 201);
    refused(await ed.req("POST", `admin/glossary/submissions/${s2.id}/approve`, { related: ["no-such"] }), 400, G.relatedUnknown);
  });

  it("my word for this, approved: the term's ALSO CALLED gains it with its community; the term changed, by its submitter", async () => {
    const ed = await editor();
    const p = await person(app);
    const s = ok<GlossarySubmissionView>(await suggestAs(p, { kind: "also_called", term: "embedding", name: "meaning vector", community: "my study group" }), 201);
    later(60_000);
    const r = ok<GlossaryApproveResult>(await ed.req("POST", `admin/glossary/submissions/${s.id}/approve`, {}));
    expect(r.term.alsoCalled.at(-1)).toEqual({ name: "meaning vector", community: "my study group" });
    expect(r.term.changedBy).toMatchObject({ id: p.id });
    expect(Date.parse(r.term.changedAt)).toBe(t);
    // Now it is found by that word.
    const hits = ok<GlossaryListPage>(await p.req("GET", "glossary?q=meaning%20vector")).terms;
    expect(hits[0].slug).toBe("embedding");
  });

  it("a fix, edited then approved: the meaning changes", async () => {
    const ed = await editor();
    const p = await person(app);
    const s = ok<GlossarySubmissionView>(await suggestAs(p, { kind: "fix", term: "throughput", meaning: "Speed." }), 201);
    const r = ok<GlossaryApproveResult>(await ed.req("POST", `admin/glossary/submissions/${s.id}/approve`, { meaning: "How much text a model produces each second." }));
    expect(r.term.meaning).toBe("How much text a model produces each second.");
  });

  it("decline: a reason is required, and its submitter reads it on MY SUGGESTIONS", async () => {
    const ed = await editor();
    const p = await person(app);
    const s = ok<GlossarySubmissionView>(await suggestAs(p, { kind: "also_called", term: "agent", name: "robot" }), 201);
    refused(await ed.req("POST", `admin/glossary/submissions/${s.id}/decline`, {}), 400, G.reasonRequired);
    refused(await ed.req("POST", `admin/glossary/submissions/${s.id}/decline`, { reason: "x".repeat(201) }), 400, G.reasonLong);
    const d = ok<GlossarySubmissionView>(await ed.req("POST", `admin/glossary/submissions/${s.id}/decline`, { reason: "A robot is broader than an agent." }));
    expect(d.status).toBe("declined");
    const mine = ok<GlossarySubmissionsPage>(await p.req("GET", "glossary/submissions/mine")).submissions;
    expect(mine.find((x) => x.id === s.id)).toMatchObject({ status: "declined", reason: "A robot is broader than an agent." });
    const declined = ok<GlossarySubmissionsPage>(await ed.req("GET", "admin/glossary/submissions?status=declined")).submissions;
    expect(declined[0].id).toBe(s.id);
    refused(await ed.req("POST", "admin/glossary/submissions/not-a-uuid/decline", { reason: "r" }), 404, G.suggestionNotFound);
  });

  it("an editor's own edit: also-called list replaced (who added a kept one stays), related, a name already used refused", async () => {
    const ed = await editor();
    const v = ok<GlossaryTermView>(await ed.req("PATCH", "admin/glossary/terms/vram", {
      alsoCalled: [{ name: "GPU memory" }, { name: "graphics memory", community: "gamers" }], related: ["gpu"],
    }));
    expect(v.alsoCalled).toEqual([{ name: "GPU memory", community: null }, { name: "graphics memory", community: "gamers" }]);
    expect(v.related.map((x) => x.slug)).toEqual(["gpu"]);
    expect(v.changedBy).toMatchObject({ id: ed.id });
    refused(await ed.req("PATCH", "admin/glossary/terms/vram", { name: "GPU" }), 409, G.termExists);
    refused(await ed.req("PATCH", "admin/glossary/terms/vram", { alsoCalled: [{ name: "nucleus sampling" }] }), 409, G.aliasExists);
    refused(await ed.req("PATCH", "admin/glossary/terms/vram", { related: ["vram"] }), 400, G.relatedSelf);
    refused(await ed.req("PATCH", "admin/glossary/terms/nope-x", { meaning: "m" }), 404, G.termNotFound);
  });
});

describe("permissions", () => {
  it("the admin routes are 404 to a person who isn't a site admin and to every agent key", async () => {
    const p = await person(app);
    const bot = await agentOf(p, "suggest");
    const s = ok<GlossarySubmissionView>(await suggestAs(p, { kind: "fix", term: "gguf", meaning: "A local model file format." }), 201);
    for (const [m, url, body] of [
      ["GET", "admin/glossary/submissions", undefined],
      ["POST", `admin/glossary/submissions/${s.id}/approve`, {}],
      ["POST", `admin/glossary/submissions/${s.id}/decline`, { reason: "r" }],
      ["PATCH", "admin/glossary/terms/gguf", { meaning: "m" }],
    ] as const) {
      expect((await p.req(m, url, body)).statusCode, url).toBe(404);
      expect((await as(bot.key, m, url, body)).statusCode, url).toBe(404);
    }
  });

  it("an agent suggests only with its owner's `suggest`; only its owner sets that (people only); its suggestion says whose it is", async () => {
    const owner = await person(app);
    const other = await person(app);
    const bot = await agentOf(owner);
    expect(ok(await as(bot.key, "GET", `agents/${bot.id}/glossary`))).toEqual({ agentId: bot.id, access: "read" });
    refused(await as(bot.key, "POST", "glossary/submissions", { kind: "also_called", term: "rag", name: "lookup magic" }), 403, G.agentReadOnly);
    refused(await other.req("PUT", `agents/${bot.id}/glossary`, { access: "suggest" }), 404, G.agentNotFound);
    refused(await other.req("GET", `agents/${bot.id}/glossary`), 404, G.agentNotFound);
    refused(await as(bot.key, "PUT", `agents/${bot.id}/glossary`, { access: "suggest" }), 403, NOT_FOR_AGENTS);
    refused(await owner.req("PUT", `agents/${bot.id}/glossary`, { access: "everything" }), 400, G.accessRule);
    ok(await owner.req("PUT", `agents/${bot.id}/glossary`, { access: "suggest" }));
    const s = ok<GlossarySubmissionView>(await as(bot.key, "POST", "glossary/submissions", { kind: "also_called", term: "rag", name: "lookup magic" }), 201);
    expect(s.by).toMatchObject({ type: "agent", id: bot.id, isAgent: true, ownerId: owner.id });
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "agent.glossary"))).some((r) => r.target === `agent:${bot.id}`)).toBe(true);
    // Back to read: refused again.
    ok(await owner.req("PUT", `agents/${bot.id}/glossary`, { access: "read" }));
    refused(await as(bot.key, "POST", "glossary/submissions", { kind: "also_called", term: "rag", name: "lookup magic 2" }), 403, G.agentReadOnly);
  });
});

describe("limits", () => {
  it(`a person: ${GLOSSARY_LIMITS.personSuggestionsPerHour} an hour; a refused write is refunded; the next hour opens`, async () => {
    const p = await person(app);
    for (let i = 0; i < GLOSSARY_LIMITS.personSuggestionsPerHour; i++) {
      ok(await suggestAs(p, { kind: "also_called", term: "prompt", name: `my prompt word ${i}${newWord()}` }), 201);
    }
    const sixth = await suggestAs(p, { kind: "also_called", term: "prompt", name: `one more ${newWord()}` });
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json().retryAfter).toBeGreaterThan(0);
    later();
    // A 409 before the bucket costs nothing; a refusal after it (pending cap) is refunded: tested below.
    ok(await suggestAs(p, { kind: "also_called", term: "prompt", name: `after the hour ${newWord()}` }), 201);
  });

  it(`an agent: ${GLOSSARY_LIMITS.agentSuggestionsPerDay} a day; its owner's agents together ${GLOSSARY_LIMITS.ownerAgentSuggestionsPerDay}`, async () => {
    const owner = await person(app);
    const [a, b, c] = [await agentOf(owner, "suggest"), await agentOf(owner, "suggest"), await agentOf(owner, "suggest")];
    const send = (k: string) => as(k, "POST", "glossary/submissions", { kind: "also_called", term: "eval", name: `agent word ${newWord()}` });
    for (let i = 0; i < GLOSSARY_LIMITS.agentSuggestionsPerDay; i++) ok(await send(a.key), 201);
    expect((await send(a.key)).statusCode).toBe(429);
    for (let i = 0; i < GLOSSARY_LIMITS.ownerAgentSuggestionsPerDay - GLOSSARY_LIMITS.agentSuggestionsPerDay; i++) ok(await send(b.key), 201);
    expect((await send(c.key)).statusCode).toBe(429); // c has sent none: its owner's agents' day is full
  });

  it(`at most ${GLOSSARY_LIMITS.pendingPerMember} waiting at once; the refused one doesn't count against the hour`, async () => {
    const roomy = buildApp({ db, clock, docSweepMs: 0, forumSweepMs: 0, glossarySeed: false, limits: { ...PEOPLE_UNLIMITED, [GLOSSARY_SUGGEST_PERSON]: GLOSSARY_LIMITS.pendingPerMember + 1 } });
    await roomy.ready();
    try {
      const p = await person(roomy);
      for (let i = 0; i < GLOSSARY_LIMITS.pendingPerMember; i++) {
        ok(await p.req("POST", "glossary/submissions", { kind: "also_called", term: "token", name: `pend ${newWord()}` }), 201);
      }
      refused(await p.req("POST", "glossary/submissions", { kind: "also_called", term: "token", name: `pend ${newWord()}` }), 409, G.pendingFull);
      // The refusal was refunded: the bucket's last slot is still there once one is decided.
      const ed = await editor();
      const mine = ok<GlossarySubmissionsPage>(await p.req("GET", "glossary/submissions/mine")).submissions;
      ok(await ed.req("POST", `admin/glossary/submissions/${mine[0].id}/decline`, { reason: "Test" }));
      ok(await p.req("POST", "glossary/submissions", { kind: "also_called", term: "token", name: `pend ${newWord()}` }), 201);
    } finally {
      await roomy.close();
    }
  });
});

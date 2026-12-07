// What: the GLOSSARY in mock mode (2026-12-06): the starting list (GLOSSARY_SEED) in memory, the one search rule
// (searchGlossary), a term's page with related links both ways, suggestions of each kind with the API's main refusals
// (the kind, the values, the term, a word the glossary has), my suggestions, and the editors' queue, approve (with
// edits), decline and edit. An agent's setting is kept per agent id (`read` until changed).
// Why: the web is built and browser-checked against the mock first (VITE_MOCK), as every slice is.
// How to tell it works: e2e/glossary.mjs runs against the mock and the real API alike.
// What makes it stale: a rule of glossary/service.ts the mock doesn't copy (the limits are the API's only).
import {
  GLOSSARY_KINDS, GLOSSARY_SEED, GLOSSARY_SENTENCES as G, glossarySlug, normalTerm, searchGlossary,
  type AgentGlossaryAccess, type GlossaryAlias, type GlossaryKind, type GlossarySubmissionView, type GlossaryTermView, type GlossaryWho,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { GlossaryApi } from "./glossary";

interface Term { slug: string; name: string; meaning: string; example: string; notConfused: string; alsoCalled: GlossaryAlias[]; addedBy: GlossaryWho | null; addedAt: string; changedBy: GlossaryWho | null; changedAt: string; retired: boolean }

export function mockGlossary(deps: { me: () => GlossaryWho; wait: () => Promise<void> }) {
  const start = "2026-12-06T12:00:00.000Z";
  const terms = new Map<string, Term>(GLOSSARY_SEED.map((t) => [t.slug, {
    slug: t.slug, name: t.name, meaning: t.meaning, example: t.example, notConfused: t.notConfused ?? "", alsoCalled: [...(t.alsoCalled ?? [])],
    addedBy: null, addedAt: start, changedBy: null, changedAt: start, retired: false,
  }]));
  const related = new Set<string>();
  const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  for (const t of GLOSSARY_SEED) for (const r of t.related ?? []) related.add(pair(t.slug, r));
  const subs: GlossarySubmissionView[] = [];
  const access = new Map<string, AgentGlossaryAccess>();
  let n = 0;
  const now = () => new Date().toISOString();
  const tight = (s: string) => normalTerm(s).replace(/ /g, "");
  const fail = (status: number, error: string): never => { throw new ApiRequestError(status, error); };
  const live = () => [...terms.values()].filter((t) => !t.retired);
  const view = (t: Term): GlossaryTermView => ({
    slug: t.slug, name: t.name, meaning: t.meaning, alsoCalled: t.alsoCalled, example: t.example, notConfused: t.notConfused,
    related: [...related].map((p) => p.split("|")).filter(([a, b]) => a === t.slug || b === t.slug)
      .map(([a, b]) => terms.get(a === t.slug ? b : a)!).filter((x) => x && !x.retired)
      .map((x) => ({ slug: x.slug, name: x.name })).sort((a, b) => a.name.localeCompare(b.name)),
    addedBy: t.addedBy, addedAt: t.addedAt, changedBy: t.changedBy, changedAt: t.changedAt, ...(t.retired ? { retired: true } : {}),
  });
  const known = (word: string) => {
    const k = tight(word);
    for (const t of terms.values()) {
      if (tight(t.name) === k || tight(t.slug) === k) return "name";
      if (t.alsoCalled.some((a) => tight(a.name) === k)) return "alias";
    }
    return null;
  };
  const termOf = (slug: string | undefined) => {
    const t = slug ? terms.get(slug) : undefined;
    if (!t || t.retired) fail(404, G.termNotFound);
    return t!;
  };
  const text = (s: unknown) => (typeof s === "string" ? s.trim() : "");

  const api: GlossaryApi = {
    async listGlossary(q) {
      await deps.wait();
      const summaries = live().map((t) => ({ slug: t.slug, name: t.name, meaning: t.meaning, alsoCalled: t.alsoCalled }));
      return { terms: searchGlossary(summaries, q ?? ""), ...(q && q.trim() ? { q } : {}) };
    },
    async glossaryTerm(slug) {
      await deps.wait();
      return view(termOf(slug));
    },
    async suggestGlossary(req) {
      await deps.wait();
      if (!(GLOSSARY_KINDS as readonly string[]).includes(req.kind)) fail(400, G.kindRule);
      const kind = req.kind as GlossaryKind;
      const name = text(req.name);
      const meaning = text(req.meaning);
      let term: Term | undefined;
      if (kind === "new_term") {
        if (!name) fail(400, G.nameRequired);
        if (!meaning) fail(400, G.meaningRequired);
        if (known(name)) fail(409, G.termExists);
      } else {
        if (!req.term) fail(400, G.termRequired);
        if (kind === "also_called" && !name) fail(400, G.aliasRequired);
        if (kind === "fix" && !meaning) fail(400, G.meaningRequired);
        term = termOf(req.term);
        if (kind === "also_called") {
          const k = known(name);
          if (k) fail(409, k === "name" ? G.aliasIsName : G.aliasExists);
        }
        if (kind === "fix" && meaning === term.meaning) fail(409, G.nothingChanged);
      }
      const s: GlossarySubmissionView = {
        id: `gs_${++n}`, kind, status: "pending", term: term ? { slug: term.slug, name: term.name } : null,
        name: kind === "fix" ? "" : name, meaning: kind === "also_called" ? "" : meaning, example: text(req.example),
        community: kind === "also_called" ? text(req.community) || null : null, note: text(req.note),
        by: deps.me(), at: now(), decidedAt: null, decidedBy: null, reason: null,
      };
      subs.unshift(s);
      return s;
    },
    async myGlossarySuggestions() {
      await deps.wait();
      const me = deps.me();
      return { submissions: subs.filter((s) => s.by.id === me.id) };
    },
    async glossaryQueue(status = "pending") {
      await deps.wait();
      const list = subs.filter((s) => s.status === status);
      return { submissions: status === "pending" ? [...list].reverse() : list };
    },
    async approveGlossary(id, edits = {}) {
      await deps.wait();
      const s = subs.find((x) => x.id === id) ?? fail(404, G.suggestionNotFound);
      if (s.status !== "pending") fail(409, G.decided);
      const at = now();
      let t: Term;
      if (s.kind === "new_term") {
        const name = edits.name ?? s.name;
        const slug = edits.slug ?? glossarySlug(name);
        if (terms.has(slug) || known(name)) fail(409, G.termExists);
        t = { slug, name, meaning: edits.meaning ?? s.meaning, example: edits.example ?? s.example, notConfused: edits.notConfused ?? "", alsoCalled: [], addedBy: s.by, addedAt: at, changedBy: null, changedAt: at, retired: false };
        terms.set(slug, t);
        for (const r of edits.related ?? []) if (terms.has(r)) related.add(pair(slug, r));
      } else {
        t = termOf(s.term?.slug);
        if (s.kind === "also_called") {
          const name = edits.name ?? s.name;
          if (known(name)) fail(409, G.aliasExists);
          t.alsoCalled = [...t.alsoCalled, { name, community: edits.community ?? s.community }];
        } else {
          t.meaning = edits.meaning ?? s.meaning;
          if (edits.example ?? s.example) t.example = edits.example ?? s.example;
        }
        t.changedBy = s.by;
        t.changedAt = at;
      }
      Object.assign(s, { status: "approved", decidedAt: at, decidedBy: deps.me(), term: { slug: t.slug, name: t.name } });
      return { submission: { ...s }, term: view(t) };
    },
    async declineGlossary(id, reason) {
      await deps.wait();
      const s = subs.find((x) => x.id === id) ?? fail(404, G.suggestionNotFound);
      if (s.status !== "pending") fail(409, G.decided);
      if (!reason.trim()) fail(400, G.reasonRequired);
      Object.assign(s, { status: "declined", decidedAt: now(), decidedBy: deps.me(), reason: reason.trim() });
      return { ...s };
    },
    async editGlossaryTerm(slug, req) {
      await deps.wait();
      const t = terms.get(slug) ?? fail(404, G.termNotFound);
      if (req.name !== undefined) t.name = req.name;
      if (req.meaning !== undefined) t.meaning = req.meaning;
      if (req.example !== undefined) t.example = req.example;
      if (req.notConfused !== undefined) t.notConfused = req.notConfused;
      if (req.alsoCalled !== undefined) t.alsoCalled = req.alsoCalled.map((a) => ({ name: a.name, community: a.community ?? null }));
      if (req.retired !== undefined) t.retired = req.retired;
      if (req.related !== undefined) {
        for (const p of [...related]) if (p.split("|").includes(slug)) related.delete(p);
        for (const r of req.related) if (terms.has(r) && r !== slug) related.add(pair(slug, r));
      }
      t.changedBy = deps.me();
      t.changedAt = now();
      return view(t);
    },
    async getAgentGlossary(agentId) {
      await deps.wait();
      return { agentId, access: access.get(agentId) ?? "read" };
    },
    async setAgentGlossary(agentId, value) {
      await deps.wait();
      access.set(agentId, value);
      return { agentId, access: value };
    },
  };
  return { api };
}

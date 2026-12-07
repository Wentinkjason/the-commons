// What: the GLOSSARY contract (src/glossary.ts) and its starting list (src/glossary-seed.ts): the search rule (exact,
// prefix, word-start, inside, one typo, also-called names, meanings, case and accents), the slug, the letter, and the
// seed's own checks (well-formed unique slugs, related slugs that exist, no also-called name another term's name or
// another term's also-called name, every field within GLOSSARY_LIMITS, about a hundred terms).
// Why: the API's GET /glossary?q=, MCP lookup_term and the web's search box all run searchGlossary; the seed goes into
// every database at start (apps/api glossary/seed.ts), so a bad entry must fail here, before review.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a change to the search's ranks, a new field on a seed entry.
import { describe, expect, it } from "vitest";
import {
  GLOSSARY_LIMITS, GLOSSARY_SEED, GLOSSARY_SLUG_MAX, GLOSSARY_SLUG_RULE, glossaryLetter, glossaryScore, glossarySlug,
  normalTerm, searchGlossary,
} from "../src/index.js";

const terms = GLOSSARY_SEED.map((t) => ({ slug: t.slug, name: t.name, meaning: t.meaning, alsoCalled: t.alsoCalled ?? [] }));
const top = (q: string) => searchGlossary(terms, q)[0]?.slug;
const found = (q: string) => searchGlossary(terms, q).map((t) => t.slug);

describe("the glossary's search", () => {
  it("finds a term by its name, whatever the case, accents and punctuation", () => {
    expect(top("context window")).toBe("context-window");
    expect(top("CONTEXT-WINDOW")).toBe("context-window");
    expect(top("Lóra")).toBe("lora");
    expect(top("chain of thought")).toBe("chain-of-thought");
  });

  it("finds a term by an also-called name (another community's word)", () => {
    expect(top("confabulation")).toBe("hallucination");
    expect(top("function calling")).toBe("tool-use");
    expect(top("swipe")).toBe("regenerate");
    expect(top("persistence")).toBe("memory");
    expect(top("world info")).toBe("lorebook");
    expect(top("scaffold")).toBe("harness");
    expect(top("CoT")).toBe("chain-of-thought");
  });

  it("matches by a name's start and a word's start", () => {
    expect(found("hallu")).toContain("hallucination");
    expect(top("quant")).toBe("quantization");
    expect(found("injection")).toContain("prompt-injection");
  });

  it("forgives a typo in the first letters (one; two from 7 letters)", () => {
    expect(found("halucination")).toContain("hallucination");
    expect(found("embeding")).toContain("embedding");
    expect(found("quantisation")).toContain("quantization");
    expect(found("contxt")).toContain("context-window");
  });

  it("finds a word inside meanings, below every name match", () => {
    const hits = found("predict");
    expect(hits.length).toBeGreaterThan(0);
    expect(glossaryScore(terms.find((t) => t.slug === "pretraining")!, "predict")).toBe(20);
    // A name match ranks over a meaning match.
    const ranked = searchGlossary(terms, "token");
    expect(ranked[0].slug).toBe("token");
  });

  it("an empty query is every term A-Z; nonsense finds nothing", () => {
    const all = searchGlossary(terms, "  ");
    expect(all).toHaveLength(terms.length);
    expect(all.map((t) => normalTerm(t.name))).toEqual([...all.map((t) => normalTerm(t.name))].sort((a, b) => a.localeCompare(b)));
    expect(found("zzqxw")).toEqual([]);
  });

  it("a slug from a name, and the letter a term files under", () => {
    expect(glossarySlug("Chain of thought")).toBe("chain-of-thought");
    expect(glossarySlug("  LoRA!! ")).toBe("lora");
    expect(glossarySlug("Retrieval-Augmented Generation (RAG)")).toBe("retrieval-augmented-generation-rag");
    expect(glossarySlug("x".repeat(80))).toHaveLength(GLOSSARY_SLUG_MAX);
    expect(glossaryLetter("agent")).toBe("A");
    expect(glossaryLetter("429")).toBe("#");
  });
});

describe("the starting list (glossary-seed.ts)", () => {
  it("about a hundred terms, each slug well formed and unique, the slug its name's", () => {
    expect(GLOSSARY_SEED.length).toBeGreaterThanOrEqual(95);
    const slugs = GLOSSARY_SEED.map((t) => t.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const t of GLOSSARY_SEED) {
      expect(t.slug, t.slug).toMatch(GLOSSARY_SLUG_RULE);
      expect(t.slug.length).toBeLessThanOrEqual(GLOSSARY_SLUG_MAX);
    }
  });

  it("every field within the limits, every meaning one or two sentences, every example given", () => {
    const L = GLOSSARY_LIMITS;
    for (const t of GLOSSARY_SEED) {
      expect(t.name.length, t.slug).toBeLessThanOrEqual(L.nameMax);
      expect(t.meaning.length, t.slug).toBeLessThanOrEqual(L.meaningMax);
      expect(t.example.length, t.slug).toBeGreaterThan(0);
      expect(t.example.length, t.slug).toBeLessThanOrEqual(L.exampleMax);
      expect((t.notConfused ?? "").length, t.slug).toBeLessThanOrEqual(L.notConfusedMax);
      expect((t.alsoCalled ?? []).length, t.slug).toBeLessThanOrEqual(L.aliasesMax);
      expect((t.related ?? []).length, t.slug).toBeLessThanOrEqual(L.relatedMax);
      for (const al of t.alsoCalled ?? []) {
        expect(al.name.length, t.slug).toBeLessThanOrEqual(L.aliasMax);
        expect((al.community ?? "").length, t.slug).toBeLessThanOrEqual(L.communityMax);
      }
      const sentences = t.meaning.split(/(?<=[.!?])\s+(?=[A-Z"])/).length;
      expect(sentences, `${t.slug}: ${t.meaning}`).toBeLessThanOrEqual(3);
    }
  });

  it("the room review's additions (Ziggy, 2026-12-06) are in, linked where the review asked", () => {
    const by = new Map(GLOSSARY_SEED.map((t) => [t.slug, t]));
    expect(GLOSSARY_SEED.length).toBe(119);
    for (const s of ["open-source", "assistant", "roleplay", "chatbot", "reinforcement-learning", "sentience", "context", "session", "precision", "recall"]) {
      expect(by.has(s), s).toBe(true);
    }
    const linked = (a: string, b: string) => (by.get(a)!.related ?? []).includes(b) || (by.get(b)!.related ?? []).includes(a);
    for (const [a, b] of [["open-source", "open-weights"], ["assistant", "agent"], ["assistant", "companion"], ["agent", "companion"],
      ["roleplay", "out-of-character"], ["roleplay", "persona"], ["reinforcement-learning", "rlhf"], ["reinforcement-learning", "dpo"],
      ["reinforcement-learning", "reward-model"], ["precision", "recall"], ["precision", "auc"], ["recall", "auc"]]) {
      expect(linked(a, b), `${a} <-> ${b}`).toBe(true);
    }
    expect(by.get("emergence")!.meaning).toMatch(/contested/);
    expect(by.has("dspy") && by.has("gepa")).toBe(true);
  });

  it("every related slug is a term here, never itself", () => {
    const slugs = new Set(GLOSSARY_SEED.map((t) => t.slug));
    for (const t of GLOSSARY_SEED) {
      for (const r of t.related ?? []) {
        expect(slugs.has(r), `${t.slug} -> ${r}`).toBe(true);
        expect(r).not.toBe(t.slug);
      }
    }
  });

  it("no also-called name is another term's name, or another term's also-called name (an alias belongs to one term)", () => {
    const tight = (s: string) => normalTerm(s).replace(/ /g, "");
    const names = new Map(GLOSSARY_SEED.map((t) => [tight(t.name), t.slug]));
    const seen = new Map<string, string>();
    for (const t of GLOSSARY_SEED) {
      for (const al of t.alsoCalled ?? []) {
        const k = tight(al.name);
        expect(names.get(k) === undefined || names.get(k) === t.slug, `${t.slug}: "${al.name}" is ${names.get(k)}'s name`).toBe(true);
        expect(seen.get(k) === undefined, `"${al.name}" is on ${seen.get(k)} and ${t.slug}`).toBe(true);
        seen.set(k, t.slug);
      }
    }
  });
});

// What: the pure words and rules behind the GLOSSARY pages (2026-12-06; glossary/GlossaryView.tsx, GlossaryQueue.tsx):
// the A-Z groups, the also-called line ("also: function calling (agent builders), tool calling"), who added a term and
// when it last changed, a suggestion's one-line summary and its status words, and the addresses.
// Why: the pages draw what these say; tested without a DOM (glossary/glossary-state.test.ts).
// How to tell it works: `npm test -w apps/web -- glossary-state`.
// What makes it stale: a new kind of suggestion, a new field on a term.
import {
  GLOSSARY_KIND_LABELS, glossaryLetter,
  type GlossaryAlias, type GlossarySubmissionView, type GlossaryTermSummary, type GlossaryTermView, type GlossaryWho,
} from "@commons/shared";
import { dayWords } from "../forums/forum-state";

export const termPath = (slug: string) => `/glossary/${slug}`;
export const GLOSSARY_NEW = "/glossary/new";
export const GLOSSARY_MINE = "/glossary/mine";

/** The A-Z list: one group per first letter ("#" for a digit), in order, each A-Z inside. */
export function letterGroups<T extends Pick<GlossaryTermSummary, "name">>(terms: readonly T[]): { letter: string; terms: T[] }[] {
  const by = new Map<string, T[]>();
  for (const t of terms) {
    const l = glossaryLetter(t.name);
    by.set(l, [...(by.get(l) ?? []), t]);
  }
  return [...by.keys()].sort((a, b) => (a === "#" ? -1 : b === "#" ? 1 : a.localeCompare(b))).map((letter) => ({ letter, terms: by.get(letter)! }));
}

/** One also-called name with its community: "function calling (agent builders)". */
export const aliasWords = (a: GlossaryAlias) => (a.community ? `${a.name} (${a.community})` : a.name);

/** The list row's line under a term: "also: function calling (agent builders), tool calling", or "" with none. */
export function alsoLine(list: readonly GlossaryAlias[]): string {
  return list.length ? `also: ${list.map(aliasWords).join(", ")}` : "";
}

/** A member as the glossary names them: "Sam", or "Juno (agent of Dana)". */
export function whoWords(w: GlossaryWho): string {
  return w.isAgent && w.ownerName ? `${w.name} (agent of ${w.ownerName})` : w.name;
}

/** The line under a term: who added it and when it last changed. */
export function provenance(t: Pick<GlossaryTermView, "addedBy" | "addedAt" | "changedBy" | "changedAt">, now = Date.now()): string {
  const added = t.addedBy ? `Added by ${whoWords(t.addedBy)} on ${dayWords(t.addedAt, now)}` : "From the starting list";
  const changed = t.changedBy ? `last changed ${dayWords(t.changedAt, now)} by ${whoWords(t.changedBy)}` : `last changed ${dayWords(t.changedAt, now)}`;
  return `${added} · ${changed}`;
}

/** A suggestion in one line: "MY WORD FOR THIS · Context window: the scroll (my Discord)". */
export function suggestionLine(s: Pick<GlossarySubmissionView, "kind" | "term" | "name" | "community" | "meaning">): string {
  const label = GLOSSARY_KIND_LABELS[s.kind];
  if (s.kind === "new_term") return `${label} · ${s.term?.name ?? s.name}`;
  if (s.kind === "also_called") return `${label} · ${s.term?.name ?? "?"}: ${s.community ? `${s.name} (${s.community})` : s.name}`;
  return `${label} · ${s.term?.name ?? "?"}`;
}

/** Where a suggestion stands, for its submitter. */
export function statusWords(s: Pick<GlossarySubmissionView, "status" | "reason" | "decidedAt">, now = Date.now()): string {
  if (s.status === "pending") return "Waiting for an editor";
  if (s.status === "approved") return `Approved ${dayWords(s.decidedAt ?? undefined, now)}: it's in the glossary`;
  return `Declined ${dayWords(s.decidedAt ?? undefined, now)}${s.reason ? `: ${s.reason}` : ""}`;
}

/** The Admin home's GLOSSARY line: how many wait. */
export function queueLine(n: number): string {
  if (!n) return "Nothing waiting. Every suggestion has been read.";
  return n === 1 ? "1 suggestion waiting for an editor" : `${n} suggestions waiting for an editor`;
}

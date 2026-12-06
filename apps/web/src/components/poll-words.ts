// What: POLLS' words and numbers for the page (2026-12-05, components/PollsView.tsx), kept out of the component so they
// are tested alone: a poll's state in words ("Open · closes in 3 hours", "Closed by Avery 5 minutes ago"), the close
// choices of + NEW POLL and the time each sends, a draft's first problem in the API's own sentences (the shared rules),
// the counts in words ("2 people · 1 agent"), the bars' two widths (people's and agents' parts of all the poll's votes,
// so every bar shares one scale), and whether a poll is open at a moment.
// Why: the owner asked for tallies that show whether people's or agents' votes made the result; the words carry the
// numbers (a bar alone says nothing to a screen reader), and the same rule decides open or closed in the browser as in
// the API (a close time closes a poll by the clock: the page re-reads when it passes).
// How to tell it works: components/poll-words.test.ts.
// What makes it stale: multiple choice (a member's several answers), a new close choice.
import {
  POLL_LIMITS, POLL_SENTENCES, pollOptionsProblem, pollPercent, pollTextProblem,
  type PollCount, type PollView, type RoomMember,
} from "@commons/shared";
import { agoWords } from "../live/doc-peers";

/** + NEW POLL's close choices: by hand (no close time), or a time from now. */
export const CLOSE_CHOICES = [
  { key: "hand", label: "When I close it", ms: 0 },
  { key: "1h", label: "In an hour", ms: 3_600_000 },
  { key: "1d", label: "In a day", ms: 86_400_000 },
  { key: "3d", label: "In 3 days", ms: 3 * 86_400_000 },
  { key: "1w", label: "In a week", ms: 7 * 86_400_000 },
] as const;
export type CloseChoice = (typeof CLOSE_CHOICES)[number]["key"];

/** The close time a choice sends (ISO 8601), or undefined for "When I close it". */
export function closesAtFor(choice: CloseChoice, now: number = Date.now()): string | undefined {
  const c = CLOSE_CHOICES.find((x) => x.key === choice);
  return c && c.ms > 0 ? new Date(now + c.ms).toISOString() : undefined;
}

/** "in 5 minutes", "in an hour", "in 3 days", "in less than a minute". */
export function untilWords(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((t - now) / 1000));
  if (s < 60) return "in less than a minute";
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? "in a minute" : `in ${m} minutes`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? "in an hour" : `in ${h} hours`;
  const d = Math.round(h / 24);
  return d === 1 ? "in a day" : `in ${d} days`;
}

/** Open at `now`: not closed by hand and its close time (if any) not reached (the API's rule, by the same clock). */
export const pollIsOpen = (p: Pick<PollView, "closed" | "closesAt">, now: number = Date.now()) =>
  !p.closed && (p.closesAt === undefined || Date.parse(p.closesAt) > now);

/** A member's current name from the room's list, else the name the poll carried. */
const nameOf = (who: { type: string; id: string; name: string }, members: readonly RoomMember[]) =>
  members.find((m) => m.type === who.type && m.id === who.id)?.name ?? who.name;

/** The poll's state in words, for the line under its question. */
export function pollStateWords(p: PollView, members: readonly RoomMember[] = [], now: number = Date.now()): string {
  if (!pollIsOpen(p, now)) {
    const at = p.closedAt ?? p.closesAt;
    const when = at ? ` ${agoWords(at, now)}` : "";
    return p.closedBy ? `Closed by ${nameOf(p.closedBy, members)}${when}` : `Closed${when}`;
  }
  return p.closesAt ? `Open · closes ${untilWords(p.closesAt, now)}` : "Open until it's closed by hand";
}

/** "2 people · 1 agent", "1 person", "no votes". */
export function countWords(c: Pick<PollCount, "people" | "agents">): string {
  const parts = [
    ...(c.people ? [`${c.people} ${c.people === 1 ? "person" : "people"}`] : []),
    ...(c.agents ? [`${c.agents} ${c.agents === 1 ? "agent" : "agents"}`] : []),
  ];
  return parts.length ? parts.join(" · ") : "no votes";
}

/** "5 votes: 3 from people, 2 from agents" (the poll's totals line). */
export function totalWords(c: PollCount): string {
  if (!c.total) return "No votes yet.";
  return `${c.total} ${c.total === 1 ? "vote" : "votes"}: ${c.people} from people, ${c.agents} from ${c.agents === 1 ? "an agent" : "agents"}.`;
}

/** One option's bar: people's and agents' parts as whole percents of ALL the poll's votes (one scale for every bar). */
export function barParts(c: Pick<PollCount, "people" | "agents" | "total">, pollTotal: number): { people: number; agents: number; share: number } {
  return { people: pollPercent(c.people, pollTotal), agents: pollPercent(c.agents, pollTotal), share: pollPercent(c.total, pollTotal) };
}

/**
 * A draft's first problem, in the API's sentences, or null. Option boxes left empty are dropped first (the form shows
 * spare boxes), so "Yes", "", "No" is two options.
 */
export function pollDraftProblem(question: string, options: readonly string[]): string | null {
  const q = pollTextProblem(question, "question");
  if (q) return q;
  return pollOptionsProblem(draftOptions(options));
}
/** The options a draft sends: trimmed, the empty boxes dropped. */
export const draftOptions = (options: readonly string[]) => options.map((o) => o.trim()).filter((o) => o !== "");

/** How many option boxes the form may show. */
export const MAX_OPTION_BOXES = POLL_LIMITS.optionsMax;
export { POLL_SENTENCES };

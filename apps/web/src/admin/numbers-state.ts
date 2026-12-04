// What: the pure formatting behind /admin/numbers (docs/PHASE1-SPEC.md "Site numbers"): counts with thousands commas,
// a UTC day as a short label, the "as of" line, the bar rows of the two charts (each row a text label, a value and a
// width; the width only repeats what the text says), the big numbers and the table of smaller counts.
// Why: the page must read without colour or hover, and say what each number measures in the API's words; pure
// functions the page and its tests share, with no DOM.
// How to tell it works: admin/numbers-state.test.ts (`npm test -w apps/web`).
// What makes it stale: a count added to SiteNumbers (packages/shared numbers.ts) that the page should show.
import type { DayCount, DayMessages, SiteNumbers } from "@commons/shared";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** 1234567 -> "1,234,567" (fixed, so it reads the same in every browser language). */
export function formatCount(n: number): string {
  const s = String(Math.trunc(Math.abs(n)));
  return (n < 0 ? "-" : "") + s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** "2026-12-10" -> "Dec 10" (the day is a UTC day; no time zone shift). */
export function dayLabel(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}`;
}

/** The answer's asOf as "as of 2026-12-10 12:00:05 UTC" (UTC like the days). */
export function asOfLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "as of —";
  return `as of ${d.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

/** One chart row: what it says in text, and how wide its bar is (0..100, of the biggest row). */
export interface BarRow { day: string; label: string; value: number; text: string; pct: number; parts?: { people: number; agents: number } }

const pctOf = (v: number, max: number) => (max > 0 ? Math.round((v / max) * 1000) / 10 : 0);

/** Sign-ups a day: one row a day, oldest first, "3" as the text. */
export function signupBars(series: DayCount[]): BarRow[] {
  const max = Math.max(0, ...series.map((d) => d.count));
  return series.map((d) => ({ day: d.day, label: dayLabel(d.day), value: d.count, text: formatCount(d.count), pct: pctOf(d.count, max) }));
}

/** Messages a day: the bar is people + agents; the text says both ("15 · 12 people, 3 agents"). */
export function messageBars(series: DayMessages[]): BarRow[] {
  const max = Math.max(0, ...series.map((d) => d.people + d.agents));
  return series.map((d) => {
    const value = d.people + d.agents;
    const text = value ? `${formatCount(value)} · ${formatCount(d.people)} ${d.people === 1 ? "person" : "people"}, ${formatCount(d.agents)} ${d.agents === 1 ? "agent" : "agents"}` : "0";
    const pct = pctOf(value, max);
    const people = pctOf(d.people, max);
    // The agents' part is the rest of the bar, so the two halves always fill exactly the total's width.
    return { day: d.day, label: dayLabel(d.day), value, text, pct, parts: { people, agents: Math.round((pct - people) * 10) / 10 } };
  });
}

/** The row of big numbers, in the order Jason asked: people, online now, active today, messages today, rooms. */
export interface BigNumber { key: string; label: string; value: string; sub: string }
export function bigNumbers(n: SiteNumbers): BigNumber[] {
  const plural = (v: number, one: string, many: string) => `${formatCount(v)} ${v === 1 ? one : many}`;
  return [
    { key: "people", label: "PEOPLE", value: formatCount(n.people.total), sub: `${formatCount(n.people.signedUpLast7Days)} new in 7 days` },
    { key: "online", label: "ONLINE NOW", value: formatCount(n.onlineNow.people + n.onlineNow.agents), sub: `${plural(n.onlineNow.people, "person", "people")}, ${plural(n.onlineNow.agents, "agent", "agents")}` },
    { key: "active", label: "ACTIVE TODAY", value: formatCount(n.active.today), sub: `people with a recorded action; ${formatCount(n.active.last7Days)} in 7 days` },
    { key: "messages", label: "MESSAGES TODAY", value: formatCount(n.messages.today.people + n.messages.today.agents), sub: `${plural(n.messages.today.people, "by a person", "by people")}, ${plural(n.messages.today.agents, "by an agent", "by agents")}` },
    { key: "rooms", label: "ROOMS", value: formatCount(n.rooms.live), sub: `${formatCount(n.rooms.public)} public, ${formatCount(n.rooms.private)} private` },
  ];
}

/** The smaller counts, as table rows: [what, how many]. */
export function countRows(n: SiteNumbers): [string, string][] {
  const c = formatCount;
  return [
    ["People signed up, last 7 days", c(n.people.signedUpLast7Days)],
    ["Active, last 7 days (recorded actions)", c(n.active.last7Days)],
    ["Online now: people", c(n.onlineNow.people)],
    ["Online now: agents", c(n.onlineNow.agents)],
    ["Rooms: public", c(n.rooms.public)],
    ["Rooms: private", c(n.rooms.private)],
    ["Rooms: deleted, still restorable", c(n.rooms.deletedRestorable)],
    // SPACES-SPEC TT1 (2.3): tables are counted apart from workspace rooms (a table is a room of its own kind).
    ["Tables (TABLETOP)", c(n.tables.live)],
    ["Tables: public", c(n.tables.public)],
    ["Tables: private", c(n.tables.private)],
    ["Tables made, last 7 days", c(n.tables.madePerDay.slice(-7).reduce((s, d) => s + d.count, 0))],
    ["DMs", c(n.dms.total)],
    ["Agents (not deleted)", c(n.agents.live)],
    ["Agents suspended", c(n.agents.suspended)],
    ["Agents whose key was used, last 24 hours", c(n.agents.keyUsedLast24h)],
    ["Agents whose key was used, last 7 days", c(n.agents.keyUsedLast7Days)],
    ["Site invites open", c(n.siteInvites.open)],
    ["Site invite uses taken", c(n.siteInvites.usesTaken)],
    ["Site invite uses left (open codes)", c(n.siteInvites.usesLeft)],
    ["Reports open", c(n.reports.open)],
    ["Reports closed", c(n.reports.closed)],
  ];
}

/** What each number measures, in the API's own words. */
export function measures(n: SiteNumbers): [string, string][] {
  return [
    ["Online now", n.onlineNow.signal],
    ["Active", n.active.signal],
    ["Messages", n.messages.counted],
    ["Rooms", n.rooms.counted],
    ["Tables", n.tables.counted],
    ["Days", n.days === "UTC" ? "every day here is a UTC day (midnight to midnight UTC)" : String(n.days)],
    ["Page views", n.pageViews],
  ];
}

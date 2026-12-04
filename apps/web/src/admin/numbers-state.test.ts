// What: the pure formatting of /admin/numbers (admin/numbers-state.ts) and the mock's seeded answer (api/mock-numbers.ts):
// counts with commas, UTC day labels, the "as of" line, each bar row's text and width (the text alone carries the
// value), the big numbers in Jason's order, the table, the API's own words for what each number measures, and the mock's
// 404 for anyone who isn't a site admin.
// Why: the page must read without colour or hover and never claim more than the API measured.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: SiteNumbers (packages/shared numbers.ts) changing shape.
import { describe, expect, it } from "vitest";
import { ACTIVE_SIGNAL, ONLINE_SIGNAL, PAGE_VIEWS_NOT_COUNTED, SITE_NUMBERS_DAYS, TABLES_COUNTED, type Me } from "@commons/shared";
import { asOfLabel, bigNumbers, countRows, dayLabel, formatCount, measures, messageBars, signupBars } from "./numbers-state";
import { mockNumbers, seededNumbers } from "../api/mock-numbers";
import { ApiRequestError } from "../api/errors";

const NOW = Date.parse("2026-12-10T12:34:56.789Z");

describe("numbers-state", () => {
  it("formatCount: whole numbers with commas, the same in every browser language", () => {
    expect(formatCount(0)).toBe("0");
    expect(formatCount(7)).toBe("7");
    expect(formatCount(999)).toBe("999");
    expect(formatCount(1000)).toBe("1,000");
    expect(formatCount(1234567)).toBe("1,234,567");
    expect(formatCount(-4200)).toBe("-4,200");
  });

  it("dayLabel: a UTC day as Mon D, with no time-zone shift; anything else as given", () => {
    expect(dayLabel("2026-12-10")).toBe("Dec 10");
    expect(dayLabel("2026-01-01")).toBe("Jan 1");
    expect(dayLabel("2026-11-27")).toBe("Nov 27");
    expect(dayLabel("not a day")).toBe("not a day");
  });

  it("asOfLabel: the API's time in UTC, to the second", () => {
    expect(asOfLabel("2026-12-10T12:34:56.789Z")).toBe("as of 2026-12-10 12:34:56 UTC");
    expect(asOfLabel("nonsense")).toBe("as of —");
  });

  it("signupBars: one row a day, the text is the value, the biggest day is the full width", () => {
    const rows = signupBars([{ day: "2026-12-08", count: 0 }, { day: "2026-12-09", count: 1 }, { day: "2026-12-10", count: 4 }]);
    expect(rows.map((r) => [r.label, r.text, r.pct])).toEqual([["Dec 8", "0", 0], ["Dec 9", "1", 25], ["Dec 10", "4", 100]]);
    expect(signupBars([{ day: "2026-12-10", count: 0 }])[0].pct).toBe(0); // nothing at all: no bar, no division by zero
  });

  it("messageBars: the text says the total and both halves; the halves' widths add up to the total's", () => {
    const rows = messageBars([
      { day: "2026-12-09", people: 1, agents: 1 },
      { day: "2026-12-10", people: 12, agents: 3 },
      { day: "2026-12-11", people: 0, agents: 0 },
    ]);
    expect(rows[0].text).toBe("2 · 1 person, 1 agent");
    expect(rows[1].text).toBe("15 · 12 people, 3 agents");
    expect(rows[2].text).toBe("0");
    expect(rows[1].pct).toBe(100);
    expect(rows[1].parts).toEqual({ people: 80, agents: 20 });
    expect(rows[0].parts!.people + rows[0].parts!.agents).toBeCloseTo(rows[0].pct, 5);
  });

  it("bigNumbers: people, online now, active today, messages today, rooms, in that order, each with its sub-line", () => {
    const n = seededNumbers(NOW);
    const big = bigNumbers(n);
    expect(big.map((b) => b.label)).toEqual(["PEOPLE", "ONLINE NOW", "ACTIVE TODAY", "MESSAGES TODAY", "ROOMS"]);
    expect(big.map((b) => b.value)).toEqual(["14", "5", "5", "14", "7"]);
    expect(big[1].sub).toBe("3 people, 2 agents");
    expect(big[2].sub).toMatch(/recorded action/); // never "visitors" or "users online": it says what it counts
    expect(big[3].sub).toBe("11 by people, 3 by agents");
  });

  it("countRows and measures: every smaller count, and the API's own words for what each number measures", () => {
    const n = seededNumbers(NOW);
    const rows = Object.fromEntries(countRows(n));
    expect(rows["DMs"]).toBe("6");
    // SPACES-SPEC TT1: tables apart from rooms.
    expect(rows["Tables (TABLETOP)"]).toBe("2");
    expect(rows["Tables: public"]).toBe("1");
    expect(rows["Tables made, last 7 days"]).toBe("1");
    expect(rows["Reports open"]).toBe("1");
    expect(rows["Site invite uses left (open codes)"]).toBe("4");
    expect(rows["Agents whose key was used, last 24 hours"]).toBe("2");
    const m = Object.fromEntries(measures(n));
    expect(m["Online now"]).toBe(ONLINE_SIGNAL);
    expect(m["Active"]).toBe(ACTIVE_SIGNAL);
    expect(m["Page views"]).toBe(PAGE_VIEWS_NOT_COUNTED);
    expect(m["Tables"]).toBe(TABLES_COUNTED);
    expect(m["Days"]).toMatch(/UTC/);
  });
});

describe("the mock's numbers", () => {
  const me = (isSiteAdmin: boolean) => ({ id: "u", email: "x@example.com", displayName: "X", ...(isSiteAdmin ? { isSiteAdmin } : {}) }) as unknown as Me;
  const deps = (admin: boolean) => ({ me: () => me(admin), requireSession: () => undefined, wait: async () => undefined, now: () => NOW });

  it("seeds SITE_NUMBERS_DAYS UTC days ending today, for the mock's site admin", async () => {
    const n = await mockNumbers(deps(true)).siteNumbers();
    expect(n.people.signupsPerDay).toHaveLength(SITE_NUMBERS_DAYS);
    expect(n.messages.perDay.at(-1)!.day).toBe("2026-12-10");
    expect(n.messages.perDay[0].day).toBe("2026-11-27");
    expect(n.messages.today).toEqual({ people: n.messages.perDay.at(-1)!.people, agents: n.messages.perDay.at(-1)!.agents });
    expect(n.people.signedUpLast7Days).toBe(n.people.signupsPerDay.slice(-7).reduce((s, d) => s + d.count, 0));
    expect(n.asOf).toBe(new Date(NOW).toISOString());
  });

  it("is the API's 404 to anyone who isn't a site admin", async () => {
    const err = await mockNumbers(deps(false)).siteNumbers().catch((e) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err.status).toBe(404);
    expect(err.message).toBe("Not found");
  });
});

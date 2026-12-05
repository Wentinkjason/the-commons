// What: the pure formatting of OPERATIONS (admin/operations-state.ts) on the mock's seeded answer and on hand-made
// edge cases: bytes, durations, response times and shares written out; every section present in Jason's order with
// every number carrying its sentence; the "not measured here" and "not visible" notes reaching the page; the 24-hour bars.
// Why: the page reads without colour or hover and says what each number measures.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: a number added to SiteOperations that the page should show.
import { describe, expect, it } from "vitest";
import { OPERATIONS_MEASURES, OPERATIONS_SENTENCES } from "@commons/shared";
import { seededOperations } from "../api/mock-operations";
import {
  activityRows, callBars, formatBytes, formatDuration, formatMs, formatShare, hourBars, hourLabel, namedRows, sections, utcShort,
} from "./operations-state";

const NOW = Date.parse("2026-12-10T12:34:56Z");

describe("operations formatting", () => {
  it("bytes, durations, times, shares, hours", () => {
    expect(formatBytes(512)).toBe("512 bytes");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(182 * 1024 ** 2)).toBe("182 MB");
    expect(formatBytes(31.4 * 1024 ** 3)).toBe("31 GB");
    expect(formatBytes(3.8 * 1024 ** 3)).toBe("3.8 GB");
    expect(formatBytes(-1)).toBe("—");
    expect(formatDuration(45)).toBe("45 s");
    expect(formatDuration(1420)).toBe("23 min 40 s");
    expect(formatDuration(3 * 3600 + 120)).toBe("3 h 2 min");
    expect(formatDuration(93784)).toBe("1 d 2 h");
    expect(formatMs(null)).toBe("—");
    expect(formatMs(5)).toBe("under 5 ms");
    expect(formatMs(1500)).toBe("under 1.5 s");
    expect(formatShare(null)).toBe("—");
    expect(formatShare(0)).toBe("0%");
    expect(formatShare(0.0002)).toBe("0.02%");
    expect(formatShare(0.00001)).toBe("under 0.01%");
    expect(formatShare(0.25)).toBe("25%");
    expect(hourLabel("2026-12-10T07:00:00.000Z")).toBe("07:00");
    expect(utcShort("2026-12-10T03:17:42.000Z")).toBe("2026-12-10 03:17 UTC");
  });

  it("five sections in order, every number with a value and its sentence", () => {
    const s = sections(seededOperations(NOW));
    expect(s.map((x) => x.title)).toEqual(["SERVER", "VISITORS", "PEOPLE AND AGENTS", "ACTIVITY", "TROUBLE"]);
    const all = s.flatMap((x) => x.stats);
    const sentences = new Set<string>(Object.values(OPERATIONS_MEASURES));
    for (const st of all) {
      expect(st.value, st.key).not.toBe("");
      expect(sentences.has(st.what), `${st.key}'s sentence`).toBe(true);
    }
    const byKey = Object.fromEntries(all.map((x) => [x.key, x]));
    expect(byKey.uptime.value).toBe("3 d 4 h");
    expect(byKey.cpu.value).toBe("0.42 / 0.31 / 0.27");
    expect(byKey.disk.value).toBe("31 GB");
    expect(byKey.database.value).toBe("48 MB");
    expect(byKey.responses15m.value).toBe("p50 under 5 ms");
    expect(byKey.backup.sub).toBe("copied off the box");
    expect(byKey.new.value).toBe("0 / 1 / 3");
    expect(byKey.averageVisit.value).toBe("23 min 40 s");
    expect(byKey.pageLoads.sub).toBe("Sign in 5, Make an account 2, A room invite 1; 76 in 7 days");
    expect(byKey.reports.sub).toBe("forums 1, rooms 0, Library 0, site 0");
  });

  it("what isn't measured says so, never a guessed number", () => {
    const o = seededOperations(NOW);
    o.server.database = null;
    o.server.databaseNote = OPERATIONS_SENTENCES.databaseNotMeasured;
    o.server.disk = null;
    o.server.diskNote = OPERATIONS_SENTENCES.diskUnreadable;
    o.server.backup = null;
    o.server.backupNote = OPERATIONS_SENTENCES.backupNotVisible;
    o.server.cpu = { ...o.server.cpu, measured: false };
    o.visitors.peopleTodayAtLeast = true;
    o.visitors.averageVisitSec = null;
    o.visitors.visitsEndedToday = 0;
    const by = Object.fromEntries(sections(o).flatMap((x) => x.stats).map((x) => [x.key, x]));
    expect([by.database.value, by.database.sub]).toEqual(["—", OPERATIONS_SENTENCES.databaseNotMeasured]);
    expect([by.disk.value, by.disk.sub]).toEqual(["—", OPERATIONS_SENTENCES.diskUnreadable]);
    expect([by.backup.value, by.backup.sub]).toEqual(["—", "not visible from the API"]);
    expect(by.cpu.value).toBe("—");
    expect(by.peopleToday.value).toMatch(/^at least /);
    expect([by.averageVisit.value, by.averageVisit.sub]).toEqual(["—", "no visit has ended today"]);
    o.server.backup = { lastOkAt: "2026-12-09T03:17:00.000Z", offBox: "not copied", failedAt: "2026-12-10T03:17:05.000Z", failure: "only 1500 MB free", source: "markers" };
    const b = sections(o).flatMap((x) => x.stats).find((x) => x.key === "backup")!;
    expect(b.sub).toBe("NOT copied off the box; the last run FAILED 2026-12-10 03:17 UTC: only 1500 MB free");
  });

  it("the 24-hour bars, the made table, the trouble lists", () => {
    const o = seededOperations(NOW);
    const hours = hourBars(o.activity.messagesPerHour);
    expect(hours).toHaveLength(24);
    expect(hours[23].label).toBe("12:00");
    expect(hours[0].label).toBe("13:00");
    expect(Math.max(...hours.map((h) => h.pct))).toBe(100);
    const calls = callBars(o.people.agentCallsPerHour);
    expect(calls[23].text).toBe("19 · REST 14, MCP 3, waits 2");
    expect(calls[4].text).toBe("0");
    expect(activityRows(o.activity.today, o.activity.last7Days)[0]).toEqual(["Messages", "14", "109"]);
    expect(namedRows([], "None.")).toEqual([["None.", "0"]]);
    expect(namedRows(o.trouble.rateLimited, "None.")).toEqual([["agent.calls", "2"], ["POST /api/v1/auth/login", "1"]]);
  });
});

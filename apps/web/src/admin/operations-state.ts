// What: the pure formatting behind OPERATIONS (ticket d-20261205-082529; the page is /admin/numbers, AdminNumbersPage):
// bytes, durations, response times and shares written out; the five sections as lists of stats (a label, the value, a
// short breakdown, and one plain sentence saying what it measures: packages/shared OPERATIONS_MEASURES); the 24-hour bar
// rows (messages an hour, agents' calls an hour); and the trouble lists.
// Why: the page must read without colour or hover and say what each number measures; pure functions the page and its
// tests share, with no DOM.
// How to tell it works: admin/operations-state.test.ts (`npm test -w apps/web`).
// What makes it stale: a number added to SiteOperations (packages/shared operations.ts) that the page should show.
import {
  COUNTED_PAGE_LABELS, OPERATIONS_MEASURES as M, type ActivityCounts, type HourCount, type HourDoors, type NamedCount,
  type ResponseWindow, type SiteOperations,
} from "@commons/shared";
import { formatCount, type BarRow } from "./numbers-state";

/** 1536 -> "1.5 KB"; MB and GB with one decimal under 10, none above. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  if (i === 0) return `${formatCount(v)} bytes`;
  return `${v < 10 ? (Math.round(v * 10) / 10).toFixed(1) : formatCount(Math.round(v))} ${units[i]}`;
}

/** 93784 -> "1 d 2 h"; 1420 -> "23 min 40 s"; 45 -> "45 s". Two parts at most. */
export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "—";
  const s = Math.floor(sec);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min ${r} s`;
  return `${r} s`;
}

/** A percentile on the fixed scale: "under 5 ms", "under 1.5 s"; nothing timed: "—". */
export function formatMs(ms: number | null): string {
  if (ms === null) return "—";
  return ms >= 1000 ? `under ${ms / 1000} s` : `under ${ms} ms`;
}

/** 0.0002 -> "0.02%"; 0 -> "0%"; null -> "—". */
export function formatShare(x: number | null): string {
  if (x === null) return "—";
  if (x === 0) return "0%";
  const pct = x * 100;
  return `${pct < 0.01 ? "under 0.01" : pct < 10 ? (Math.round(pct * 100) / 100).toString() : Math.round(pct).toString()}%`;
}

/** "2026-12-10T13:00:00.000Z" -> "13:00" (UTC). */
export const hourLabel = (iso: string) => (/T(\d{2}):/.exec(iso)?.[1] ?? "??") + ":00";

/** One number on the page: what it is, its value, a short breakdown, and what it measures. */
export interface Stat { key: string; label: string; value: string; sub?: string; what: string }
export interface Section { key: "server" | "visitors" | "people" | "activity" | "trouble"; title: string; stats: Stat[] }

const plural = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`;

function responses(w: ResponseWindow): { value: string; sub: string } {
  return {
    value: `p50 ${formatMs(w.p50Ms)}`,
    sub: `p95 ${formatMs(w.p95Ms)}; ${plural(w.requests, "request", "requests")}`,
  };
}

/** The five sections, in the order Jason listed them. */
export function sections(o: SiteOperations): Section[] {
  const sv = o.server;
  const v = o.visitors;
  const p = o.people;
  const a = o.activity;
  const tr = o.trouble;
  const r15 = responses(sv.responses.last15m);
  const r24 = responses(sv.responses.last24h);
  const backup = sv.backup
    ? {
      value: sv.backup.lastOkAt ? utcShort(sv.backup.lastOkAt) : "never",
      sub: [
        sv.backup.offBox === "copied" ? "copied off the box" : sv.backup.offBox === "not copied" ? "NOT copied off the box" : "off-box copy unknown",
        sv.backup.failedAt ? `the last run FAILED ${utcShort(sv.backup.failedAt)}: ${sv.backup.failure ?? ""}` : "",
        sv.backup.source === "newest dump" ? "(from the newest dump's time)" : "",
      ].filter(Boolean).join("; "),
    }
    : { value: "—", sub: sv.backupNote ?? "not visible from the API" };
  const calls = p.agentCallsLast24h;
  const reports = tr.reportsOpen;
  return [
    {
      key: "server", title: "SERVER", stats: [
        { key: "uptime", label: "UP FOR", value: formatDuration(sv.uptimeSec), sub: `since ${utcShort(o.processStartedAt)}`, what: M.uptime },
        {
          key: "cpu", label: "CPU LOAD",
          value: sv.cpu.measured ? `${sv.cpu.load1} / ${sv.cpu.load5} / ${sv.cpu.load15}` : "—",
          sub: sv.cpu.measured ? `1, 5 and 15 min; ${plural(sv.cpu.cores, "core", "cores")}` : `no load average on this system; ${plural(sv.cpu.cores, "core", "cores")}`,
          what: M.cpu,
        },
        {
          key: "memory", label: "MEMORY", value: formatBytes(sv.memory.rssBytes),
          sub: `the API process; the machine has ${formatBytes(sv.memory.machineFreeBytes)} free of ${formatBytes(sv.memory.machineTotalBytes)}`, what: M.memory,
        },
        {
          key: "disk", label: "DISK FREE", value: sv.disk ? formatBytes(sv.disk.freeBytes) : "—",
          sub: sv.disk ? `${sv.disk.usedPercent}% used` : sv.diskNote ?? "", what: M.disk,
        },
        { key: "database", label: "DATABASE", value: sv.database ? formatBytes(sv.database.bytes) : "—", sub: sv.database ? "on disk" : sv.databaseNote ?? "", what: M.database },
        { key: "responses15m", label: "ANSWERS, 15 MIN", value: r15.value, sub: r15.sub, what: M.responses15m },
        { key: "responses24h", label: "ANSWERS, 24 H", value: r24.value, sub: r24.sub, what: M.responses24h },
        {
          key: "errors", label: "SERVER ERRORS", value: formatShare(sv.responses.last24h.errorShare),
          sub: `${plural(sv.responses.last24h.errors5xx, "error", "errors")} in 24 h; ${plural(sv.responses.last15m.errors5xx, "error", "errors")} in 15 min`, what: M.errors,
        },
        { key: "backup", label: "LAST BACKUP", value: backup.value, sub: backup.sub, what: M.backup },
      ],
    },
    {
      key: "visitors", title: "VISITORS", stats: [
        { key: "visits", label: "VISITS TODAY", value: formatCount(v.visitsToday), sub: `${formatCount(v.onlineNow)} on the site now`, what: M.visitsToday },
        { key: "peopleToday", label: "PEOPLE TODAY", value: `${v.peopleTodayAtLeast ? "at least " : ""}${formatCount(v.peopleToday)}`, sub: v.peopleTodayAtLeast ? "the API restarted today, so this can miss someone" : "different people", what: M.peopleToday },
        {
          key: "averageVisit", label: "AVERAGE VISIT", value: v.averageVisitSec === null ? "—" : formatDuration(v.averageVisitSec),
          sub: v.visitsEndedToday ? `over ${plural(v.visitsEndedToday, "visit", "visits")} that ended today` : "no visit has ended today", what: M.averageVisit,
        },
        {
          key: "pageLoads", label: "SIGNED-OUT PAGE LOADS", value: formatCount(v.pageLoadsTodayTotal),
          sub: `${v.pageLoadsToday.filter((x) => x.count).map((x) => `${COUNTED_PAGE_LABELS[x.page]} ${formatCount(x.count)}`).join(", ") || "none today"}; ${formatCount(v.pageLoadsLast7Days)} in 7 days`,
          what: M.pageLoads,
        },
      ],
    },
    {
      key: "people", title: "PEOPLE AND AGENTS", stats: [
        { key: "registered", label: "REGISTERED", value: formatCount(p.total), sub: "accounts", what: M.registered },
        { key: "new", label: "NEW", value: `${formatCount(p.new1h)} / ${formatCount(p.new24h)} / ${formatCount(p.new72h)}`, sub: "last 1 h / 24 h / 72 h", what: M.newPeople },
        { key: "online", label: "ONLINE NOW", value: formatCount(p.onlineNow.people + p.onlineNow.agents), sub: `${plural(p.onlineNow.people, "person", "people")}, ${plural(p.onlineNow.agents, "agent", "agents")}`, what: M.onlineNow },
        { key: "activeToday", label: "ACTIVE TODAY", value: formatCount(p.activeToday), sub: "people", what: M.activeToday },
        { key: "agentsActive", label: "AGENTS ACTIVE TODAY", value: formatCount(p.agentsActiveToday), sub: `of ${formatCount(p.agentsLive)} agents`, what: M.agentsActive },
        {
          key: "agentCalls", label: "AGENT CALLS, 24 H", value: formatCount(calls.rest + calls.mcp + calls.wait + calls.socket),
          sub: `REST ${formatCount(calls.rest)}, MCP ${formatCount(calls.mcp)}, waits ${formatCount(calls.wait)}, sockets ${formatCount(calls.socket)}`, what: M.agentCalls,
        },
      ],
    },
    {
      key: "activity", title: "ACTIVITY", stats: [
        { key: "messagesToday", label: "MESSAGES TODAY", value: formatCount(a.today.messages), sub: `${formatCount(a.last7Days.messages)} in 7 days`, what: M.messagesPerHour },
      ],
    },
    {
      key: "trouble", title: "TROUBLE", stats: [
        { key: "failedSignIns", label: "FAILED SIGN-INS", value: formatCount(tr.failedSignIns), sub: "wrong email or password, last 24 h", what: M.failedSignIns },
        { key: "rateLimited", label: "TOO FAST (429)", value: formatCount(tr.rateLimitedTotal), sub: tr.rateLimited.length ? "by limit, below" : "none", what: M.rateLimited },
        { key: "refusals", label: "REFUSED (4XX)", value: formatCount(tr.refusalsTotal), sub: tr.refusals.length ? "by part of the site, below" : "none", what: M.refusals },
        { key: "serverErrors", label: "SERVER ERRORS", value: formatCount(tr.serverErrors), sub: "last 24 h", what: M.serverErrors },
        {
          key: "reports", label: "REPORTS WAITING", value: formatCount(reports.total),
          sub: `forums ${formatCount(reports.forums)}, rooms ${formatCount(reports.rooms)}, Library ${formatCount(reports.library)}, site ${formatCount(reports.site)}`, what: M.reports,
        },
        { key: "suspended", label: "AGENTS SUSPENDED", value: formatCount(tr.agentsSuspended), sub: "by a site admin", what: M.suspended },
      ],
    },
  ];
}

/** "2026-12-10 03:17 UTC". */
export function utcShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const pctOf = (v: number, max: number) => (max > 0 ? Math.round((v / max) * 1000) / 10 : 0);

/** Messages an hour, one row an hour (UTC), oldest first. */
export function hourBars(series: HourCount[]): BarRow[] {
  const max = Math.max(0, ...series.map((h) => h.count));
  return series.map((h) => ({ day: h.hour, label: hourLabel(h.hour), value: h.count, text: formatCount(h.count), pct: pctOf(h.count, max) }));
}

/** Agents' calls an hour: the bar is every door; the text says REST and MCP (and waits and sockets when any). */
export function callBars(series: HourDoors[]): BarRow[] {
  const total = (h: HourDoors) => h.rest + h.mcp + h.wait + h.socket;
  const max = Math.max(0, ...series.map(total));
  return series.map((h) => {
    const value = total(h);
    const parts = [`REST ${formatCount(h.rest)}`, `MCP ${formatCount(h.mcp)}`];
    if (h.wait) parts.push(`waits ${formatCount(h.wait)}`);
    if (h.socket) parts.push(`sockets ${formatCount(h.socket)}`);
    return { day: h.hour, label: hourLabel(h.hour), value, text: value ? `${formatCount(value)} · ${parts.join(", ")}` : "0", pct: pctOf(value, max) };
  });
}

/** What was made today and in 7 days, as table rows: [what, today, 7 days]. */
export function activityRows(today: ActivityCounts, week: ActivityCounts): [string, string, string][] {
  const row = (what: string, k: keyof ActivityCounts): [string, string, string] => [what, formatCount(today[k]), formatCount(week[k])];
  return [
    row("Messages", "messages"),
    row("Rooms made", "roomsMade"),
    row("Tables made", "tablesMade"),
    row("Forum threads", "forumThreads"),
    row("Forum posts", "forumPosts"),
    row("Games finished", "gamesFinished"),
    row("Library versions published", "worksPublished"),
  ];
}

/** A trouble list as table rows; an empty list says so. */
export function namedRows(list: NamedCount[], none: string): [string, string][] {
  return list.length ? list.map((x) => [x.name, formatCount(x.count)]) : [[none, "0"]];
}

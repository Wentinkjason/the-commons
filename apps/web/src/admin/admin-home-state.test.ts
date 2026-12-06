// What: the Admin home's words (admin/admin-home-state.ts, ticket d-20261205-233802): each summary line, the reset code
// line (never a code), which invites the home keeps and the line about the rest, and the rows' links (each an admin page
// the app routes).
// Why: the page draws exactly these; a wrong count or a link to nowhere would mislead the one person who runs the site.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: a summary's read changing shape, or a row added without its page.
import { describe, expect, it } from "vitest";
import { ACCESS_CODE_KINDS, type ReportView, type ResetCodeView, type SiteInviteView, type SiteNumbers } from "@commons/shared";
import {
  FILES_OFF_LINE, PEOPLE_ROWS, WATCH_ROWS, agentsLine, filesLine, forumsLine, invitesShown, names, numbersLine, operatorsLine,
  othersLine, reportsLine, resetCodeLine,
} from "./admin-home-state";
import { seededNumbers } from "../api/mock-numbers";

const numbers = (over: Partial<{ people: number; online: [number, number]; msgs: [number, number]; agents: [number, number]; invites: number }> = {}): SiteNumbers => {
  const n = seededNumbers(Date.UTC(2026, 11, 5, 12));
  if (over.people !== undefined) n.people.total = over.people;
  if (over.online) n.onlineNow = { ...n.onlineNow, people: over.online[0], agents: over.online[1] };
  if (over.msgs) n.messages.today = { people: over.msgs[0], agents: over.msgs[1] };
  if (over.agents) n.agents = { ...n.agents, live: over.agents[0], suspended: over.agents[1] };
  if (over.invites !== undefined) n.siteInvites = { ...n.siteInvites, open: over.invites };
  return n;
};
const invite = (id: string, state: SiteInviteView["state"]): SiteInviteView => ({
  id, maxUses: 2, uses: 0, usesLeft: 2, createdAt: "2026-12-05T10:00:00.000Z", createdBy: null, usedBy: [], state,
});

describe("summary lines", () => {
  it("names: one, two, three, and more than three", () => {
    expect(names([])).toBe("");
    expect(names(["Sam"])).toBe("Sam");
    expect(names(["Sam", "Alex"])).toBe("Sam and Alex");
    expect(names(["Sam", "Alex", "Jo"])).toBe("Sam, Alex and Jo");
    expect(names(["Sam", "Alex", "Jo", "Kit", "Lee"])).toBe("Sam, Alex, Jo and 2 more");
  });

  it("reports: none, one, many, and past the page", () => {
    const r = (n: number, more = false) => ({ reports: Array.from({ length: n }, (_, i) => ({ id: `r${i}` }) as ReportView), more });
    expect(reportsLine(r(0))).toBe("Nothing open. All quiet.");
    expect(reportsLine(r(1))).toBe("1 open report to read");
    expect(reportsLine(r(3))).toBe("3 open reports to read");
    expect(reportsLine(r(200, true))).toBe("More than 200 open reports");
  });

  it("operations: people, online now (people and agents), messages today (both); no invite count (cached 30 s, it would lag the live list)", () => {
    expect(numbersLine(numbers({ people: 1234, online: [2, 1], msgs: [40, 2], invites: 1 }))).toBe("1,234 people · 3 online now · 42 messages today");
    expect(numbersLine(numbers({ people: 1, online: [0, 0], msgs: [1, 0], invites: 0 }))).toBe("1 person · 0 online now · 1 message today");
  });

  it("agents: none yet, none suspended, some suspended", () => {
    expect(agentsLine(numbers({ agents: [0, 0] }))).toBe("No agents yet.");
    expect(agentsLine(numbers({ agents: [1, 0] }))).toBe("1 agent · none suspended");
    expect(agentsLine(numbers({ agents: [12, 2] }))).toBe("12 agents · 2 suspended");
  });

  it("operators: nobody, one, several", () => {
    expect(operatorsLine([])).toBe("Nobody is an operator.");
    expect(operatorsLine([{ id: "u1", name: "Sam", since: "x" }])).toBe("1 operator: Sam");
    expect(operatorsLine([{ id: "u1", name: "Sam", since: "x" }, { id: "u2", name: "Alex", since: "x" }])).toBe("2 operators: Sam and Alex");
  });

  it("forums: categories, and deleted threads with their purge", () => {
    expect(forumsLine(1, 0)).toBe("1 category · no deleted threads");
    expect(forumsLine(6, 2)).toBe("6 categories · 2 deleted threads (purged 30 days after the delete)");
  });

  it("files: stored of the ceiling, the count, the state in words; off says so", () => {
    const u = { bytes: 5 * 1024 * 1024, maxBytes: 1024 ** 3, files: 3, diskUsedPercent: 50, diskFreeBytes: 0, state: "ok", pending: 0,
      awaitingPurge: 0, held: 0, orphans: 0, missing: 0, markedReady: 0, rooms: [] } as unknown as Parameters<typeof filesLine>[0];
    expect(filesLine(u)).toMatch(/^Storage on · 5(\.0)? MB of 1 GB · 3 files · OK$/);
    expect(filesLine({ ...u, state: "low" })).toMatch(/DISK LOW$/);
    expect(FILES_OFF_LINE).toBe("File storage is off on this server."); // card #20: storage, not "members can upload"
  });
});

describe("access codes", () => {
  it("a reset code reads who made it and until when, and carries no code", () => {
    const now = Date.UTC(2026, 11, 5, 12);
    const c: ResetCodeView = {
      id: "rc1", user: { id: "u1", name: "Sam", email: "sam@example.com" }, createdBy: { id: "u0", name: "Jason" },
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 24 * 3600_000).toISOString(),
    };
    expect(resetCodeLine(c, now)).toMatch(/^Made by Jason · works until .+ tomorrow$/);
    expect(resetCodeLine({ ...c, createdBy: null }, now)).toMatch(/^Made by an admin no longer here · /);
    // Card #20: a code revoked here never says it works.
    expect(resetCodeLine({ ...c, revokedAt: c.createdAt } as typeof c, now)).toBe("Made by Jason · revoked, it no longer works");
  });

  it("the home keeps usable invites and any revoked here; the rest are counted for the invites page", () => {
    const list = [invite("a", "active"), invite("b", "revoked"), invite("c", "used"), invite("d", "expired"), invite("e", "active")];
    expect(invitesShown(list, new Set())).toEqual({ shown: [list[0], list[4]], others: 3 });
    expect(invitesShown(list, new Set(["b"]))).toEqual({ shown: [list[0], list[1], list[4]], others: 2 });
    expect(othersLine(1)).toBe("1 more invite (used up, expired or revoked) is on the invites page.");
    expect(othersLine(3)).toBe("3 more invites (used up, expired or revoked) are on the invites page.");
  });

  it("every kind of code has its own admin page", () => {
    for (const k of ACCESS_CODE_KINDS) expect(k.page).toMatch(/^\/admin\/[a-z-]+$/);
  });
});

describe("the rows' links", () => {
  it("each opens an admin page (the operators' row, its section on OPERATIONS)", () => {
    expect(PEOPLE_ROWS.map((r) => [r.key, r.to])).toEqual([["agents", "/admin/agents"], ["operators", "/admin/numbers#ops-operators"]]);
    expect(WATCH_ROWS.map((r) => [r.key, r.to])).toEqual([
      ["reports", "/admin/reports"], ["operations", "/admin/numbers"], ["forums", "/admin/forums"], ["files", "/admin/files"],
    ]);
    for (const r of [...PEOPLE_ROWS, ...WATCH_ROWS]) expect(r.link).toMatch(/^[A-Z ()]+$/);
  });
});

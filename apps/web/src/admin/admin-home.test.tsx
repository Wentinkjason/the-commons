// @vitest-environment jsdom
// What: the Admin home's states (admin/AdminHomePage.tsx, ticket d-20261205-233802; docs/ADMIN.md), rendered in jsdom
// with every api call stubbed and counted:
//   - a person who isn't a site admin: the not-found page, and NO call of any kind (every api method is watched);
//   - a site admin: ACCESS CODES with one panel per kind in ACCESS_CODE_KINDS plus the "more kinds" placeholder, PEOPLE
//     AND AGENTS (agents, operators, the HONORS spot with no link and no call) and WATCH (reports, operations, forums,
//     files), each line from its read and each link to its page;
//   - issue and revoke a sign-up invite here (the same calls /admin/invites makes); the code shown once, and gone from
//     the page after DONE (the list never carries it); a revoked one stays in view as REVOKED;
//   - a reset code made here: shown once, the list read again, and the list shows whose with no code; card #20: each
//     has REVOKE, asked first like the invites', and a revoked one stays in view as REVOKED;
//   - one failing read stays on its own row; card #20: FILE STORAGE says whether this server stores files (GET
//     /files/config from the API itself, never the web's own upload switch) and, when it doesn't, shows off with no link
//     and never asks /admin/files/usage (another failure is an error, the link kept);
//   - every control in the tab order.
// Why: the page is a screen of codes; these are its rules, without a browser.
// How to tell it works: `npm test -w apps/web`. What makes it stale: the page's parts or words changing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import {
  ACCESS_CODE_KINDS, type CreatedResetCode, type CreatedSiteInvite, type ResetCodeList, type SiteInviteView,
} from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { seededNumbers } from "../api/mock-numbers";
import { AuthContext } from "../auth";
import { AdminHomePage } from "./AdminHomePage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const CODE = "ABCDE-FGHJK-MNPQR-STVWX";
const RESET = "ZZZZZ-YYYYY-XXXXX-WWWWW";
const invite = (id: string, note: string, state: SiteInviteView["state"] = "active"): SiteInviteView => ({
  id, note, maxUses: 3, uses: 1, usesLeft: 2, createdAt: "2026-12-05T10:00:00.000Z", createdBy: { id: "u_admin", name: "Admin" },
  usedBy: [], state,
});
const resetList = (names: string[]): ResetCodeList => ({
  codes: names.map((n, i) => ({
    id: `rc${i}`, user: { id: `u_${n}`, name: n, email: `${n.toLowerCase()}@example.com` }, createdBy: { id: "u_admin", name: "Admin" },
    createdAt: "2026-12-05T10:00:00.000Z", expiresAt: new Date(Date.now() + 20 * 3600_000).toISOString(),
  })),
  more: false,
});

/** Every api method, watched (each still answers through the mock unless a test stubs it). */
let calls: Map<string, ReturnType<typeof vi.spyOn>>;
function watchAll() {
  calls = new Map();
  for (const k of Object.keys(api) as (keyof typeof api)[]) {
    if (typeof api[k] === "function") calls.set(k, vi.spyOn(api, k as never));
  }
}
const called = () => [...calls].filter(([, s]) => s.mock.calls.length > 0).map(([k]) => k);
const stub = <K extends keyof typeof api>(k: K, impl: (typeof api)[K]) => { calls.get(k)!.mockImplementation(impl as never); };

function stubAdminReads() {
  stub("listSiteInvites", async () => [invite("i1", "for the book club"), invite("i2", "old one", "used")]);
  stub("listResetCodes", async () => resetList(["Sam"]));
  const n = seededNumbers();
  n.people.total = 14; n.agents = { ...n.agents, live: 5, suspended: 1 };
  stub("siteNumbers", async () => n);
  stub("listOperators", async () => [{ id: "u_op", name: "Olive", since: "2026-12-05T10:00:00.000Z" }]);
  stub("listReports", async () => ({ reports: [{ id: "r1" }, { id: "r2" }] as never, more: false }));
  stub("listForumCategories", async () => ({ categories: [{ slug: "a" }, { slug: "b" }] as never }));
  stub("deletedForumThreads", async () => ({ threads: [] }));
  stub("filesStorage", async () => ({ enabled: true }));
  stub("adminFilesUsage", async () => ({ bytes: 2 * 1024 * 1024, maxBytes: 1024 ** 3, files: 4, state: "ok" }) as never);
  // GLOSSARY (2026-12-06): the queue's own panel reads the suggestions waiting (none here).
  stub("glossaryQueue", async () => ({ submissions: [] }));
}

async function mount(isSiteAdmin: boolean) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <AuthContext.Provider value={{ me: { id: "u_me", displayName: "Me", avatar: null, isSiteAdmin } } as never}>
        <MemoryRouter initialEntries={["/admin"]}><AdminHomePage /></MemoryRouter>
      </AuthContext.Provider>,
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const $ = (sel: string) => document.querySelector(sel);
const text = (sel: string) => $(sel)?.textContent?.replace(/\s+/g, " ").trim() ?? "";
const button = (scope: string, label: string) => [...document.querySelectorAll(`${scope} button`)].find((b) => b.textContent === label) as HTMLButtonElement | undefined;
const press = async (b: HTMLButtonElement | undefined, what: string) => {
  if (!b) throw new Error(`no ${what} in: ${document.body.textContent}`);
  await act(async () => { b.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const type = async (el: Element | null, value: string) => {
  const input = el as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { set.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
};

beforeEach(() => { watchAll(); });

describe("the Admin home: who may see it", () => {
  it("a person who isn't a site admin gets the not-found page, and the page makes no call at all", async () => {
    await mount(false);
    expect(document.body.textContent).toContain("There's nothing at this address.");
    expect(document.body.textContent).not.toContain("ACCESS CODES");
    expect(called()).toEqual([]);
  });
});

describe("the Admin home: a site admin's screen", () => {
  it("ACCESS CODES has a panel per kind and the placeholder; PEOPLE AND AGENTS and WATCH read one line each", async () => {
    stubAdminReads();
    await mount(true);
    const parts = [...document.querySelectorAll(".ah-part > h2")].map((h) => h.textContent);
    expect(parts).toEqual(["▶ ACCESS CODES", "▶ PEOPLE AND AGENTS", "▶ WATCH", "▶ GLOSSARY SUGGESTIONS"]);
    // GLOSSARY (2026-12-06): its own panel, the queue's line once read.
    await vi.waitFor(() => expect(document.querySelector(".gl-queue-line")?.textContent).toMatch(/^Nothing waiting/));
    const panels = [...document.querySelectorAll(".ah-codes > [data-kind]")].map((p) => p.getAttribute("data-kind"));
    expect(panels).toEqual([...ACCESS_CODE_KINDS.map((k) => k.key), "more"]);
    for (const k of ACCESS_CODE_KINDS) {
      expect(text(`[data-kind="${k.key}"] h3`)).toBe(k.title);
      expect($(`[data-kind="${k.key}"] a.ah-open`)?.getAttribute("href")).toBe(k.page);
    }
    expect(text('[data-kind="more"]')).toContain("MORE KINDS OF CODES APPEAR HERE");
    expect(text('[data-kind="more"]')).toContain("gets its panel here");
    expect(text(".ah-codes-part > p")).toContain("Agent keys are the one exception");

    const row = (key: string) => ({ line: text(`[data-row="${key}"] .ah-line`), href: $(`[data-row="${key}"] a`)?.getAttribute("href") ?? null });
    expect(row("agents")).toEqual({ line: "5 agents · 1 suspended", href: "/admin/agents" });
    expect(row("operators")).toEqual({ line: "1 operator: Olive", href: "/admin/numbers#ops-operators" });
    expect(row("honors")).toEqual({ line: "The Founding badge and titles get their row here when they land.", href: null });
    expect(row("reports")).toEqual({ line: "2 open reports to read", href: "/admin/reports" });
    expect(row("operations").line).toMatch(/^14 people · \d+ online now · [\d,]+ messages? today$/);
    expect(row("operations").href).toBe("/admin/numbers");
    expect(row("forums")).toEqual({ line: "2 categories · no deleted threads", href: "/admin/forums" });
    expect(row("files")).toEqual({ line: "Storage on · 2 MB of 1 GB · 4 files · OK", href: "/admin/files" });
    expect(text('[data-row="files"] .ah-title')).toBe("FILE STORAGE");
    expect(calls.get("siteNumbers")!.mock.calls.length).toBe(1); // AGENTS and OPERATIONS share one read

    // The invites panel keeps the usable one and counts the rest; the reset panel lists whose, with REVOKE, no code.
    expect(text('[data-kind="signup-invite"] .adm-list')).toContain("for the book club");
    expect(text('[data-kind="signup-invite"] .adm-list')).toContain("ACTIVE · 2 OF 3 LEFT");
    expect(text('[data-kind="signup-invite"] .adm-list')).not.toContain("old one");
    expect(text('[data-kind="signup-invite"] .adm-others')).toBe("1 more invite (used up, expired or revoked) is on the invites page.");
    expect(text('[data-kind="password-reset"] .adm-rlist')).toContain("Sam (sam@example.com)");
    expect(text('[data-kind="password-reset"]')).toContain("Also expires on its own: 24 hours after it was made");
    expect(button('[data-kind="password-reset"] li[data-id="rc0"]', "REVOKE")).toBeDefined();
  });

  it("issue a sign-up invite here: the same call as /admin/invites, the code once, gone after DONE; REVOKE keeps it in view", async () => {
    stubAdminReads();
    const made: CreatedSiteInvite = { code: CODE, invite: invite("i9", "for Wren") };
    stub("createSiteInvite", async () => made);
    stub("revokeSiteInvite", async () => ({ ...made.invite, state: "revoked", revokedAt: "2026-12-05T11:00:00.000Z", usesLeft: 0 }));
    await mount(true);
    await type($('[data-kind="signup-invite"] input[placeholder="who it\'s for"]'), "for Wren");
    await press(button('[data-kind="signup-invite"] form', "MAKE INVITE"), "MAKE INVITE");
    expect(calls.get("createSiteInvite")!.mock.calls).toEqual([[{ uses: 1, note: "for Wren" }]]);
    expect(text('[data-kind="signup-invite"] .adm-code')).toBe(CODE);
    expect(text('[data-kind="signup-invite"] .adm-shown')).toContain("SHOWN ONCE: COPY IT NOW");
    expect(text('[data-kind="signup-invite"] .adm-list')).toContain("for Wren");
    expect(text('[data-kind="signup-invite"] .adm-list')).not.toContain(CODE);
    await press(button('[data-kind="signup-invite"] .adm-shown', "DONE"), "DONE");
    expect(document.body.innerHTML).not.toContain(CODE);
    expect(document.body.innerHTML).not.toContain(CODE.replace(/-/g, ""));

    const item = '[data-kind="signup-invite"] li[data-id="i9"]';
    await press(button(item, "REVOKE"), "REVOKE");
    expect(text(`${item} .ra-confirm`)).toContain("Revoke this invite?");
    await press(button(`${item} .ra-confirm`, "REVOKE"), "the confirm's REVOKE");
    expect(calls.get("revokeSiteInvite")!.mock.calls).toEqual([["i9"]]);
    expect(text(`${item} .adm-state`)).toBe("REVOKED");
    expect(button(item, "REVOKE")).toBeUndefined();
  });

  it("a reset code made here: shown once, the list read again; the list never carries it", async () => {
    stubAdminReads();
    const made: CreatedResetCode = { code: RESET, expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(), user: { id: "u_wren", name: "Wren", email: "wren@example.com" } };
    stub("makeResetCode", async () => made);
    await mount(true);
    stub("listResetCodes", async () => resetList(["Wren", "Sam"]));
    await type($('[data-kind="password-reset"] input[name="resetEmail"]'), "wren@example.com");
    await press(button('[data-kind="password-reset"] form', "MAKE RESET CODE"), "MAKE RESET CODE");
    expect(calls.get("makeResetCode")!.mock.calls).toEqual([[{ email: "wren@example.com" }]]);
    expect(text('[data-kind="password-reset"] .reset-code')).toBe(RESET);
    expect(text('[data-kind="password-reset"] .adm-reset-shown')).toContain("SHOWN ONCE: GIVE IT TO WREN YOURSELF");
    expect(calls.get("listResetCodes")!.mock.calls.length).toBe(2);
    expect(text('[data-kind="password-reset"] .adm-rlist')).toContain("Wren (wren@example.com)");
    expect(text('[data-kind="password-reset"] .adm-rlist')).not.toContain(RESET);
    await press(button('[data-kind="password-reset"] .adm-reset-shown', "DONE"), "DONE");
    expect(document.body.innerHTML).not.toContain(RESET);
  });

  it("card #20: REVOKE on a reset code that still works, asked first; the same call /admin/invites makes; REVOKED stays in view", async () => {
    stubAdminReads();
    stub("revokeResetCode", async (id) => ({ ...resetList(["Sam"]).codes[0], id, revokedAt: "2026-12-05T11:00:00.000Z" }));
    await mount(true);
    const item = '[data-kind="password-reset"] li[data-id="rc0"]';
    await press(button(item, "REVOKE"), "REVOKE");
    expect(text(`${item} .ra-confirm`)).toContain("Revoke Sam's reset code?");
    expect(calls.get("revokeResetCode")!.mock.calls).toEqual([]); // asked first
    await press(button(`${item} .ra-confirm`, "REVOKE"), "the confirm's REVOKE");
    expect(calls.get("revokeResetCode")!.mock.calls).toEqual([["rc0"]]);
    expect(text(`${item} .adm-state`)).toBe("REVOKED");
    expect(button(item, "REVOKE")).toBeUndefined();
    expect(text(item)).toContain("Sam (sam@example.com)");
    expect(text(item)).toContain("revoked, it no longer works");
    expect(text(item)).not.toMatch(/works until/);
  });

  it("card #20: a refused revoke says the API's words on the panel, and the row keeps its REVOKE", async () => {
    stubAdminReads();
    stub("revokeResetCode", async () => { throw new ApiRequestError(409, "That code was already used, so there is nothing to revoke"); });
    await mount(true);
    const item = '[data-kind="password-reset"] li[data-id="rc0"]';
    await press(button(item, "REVOKE"), "REVOKE");
    await press(button(`${item} .ra-confirm`, "REVOKE"), "the confirm's REVOKE");
    expect(text('[data-kind="password-reset"] .adm-reset-live [role="alert"]')).toContain("That code was already used");
    expect(button(item, "REVOKE")).toBeDefined();
  });

  it("one failing read stays on its own row", async () => {
    stubAdminReads();
    stub("listReports", async () => { throw new Error("Couldn't reach the API"); });
    await mount(true);
    expect(text('[data-row="reports"] .ah-line')).toBe("Couldn't reach the API");
    expect($('[data-row="reports"] .ah-line')?.getAttribute("role")).toBe("alert");
    expect($('[data-row="reports"] a')?.getAttribute("href")).toBe("/admin/reports"); // the page is still there
    expect(text('[data-row="forums"] .ah-line')).toBe("2 categories · no deleted threads");
  });

  it("card #20: file storage off on this server: the off line, no link, and /admin/files/usage is never asked", async () => {
    stubAdminReads();
    stub("filesStorage", async () => ({ enabled: false }));
    await mount(true);
    expect(text('[data-row="files"] .ah-title')).toBe("FILE STORAGE");
    expect(text('[data-row="files"] .ah-line')).toBe("File storage is off on this server.");
    expect($('[data-row="files"] .ah-line')?.getAttribute("role")).toBeNull();
    expect($('[data-row="files"] a')).toBeNull();
    expect(calls.get("filesStorage")!.mock.calls.length).toBe(1);
    expect(calls.get("adminFilesUsage")!.mock.calls).toEqual([]);
    expect(calls.get("filesConfig")!.mock.calls).toEqual([]); // the web's own upload switch is not what this row says
  });

  it("card #20: the row is about storage, not uploads: on or off, it never says who may upload", async () => {
    stubAdminReads();
    await mount(true);
    expect(text('[data-row="files"]')).not.toMatch(/upload|members can/i);
    expect(calls.get("filesConfig")!.mock.calls).toEqual([]);
  });

  it("a files read that fails for another reason is an error on its row, with the link kept", async () => {
    stubAdminReads();
    stub("adminFilesUsage", async () => { throw new ApiRequestError(503, "Files are unavailable right now"); });
    await mount(true);
    expect(text('[data-row="files"] .ah-line')).toBe("Files are unavailable right now");
    expect($('[data-row="files"] a')?.getAttribute("href")).toBe("/admin/files");
  });

  it("every control is reachable by keyboard: links and buttons, none taken out of the tab order", async () => {
    stubAdminReads();
    await mount(true);
    const controls = [...document.querySelectorAll("main a, main button, main input, main select")];
    expect(controls.length).toBeGreaterThan(10);
    for (const c of controls) expect(c.getAttribute("tabindex"), c.textContent ?? "").not.toBe("-1");
    for (const a of document.querySelectorAll("main a")) expect(a.getAttribute("href"), a.textContent ?? "").toBeTruthy();
  });
});

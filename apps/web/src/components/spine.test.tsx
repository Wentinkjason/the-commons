// @vitest-environment jsdom
// What: SPACES-SPEC S1's spine (Spine.tsx) and me menu (MeMenu.tsx) rendered in jsdom: WORK alone on the spine (no
// unbuilt space, no dead button), the current one marked with aria-current, WORK's count in its accessible name, the
// me menu's three items in order (no IDEA INBOX or PIXEL PAD), Escape and a press outside closing it with focus given
// back, SIGN OUT calling logout, a drawer tap on another space switching the list instead of following the link, and
// the ☰'s name when another space has unread. console.error is spied: no "Cannot update a component while rendering a
// different component" (tonight's bug class) and no other React warning.
// Why: the spine is the site's top-level menu; these are the parts a browser check sees only at one moment each.
// YOUR CORNER (2026-12-08, Jason TG 37955/37957): right after HOME, my own /u/<id> (encoded), current there; WORK's
// word reads WORKSPACE, stacked WORK over SPACE. YOUR AGENTS (2026-12-08, Beta card #31): after YOUR CORNER, /agents.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a third space going live (L1b made LIBRARY the second), or a personal page
// (IDEA INBOX, PIXEL PAD) joining the me menu.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { spaceMarks, type Me } from "@commons/shared";
import { AuthContext } from "../auth";
import { MenuButton, Spine, SpineContext, shellSpaceOf, type SpineProps } from "./Spine";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const me = { id: "u1", displayName: "Avery", avatar: null } as unknown as Me;
let root: Root | undefined;
let host: HTMLDivElement;
let errors: string[];
let logout: ReturnType<typeof vi.fn>;
let path = "";

function Where() { path = useLocation().pathname; return null; }

function mount(at: string, props: Partial<SpineProps> = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const value = { me, ready: true, login: vi.fn(), signup: vi.fn(), logout, updateMe: vi.fn(), refreshMe: vi.fn(), recheckMe: vi.fn() };
  act(() => {
    root!.render(
      <AuthContext.Provider value={value as never}>
        <MemoryRouter initialEntries={[at]}>
          <Where />
          <Routes>
            <Route path="*" element={(
              <Spine me={me} pathname={at} marks={{}} workHref="/workspace" inDrawer={false} listSpace="work" onSwitch={() => undefined} {...props} />
            )} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );
  });
}

beforeEach(() => {
  errors = [];
  logout = vi.fn(async () => undefined);
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(" ")); });
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
});

const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector(sel) as T | null;
const meBtn = () => q<HTMLButtonElement>(".spine-me")!;

describe("the spine", () => {
  // SPACES-SPEC TT1 (2026-12-04): TABLES is live; G2 (2026-12-04): GAMES too; F2 (2026-12-04): and FORUMS.
  it("shows the mark, WORK and the built spaces (LIBRARY since L1b, FORUMS since F2, TABLES since TT1, GAMES since G2), WORK current on a room", () => {
    mount("/r/abc");
    const nav = q('nav[aria-label="Spaces"]')!;
    const links = [...nav.querySelectorAll("a")].filter((a) => !a.closest(".me-menu"));
    const labels = links.map((a) => a.getAttribute("aria-label"));
    expect(labels.slice(0, 4)).toEqual(["Home", "Your corner", "Your agents", "Work"]); // YOUR AGENTS (2026-12-08)
    expect(labels).toContain("Tables");
    expect(links[3].textContent).toContain("WORKSPACE");
    expect(links[3].getAttribute("aria-current")).toBe("page");
    expect(links[0].getAttribute("aria-current")).toBeNull();
    expect(links[1].getAttribute("aria-current")).toBeNull();
    expect(links[2].getAttribute("aria-current")).toBeNull();
    const tables = links.find((a) => a.getAttribute("aria-label") === "Tables")!;
    expect(tables.getAttribute("href")).toBe("/tabletop");
    expect(tables.getAttribute("aria-current")).toBeNull();
    const library = links.find((a) => a.getAttribute("aria-label") === "Library")!;
    expect(library.getAttribute("href")).toBe("/library");
    expect(library.getAttribute("aria-current")).toBeNull();
    const games = links.find((a) => a.getAttribute("aria-label") === "Games")!;
    expect(games.getAttribute("href")).toBe("/games");
    expect(games.getAttribute("aria-current")).toBeNull();
    // F2 (2026-12-04): FORUMS is built too, between LIBRARY and TABLES; every space is on the spine now.
    const forums = links.find((a) => a.getAttribute("aria-label") === "Forums")!;
    expect(forums.getAttribute("href")).toBe("/forums");
    expect(forums.getAttribute("aria-current")).toBeNull();
    // GLOSSARY (2026-12-06): after FORUMS, beside the other places people read.
    const glossary = links.find((a) => a.getAttribute("aria-label") === "Glossary")!;
    expect(glossary.getAttribute("href")).toBe("/glossary");
    expect(links.map((a) => a.dataset.space).filter(Boolean)).toEqual(["work", "library", "forums", "glossary", "tables", "games", "people"]); // PEOPLE (2026-12-06)
    expect(errors).toEqual([]);
  });

  it("F2: FORUMS is current on the categories, a category, a thread, one post and search", () => {
    for (const path of ["/forums", "/forums/c/general", "/forums/t/9F3KQ2W1", "/forums/t/9F3KQ2W1/2", "/forums/search"]) {
      mount(path);
      expect(q('nav[aria-label="Spaces"] a[data-space="forums"]')!.getAttribute("aria-current"), path).toBe("page");
    }
  });

  it("card #40: the middle holds a hidden-from-readers cue at each edge, off while nothing scrolls; links only in between", () => {
    mount("/");
    const mid = q(".spine-spaces")!;
    const cues = [...mid.querySelectorAll(".spine-more")];
    expect(cues.map((c) => c.classList.contains("spine-more-up"))).toEqual([true, false]);
    expect(cues.every((c) => c.getAttribute("aria-hidden") === "true" && c.querySelector("svg"))).toBe(true);
    expect(mid.firstElementChild).toBe(cues[0]);
    expect(mid.lastElementChild).toBe(cues[1]);
    // jsdom lays nothing out (every height 0), so nothing scrolls and neither cue is on.
    expect(mid.classList.contains("more-up") || mid.classList.contains("more-down")).toBe(false);
  });

  it("G2: GAMES is current on /games, NEW GAME and a match's page", () => {
    for (const path of ["/games", "/games/new", "/games/m/R3NM4TCH"]) {
      mount(path);
      expect(q('nav[aria-label="Spaces"] a[data-space="games"]')!.getAttribute("aria-current"), path).toBe("page");
    }
  });

  it("TT1: TABLES is current on /tabletop and on a table's page", () => {
    for (const path of ["/tabletop", "/tabletop/7KQ2M9AB"]) {
      mount(path);
      const tables = q('nav[aria-label="Spaces"] a[data-space="tables"]')!;
      expect(tables.getAttribute("aria-current"), path).toBe("page");
      expect(q('nav[aria-label="Spaces"] a[data-space="work"]')!.getAttribute("aria-current"), path).toBeNull();
    }
  });

  it("YOUR AGENTS (2026-12-08, Beta card #31): after YOUR CORNER, to /agents, stacked YOUR over AGENTS, current on /agents only; not a space", () => {
    mount("/");
    const corner = q<HTMLAnchorElement>('a[aria-label="Your corner"]')!;
    const agents = q<HTMLAnchorElement>('a[aria-label="Your agents"]')!;
    expect(corner.nextElementSibling).toBe(agents);
    expect(agents.nextElementSibling?.classList.contains("spine-spaces")).toBe(true);
    expect(agents.getAttribute("href")).toBe("/agents");
    expect(agents.dataset.space).toBeUndefined();
    expect(agents.dataset.tour).toBe("spine.agents");
    expect(agents.getAttribute("aria-current")).toBeNull();
    const word = agents.querySelector(".spine-word")!;
    expect(word.textContent).toBe("YOURAGENTS");
    expect(word.querySelectorAll("br").length).toBe(1);
    act(() => root!.unmount()); host.remove();
    mount("/agents");
    expect(q('a[aria-label="Your agents"]')!.getAttribute("aria-current")).toBe("page");
    act(() => root!.unmount()); host.remove();
    mount("/agents/connect");
    expect(q('a[aria-label="Your agents"]')!.getAttribute("aria-current")).toBeNull();
    act(() => root!.unmount()); host.remove();
    // Signed out: no YOUR AGENTS (nor YOUR CORNER).
    mount("/", { me: undefined });
    expect(q('a[aria-label="Your agents"]')).toBeNull();
    expect(errors).toEqual([]);
  });

  it("YOUR CORNER (2026-12-08): right after HOME, to /u/<my id> encoded, current on my Corner and its tabs only", () => {
    mount("/", { me: { ...me, id: "u 1/x" } as Me });
    const home = q<HTMLAnchorElement>('nav[aria-label="Spaces"] > a.spine-mark')!;
    expect(home.getAttribute("href")).toBe("/");
    expect(home.getAttribute("aria-label")).toBe("Home");
    const corner = q<HTMLAnchorElement>('a[aria-label="Your corner"]')!;
    expect(home.nextElementSibling).toBe(corner);
    expect(corner.getAttribute("href")).toBe(`/u/${encodeURIComponent("u 1/x")}`);
    expect(corner.dataset.space).toBeUndefined();
    expect(corner.getAttribute("aria-current")).toBeNull();
    // Stacked: YOUR over CORNER, one word to the page's text.
    const word = corner.querySelector(".spine-word")!;
    expect(word.textContent).toBe("YOURCORNER");
    expect(word.querySelectorAll("br").length).toBe(1);
    act(() => root!.unmount()); host.remove();
    mount("/u/u1");
    expect(q('a[aria-label="Your corner"]')!.getAttribute("aria-current")).toBe("page");
    expect(q('a[aria-label="Home"]')!.getAttribute("aria-current")).toBeNull();
    act(() => root!.unmount()); host.remove();
    mount("/u/u1/library");
    expect(q('a[aria-label="Your corner"]')!.getAttribute("aria-current")).toBe("page");
    act(() => root!.unmount()); host.remove();
    mount("/u/u2");
    expect(q('a[aria-label="Your corner"]')!.getAttribute("aria-current")).toBeNull();
    act(() => root!.unmount()); host.remove();
    mount("/u/u10");
    expect(q('a[aria-label="Your corner"]')!.getAttribute("aria-current")).toBeNull();
    act(() => root!.unmount()); host.remove();
    mount("/", { me: undefined });
    expect(q('a[aria-label="Your corner"]')).toBeNull();
    expect(errors).toEqual([]);
  });

  it("the work space's word is WORKSPACE, stacked WORK over SPACE; its id, name and address are unchanged", () => {
    mount("/");
    const work = q<HTMLAnchorElement>('a[data-space="work"]')!;
    const word = work.querySelector(".spine-word")!;
    expect(word.textContent).toBe("WORKSPACE");
    expect([...word.children].map((c) => c.textContent)).toEqual(["WORK", "SPACE"]);
    expect(word.classList.contains("spine-word-stack")).toBe(true);
    expect(work.getAttribute("aria-label")).toBe("Work");
    expect(work.getAttribute("href")).toBe("/workspace");
    expect(work.dataset.tour).toBe("spine.work");
  });

  it("marks Home current on /, and no space", () => {
    mount("/");
    expect(q('a[aria-label="Home"]')!.getAttribute("aria-current")).toBe("page");
    expect(q('a[data-space="work"]')!.getAttribute("aria-current")).toBeNull();
  });

  it("WORK's unread count is a badge and part of its name, capped 99+", () => {
    mount("/", { marks: spaceMarks({ roomUnread: [2, 1] }) });
    const work = q('a[data-space="work"]')!;
    expect(work.getAttribute("aria-label")).toBe("Work, 3 unread");
    expect(work.querySelector(".spine-badge")!.textContent).toBe("3");
    act(() => root!.unmount()); host.remove();
    mount("/", { marks: spaceMarks({ roomUnread: [150] }) });
    expect(q('a[data-space="work"] .spine-badge')!.textContent).toBe("99+");
  });

  it("WORK goes where it's told (the last room, else /workspace) and says so to the drawer", () => {
    const onNavigate = vi.fn();
    mount("/", { workHref: "/r/abc/board", onNavigate });
    expect(q('a[data-space="work"]')!.getAttribute("href")).toBe("/r/abc/board");
    act(() => q<HTMLAnchorElement>('a[data-space="work"]')!.click());
    expect(path).toBe("/r/abc/board");
    expect(onNavigate).toHaveBeenCalled();
  });

  it("in the drawer, a tap on a space other than the listed one switches the list and stays put", () => {
    const onSwitch = vi.fn();
    const onNavigate = vi.fn();
    mount("/", { inDrawer: true, listSpace: "library", onSwitch, onNavigate });
    act(() => q<HTMLAnchorElement>('a[data-space="work"]')!.click());
    expect(onSwitch).toHaveBeenCalledWith("work");
    expect(onNavigate).not.toHaveBeenCalled();
    expect(path).toBe("/");
  });
});

describe("the lit item on the personal pages (UX walk card #34, 2026-12-17)", () => {
  const lit = () => [...host.querySelectorAll('[aria-current="page"]')].map((el) => el.getAttribute("aria-label"));
  it("ME on /profile, YOUR AGENTS on /agents, YOUR CORNER on my own hub, PEOPLE on anyone else's", () => {
    mount("/profile");
    expect(lit()).toEqual(["Me menu, Avery"]);
    act(() => root?.unmount()); host.remove();
    mount("/agents");
    expect(lit()).toEqual(["Your agents"]);
    act(() => root?.unmount()); host.remove();
    mount("/u/u1/library");
    expect(lit()).toEqual(["Your corner"]);
    act(() => root?.unmount()); host.remove();
    mount("/u/u2");
    expect(lit()).toEqual(["People"]);
    act(() => root?.unmount()); host.remove();
    mount("/agent/a9/play");
    expect(lit()).toEqual(["People"]);
    act(() => root?.unmount()); host.remove();
    mount("/agents/connect");
    expect(lit()).toEqual([]);
  });
  it("shellSpaceOf: a space's own address first, PEOPLE for someone else's hub, none for mine", () => {
    expect(shellSpaceOf("/glossary/x", "u1")).toBe("glossary");
    expect(shellSpaceOf("/u/u2/forums", "u1")).toBe("people");
    expect(shellSpaceOf("/u/U1", "u1")).toBeUndefined();
    expect(shellSpaceOf("/agent/a1", "u1")).toBe("people");
    expect(shellSpaceOf("/profile", "u1")).toBeUndefined();
  });
});

describe("the me menu", () => {
  it("opens PROFILE, YOUR AGENTS, SIGN OUT in that order, each 44 px tall by class, and nothing unbuilt", () => {
    mount("/");
    expect(meBtn().getAttribute("aria-expanded")).toBe("false");
    expect(meBtn().getAttribute("aria-label")).toBe("Me menu, Avery");
    expect(meBtn().textContent).toContain("ME");
    act(() => meBtn().click());
    expect(meBtn().getAttribute("aria-expanded")).toBe("true");
    const items = [...host.querySelectorAll(".me-menu .me-menu-item")];
    expect(items.map((i) => i.textContent)).toEqual(["PROFILE", "YOUR AGENTS", "SIGN OUT"]);
    expect(items[0].getAttribute("href")).toBe("/profile");
    expect(items[1].getAttribute("href")).toBe("/agents");
    expect(host.textContent).not.toMatch(/IDEA INBOX|PIXEL PAD/);
    expect(errors).toEqual([]);
  });

  it("Escape closes it and gives focus back to the avatar; the drawer's own Escape isn't reached", () => {
    mount("/");
    const drawerEscape = vi.fn();
    const drawer = (e: KeyboardEvent) => { if (!e.defaultPrevented) drawerEscape(); };
    document.addEventListener("keydown", drawer);
    act(() => meBtn().click());
    act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    document.removeEventListener("keydown", drawer);
    expect(q(".me-menu")).toBeNull();
    expect(document.activeElement).toBe(meBtn());
    expect(drawerEscape).not.toHaveBeenCalled();
  });

  it("a press outside closes it; a press inside doesn't", () => {
    mount("/");
    act(() => meBtn().click());
    act(() => { q(".me-menu-name")!.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(q(".me-menu")).not.toBeNull();
    act(() => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(q(".me-menu")).toBeNull();
  });

  it("PROFILE follows its link and closes the menu", () => {
    const onNavigate = vi.fn();
    mount("/", { onNavigate });
    act(() => meBtn().click());
    act(() => q<HTMLAnchorElement>('.me-menu [data-item="profile"]')!.click());
    expect(path).toBe("/profile");
    expect(onNavigate).toHaveBeenCalled();
  });

  it("SIGN OUT signs out and goes to /signin", async () => {
    mount("/");
    act(() => meBtn().click());
    await act(async () => { q<HTMLButtonElement>('.me-menu [data-item="signout"]')!.click(); });
    expect(logout).toHaveBeenCalledTimes(1);
    expect(path).toBe("/signin");
    expect(errors).toEqual([]);
  });
});

describe("the phone's ☰", () => {
  function menuButton(dot: boolean) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<SpineContext.Provider value={{ menuDot: dot }}><MenuButton onClick={() => undefined} /></SpineContext.Provider>));
    return host.querySelector("button")!;
  }
  it("is \"Open rooms\" with no dot while nothing elsewhere is unread", () => {
    const b = menuButton(false);
    expect(b.getAttribute("aria-label")).toBe("Open rooms");
    expect(b.querySelector(".menu-dot")).toBeNull();
  });
  it("carries a dot and says why when another space has unread", () => {
    const b = menuButton(true);
    expect(b.getAttribute("aria-label")).toBe("Open menu, unread in other spaces");
    expect(b.querySelector(".menu-dot")).not.toBeNull();
  });
});

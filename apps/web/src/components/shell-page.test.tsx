// @vitest-environment jsdom
// What: ShellPage (UX walk card #34, 2026-12-17): its header inside HomePage's shell (☰ and the bell beside the page's
// name), and useLinkGuard, which lets a page with something unsaved stop the shell's links (not its own) first.
// Why: PROFILE and YOUR AGENTS ask before their unsaved draft or a once-only key is left; inside the shell the spine's
// links are new ways out, and they must ask too.
// How to tell it works: `npm test -w apps/web -- shell-page`.
// What makes it stale: ShellPage's header or the guard's rules (guardedHref) changing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { Me } from "@commons/shared";
import { AuthContext } from "../auth";
import { ShellContext, ShellPage, guardedHref, useLinkGuard } from "./ShellPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("./NotificationBell", () => ({ NotificationBell: () => <span className="bell-stub" /> }));

const me = { id: "u1", displayName: "Avery", avatar: null } as unknown as Me;
let root: Root | undefined;
let host: HTMLDivElement;
let path = "";
function Where() { path = useLocation().pathname; return null; }

function Page({ block }: { block: boolean }) {
  const scope = useRef<HTMLDivElement>(null);
  useLinkGuard(scope, (_to, stop) => { if (block) stop(); });
  return (
    <ShellPage title={<h1>PROFILE</h1>}>
      <div ref={scope}><Link to="/inside" className="inside">IN</Link></div>
    </ShellPage>
  );
}

function mount(block: boolean, openRooms = vi.fn()) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <AuthContext.Provider value={{ me } as never}>
        <MemoryRouter initialEntries={["/profile"]}>
          <Where />
          <Link to="/people" className="spine">PEOPLE</Link>
          <Routes>
            <Route path="*" element={<ShellContext.Provider value={{ openRooms }}><Page block={block} /></ShellContext.Provider>} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );
  });
  return openRooms;
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
});

describe("ShellPage", () => {
  it("draws the shell's header: the ☰ (opening the drawer), the page's heading and the bell", () => {
    const openRooms = mount(false);
    expect(host.querySelector(".shell-head h1")?.textContent).toBe("PROFILE");
    expect(host.querySelector(".shell-head .bell-stub")).not.toBeNull();
    act(() => (host.querySelector(".shell-head .menu-btn") as HTMLButtonElement).click());
    expect(openRooms).toHaveBeenCalledTimes(1);
  });

  it("a guard that stops keeps the shell's link from leaving; the page's own links are its own business", () => {
    mount(true);
    act(() => (host.querySelector("a.spine") as HTMLAnchorElement).click());
    expect(path).toBe("/profile");
    act(() => (host.querySelector("a.inside") as HTMLAnchorElement).click());
    expect(path).toBe("/inside");
  });

  it("a guard that lets it go leaves as usual", () => {
    mount(false);
    act(() => (host.querySelector("a.spine") as HTMLAnchorElement).click());
    expect(path).toBe("/people");
  });
});

describe("guardedHref", () => {
  const a = document.createElement("a");
  const ev = (over: Partial<MouseEvent> = {}) => ({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false, target: a, ...over }) as MouseEvent;
  it("the main button on this site's link, in this tab; never a modified click, a new tab or another site", () => {
    a.href = "http://x.test/people?q=1#top";
    expect(guardedHref(ev(), "http://x.test")).toBe("/people?q=1#top");
    expect(guardedHref(ev({ ctrlKey: true }), "http://x.test")).toBeNull();
    expect(guardedHref(ev({ button: 1 }), "http://x.test")).toBeNull();
    expect(guardedHref(ev({ defaultPrevented: true }), "http://x.test")).toBeNull();
    a.target = "_blank";
    expect(guardedHref(ev(), "http://x.test")).toBeNull();
    a.target = "";
    a.href = "https://elsewhere.test/";
    expect(guardedHref(ev(), "http://x.test")).toBeNull();
  });
});

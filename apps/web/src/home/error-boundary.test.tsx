// @vitest-environment jsdom
// What: the error boundaries (home/ErrorBoundary.tsx; outside review 2026-12-02, M24) in a real browser-like DOM: a page
// that throws while drawing, under the app's REAL App from main.tsx, shows the error page with TRY AGAIN and GO HOME
// instead of an empty tab; a centre that throws under the REAL HomePage shows the panel note while the spine and the
// room list stay; TRY AGAIN draws the page again, and a new address clears the error.
// Why: with no boundary anywhere, one render error unmounted the whole React tree and left a blank page.
// How to tell it works: `npm test -w apps/web`. Take the boundary out of main.tsx's App (or HomePage's centre) and the
// matching test finds an empty page (or no spine) and fails.
// What makes it stale: main.tsx's render shape (<StrictMode><BrowserRouter><App/>: the test takes App from that call,
// as home/routes.test.tsx does), the error page's words, or HomePage's centre moving out of <main className="center">.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { StrictMode, act, type ReactElement } from "react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import type { Me } from "@commons/shared";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  root: null as ReactElement | null,
  agentsThrow: true,
  homeThrow: true,
}));

// main.tsx renders at import: capture the element instead (as routes.test.tsx does); the real createRoot is used below.
vi.mock("react-dom/client", async (orig) => {
  const real = await orig<typeof import("react-dom/client")>();
  return { ...real, createRoot: (el: Element) => (el && (el as { id?: string }).id === "root" ? { render: (x: ReactElement) => { h.root = x; } } : real.createRoot(el)) };
});
vi.mock("./LoadScreen", () => ({ LoadScreen: () => null }));
vi.mock("./Cutscene", () => ({ Cutscene: () => null }));
vi.mock("../art/ReactionLayer", () => ({ ReactionLayer: () => null }));
vi.mock("../tour/TourHost", () => ({ TourHost: () => null })); // the first-time tour (2026-12-05): not this test's
// UX walk card #34 (2026-12-17): /agents is drawn inside HomePage's shell now (its centre boundary's case, below), so
// the app's own boundary is tried on a page still outside it: the public /agents/connect, then /rules.
vi.mock("../pages/ConnectGuidePage", () => ({
  ConnectGuidePage: () => {
    if (h.agentsThrow) throw new Error("a page that can't draw");
    return <p>CONNECT DRAWN</p>;
  },
}));
vi.mock("../legal/LegalPage", () => ({ LegalPage: () => <p>RULES DRAWN</p> }));
vi.mock("./HomeView", () => ({
  HomeView: () => {
    if (h.homeThrow) throw new Error("a centre that can't draw");
    return <p>HOME DRAWN</p>;
  },
}));
const me = { id: "u_jason", displayName: "Jason", avatar: null } as unknown as Me;
vi.mock("../auth", async (orig) => {
  const real = await orig<typeof import("../auth")>();
  const value = { me: { id: "u_jason", displayName: "Jason", avatar: null }, ready: true, login: async () => undefined, signup: async () => undefined,
    logout: async () => undefined, updateMe: async () => undefined, refreshMe: async () => undefined, recheckMe: async () => undefined };
  return {
    ...real,
    AuthProvider: ({ children }: { children: ReactElement }) => <real.AuthContext.Provider value={value as never}>{children}</real.AuthContext.Provider>,
  };
});

const { createRoot } = await import("react-dom/client");
let App: () => ReactElement;
let unmount: (() => void) | undefined;
const errors: unknown[] = [];

beforeAll(async () => {
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { errors.push(a); });
  const host = document.createElement("div");
  host.id = "root";
  document.body.appendChild(host);
  await import("../main");
  // <StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>
  const router = (h.root!.props as { children: ReactElement }).children;
  App = ((router.props as { children: ReactElement }).children.type) as () => ReactElement;
});
afterEach(() => {
  act(() => unmount?.());
  unmount = undefined;
  document.body.querySelectorAll("[data-test-host]").forEach((n) => n.remove());
  h.agentsThrow = true;
  h.homeThrow = true;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async (ms = 50) => { await act(async () => { await sleep(ms); }); };
async function until(host: HTMLElement, cond: () => boolean, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}; the page holds: ${host.textContent?.slice(0, 300)}`);
    await settle();
  }
}

function mount(el: ReactElement): HTMLElement {
  const host = document.createElement("div");
  host.setAttribute("data-test-host", "");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(<StrictMode>{el}</StrictMode>));
  unmount = () => root.unmount();
  return host;
}

/** A link inside the router, to move to another address from the test. */
let go: ((to: string) => void) | undefined;
function Nav() {
  go = useNavigate();
  return null;
}

describe("M24: the app's error boundary (main.tsx)", () => {
  it("a page that throws while drawing shows the error page with TRY AGAIN and GO HOME, not an empty tab", async () => {
    const host = mount(<MemoryRouter initialEntries={["/agents/connect"]}><Nav /><App /></MemoryRouter>);
    await until(host, () => !!host.querySelector("#error-title"), "the error page");
    expect(host.querySelector("#error-title")!.textContent).toBe("Something got tangled while loading.");
    const buttons = [...host.querySelectorAll("button, a")].map((b) => b.textContent);
    expect(buttons).toContain("TRY AGAIN");
    expect(buttons).toContain("GO HOME");
  });

  it("TRY AGAIN draws the page again; a new address clears the error too", async () => {
    const host = mount(<MemoryRouter initialEntries={["/agents/connect"]}><Nav /><App /></MemoryRouter>);
    await until(host, () => !!host.querySelector("#error-title"), "the error page");
    h.agentsThrow = false;
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "TRY AGAIN")!;
    act(() => { retry.click(); });
    await until(host, () => host.textContent!.includes("CONNECT DRAWN"), "the page drawn again");
    // Throwing again, then moving to another address: that page shows, not the old error.
    h.agentsThrow = true;
    act(() => go!("/agents/connect?again=1"));
    act(() => go!("/rules"));
    await until(host, () => !host.querySelector("#error-title") && host.textContent!.includes("RULES DRAWN"), "the next page");
  });
});

describe("M24: the shell's centre boundary (pages/HomePage.tsx)", () => {
  it("a centre that throws shows the note with TRY AGAIN in the centre; the spine and the room list stay", async () => {
    const { AuthContext } = await import("../auth");
    const { HomePage } = await import("../pages/HomePage");
    const value = { me, ready: true, login: vi.fn(), signup: vi.fn(), logout: vi.fn(), updateMe: vi.fn(), refreshMe: vi.fn(), recheckMe: vi.fn() };
    const host = mount(
      <AuthContext.Provider value={value as never}>
        <MemoryRouter initialEntries={["/"]}>
          <Routes><Route path="/" element={<HomePage />} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );
    const { PANEL_TANGLED } = await import("./ErrorBoundary");
    await until(host, () => !!host.querySelector("main.center") && host.querySelector("main.center")!.textContent!.includes(PANEL_TANGLED), "the centre's note");
    expect(host.querySelector(".rail-left")).not.toBeNull();
    expect(host.querySelector(".rail-left")!.textContent!.length).toBeGreaterThan(0);
    h.homeThrow = false;
    const retry = [...host.querySelectorAll<HTMLButtonElement>("main.center button")].find((b) => b.textContent === "TRY AGAIN")!;
    act(() => { retry.click(); });
    await until(host, () => host.querySelector("main.center")!.textContent!.includes("HOME DRAWN"), "the centre drawn again");
  });
});

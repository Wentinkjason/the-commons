// @vitest-environment jsdom
// What: the cutscene component (home/Cutscene.tsx) in a real router under StrictMode, as main.tsx draws it: nothing on
// the first page; WORK to LIBRARY by a link shows LIBRARY's picture (the registry's cut-library) in the load screen's
// parts before the browser could paint the page, then fades and goes; moving within the space, back (POP) and a
// replaced address show none; it holds while the page under it says it is loading, and leaves when it is in; under
// reduced motion it carries the still and goes with no fade; never while the load screen is up; it never moves the
// focus. console.error is spied: no React warning.
// Why: the rules are unit-tested in cutscene-rules.test.ts; this proves the component wires them to the router's moves
// (layout-effect order: the page mounts and counts itself loading before the cutscene looks).
// How to tell it works: `npm test -w apps/web`. Stale when: the cutscene's markup (.cutscene, data-space) or the art
// registry's cut-library pick changes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode, act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from "react-router-dom";
import type { Me } from "@commons/shared";
import { AuthContext } from "../auth";
import { pagePicker } from "../art/picker";
import { FADE_MS, bootGate } from "./load-gate";
import { CUT_MIN_MS, cutGate, usePageLoading } from "./cutscene-rules";
import { Cutscene } from "./Cutscene";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const me = { id: "u1", displayName: "Avery", avatar: null } as unknown as Me;
let root: Root | undefined;
let host: HTMLDivElement;
let errors: string[];
let go: NavigateFunction;
let setLoading: (b: boolean) => void = () => undefined;
let reduce = false;

function Nav() { go = useNavigate(); return <button type="button" className="spine-link">LIBRARY</button>; }
/** A page that says it is loading while `loading` is true (the Tabletop's, in these tests). */
function SlowPage() {
  const [loading, set] = useState(true);
  setLoading = set;
  usePageLoading(loading);
  return <p className="page">{loading ? "LOADING…" : "TABLETOP"}</p>;
}

function mount(at: string) {
  host = document.createElement("div");
  host.id = "root";
  document.body.appendChild(host);
  root = createRoot(host);
  const value = { me, ready: true, login: vi.fn(), signup: vi.fn(), logout: vi.fn(), updateMe: vi.fn(), refreshMe: vi.fn(), recheckMe: vi.fn() };
  act(() => {
    root!.render(
      <StrictMode>
        <AuthContext.Provider value={value as never}>
          <MemoryRouter initialEntries={[at]}>
            <Nav />
            <Routes>
              <Route path="/tabletop" element={<SlowPage />} />
              <Route path="*" element={<p className="page">PAGE</p>} />
            </Routes>
            <Cutscene />
          </MemoryRouter>
        </AuthContext.Provider>
      </StrictMode>,
    );
  });
}

const curtain = () => document.body.querySelector<HTMLElement>(".cutscene");
const move = (to: string | number, opts?: { replace?: boolean }) => act(() => { typeof to === "number" ? go(to) : go(to, opts); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** Let the loading count's microtask run. */
const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => {
  vi.useFakeTimers();
  errors = [];
  reduce = false;
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(" ")); });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (q: string) => ({ matches: reduce && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }),
  });
});
afterEach(() => {
  act(() => { cutGate.cut(); vi.advanceTimersByTime(FADE_MS + 10); });
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  expect(errors).toEqual([]);
});

describe("the cutscene between spaces", () => {
  it("shows nothing on the first page of a load", () => {
    mount("/r/abc");
    expect(curtain()).toBeNull();
  });

  it("WORK to LIBRARY by a link: LIBRARY's picture in the load screen's parts, then the page; under two seconds", async () => {
    mount("/r/abc");
    await move("/library");
    const c = curtain();
    expect(c).not.toBeNull();
    expect(c!.dataset.space).toBe("library");
    expect(c!.getAttribute("role")).toBe("status");
    expect(c!.getAttribute("aria-label")).toBe("Opening Library");
    expect(c!.querySelector(".loadscreen-title")?.textContent).toBe("LIBRARY");
    expect(c!.querySelector(".loadscreen-bar")).not.toBeNull();
    const scene = pagePicker.scene("cut-library")!;
    expect(c!.querySelector("picture")?.dataset.scene).toBe(scene.id);
    expect(c!.querySelector("img")?.getAttribute("src")).toBe(scene.file);
    expect(c!.querySelector(".focus, a, button, input, [tabindex]")).toBeNull(); // nothing in it can take the focus
    await flush();
    tick(CUT_MIN_MS - 1);
    expect(curtain()?.classList.contains("leaving")).toBe(false);
    tick(1);
    expect(curtain()?.classList.contains("leaving")).toBe(true); // the load screen's fade
    tick(FADE_MS);
    expect(curtain()).toBeNull();
    expect(CUT_MIN_MS + FADE_MS).toBeLessThan(2000);
  });

  it("moving within a space, back and forward, and a replaced address show none", async () => {
    mount("/library");
    await move("/library/mine");
    expect(curtain()).toBeNull();
    await move("/r/abc");
    expect(curtain()?.dataset.space).toBe("work");
    tick(CUT_MIN_MS + FADE_MS);
    expect(curtain()).toBeNull();
    await move("/r/abc/board");
    expect(curtain()).toBeNull();
    await move(-1); // back to the chat: within WORK
    await move(-1); // back to /library/mine: a POP into another space
    expect(curtain()).toBeNull();
    await move("/tabletop", { replace: true });
    expect(curtain()).toBeNull();
  });

  it("holds while the page under it is loading, and leaves when it is in", async () => {
    mount("/r/abc");
    await move("/tabletop");
    expect(curtain()?.dataset.space).toBe("tables");
    await flush();
    tick(CUT_MIN_MS + 600);
    expect(curtain()?.classList.contains("leaving")).toBe(false); // still loading
    act(() => setLoading(false));
    await flush();
    expect(curtain()?.classList.contains("leaving")).toBe(true);
  });

  it("under reduced motion: the still is offered, it holds its beat, then goes with no fade", async () => {
    reduce = true;
    mount("/r/abc");
    await move("/library");
    const scene = pagePicker.scene("cut-library")!;
    expect(scene.still).not.toBe(scene.file);
    expect(curtain()!.querySelector('source[media="(prefers-reduced-motion: reduce)"]')?.getAttribute("srcset")).toBe(scene.still);
    await flush();
    tick(CUT_MIN_MS - 1);
    expect(curtain()).not.toBeNull();
    tick(1);
    expect(curtain()).toBeNull(); // no "leaving" step
  });

  it("never while the load screen is up (sign-in to home is the load screen's)", async () => {
    mount("/r/abc");
    act(() => bootGate.start(true));
    await move("/library");
    expect(curtain()).toBeNull();
    act(() => bootGate.failed()); // put the app's gate down again for the other tests
  });

  it("leaves the focus where it was and never makes the page inert", async () => {
    mount("/r/abc");
    const link = host.querySelector<HTMLButtonElement>(".spine-link")!;
    link.focus();
    await move("/library");
    expect(curtain()).not.toBeNull();
    expect(document.activeElement).toBe(link);
    expect(host.inert).toBeFalsy();
  });

  it("a move elsewhere while it is up ends it", async () => {
    mount("/r/abc");
    await move("/library");
    await move(-1); // back to WORK before it ended
    expect(curtain()?.classList.contains("leaving")).toBe(true);
    tick(FADE_MS);
    expect(curtain()).toBeNull();
  });
});

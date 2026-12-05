// @vitest-environment jsdom
// What: the web's API requests when the network or a proxy misbehaves (outside review 2026-12-02, M26): a request with no
// answer gives up after REQUEST_TIMEOUT_MS with TIMED_OUT; a proxy's HTML error page (502 over HTTP/2, no status text)
// reads SERVER_AWAY, never the literal "error"; a 200 that isn't JSON is UNREADABLE, never a bare SyntaxError; the API's
// own { error } still comes through word for word. At boot (auth.tsx) only a 401 is "signed out": a 502 or no answer
// shows the error page with TRY AGAIN, and TRY AGAIN that gets an answer shows the page.
// Why: fetch had no timeout (a dropped connection hung boot, session checks and forms for ever), proxy pages surfaced as
// "error", and any failure of the first GET /me sent everyone to the sign-in page while the API restarted.
// How to tell it works: `npm test -w apps/web`; on the code before, the timeout test never settles (it fails on the
// test's own time limit), the proxy pages read "error" and SyntaxError, firstMe is missing, and the boot test lands on
// the sign-in redirect.
// What makes it stale: the API's error shape ({ error }) or REQUEST_TIMEOUT_MS (kept with the API's own 30 s) changing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Me } from "@commons/shared";
import { ApiRequestError, REQUEST_TIMEOUT_MS, SERVER_AWAY, TIMED_OUT, UNREADABLE, api, httpApi } from "./client";
import { BOOT_OFFLINE, firstMe } from "./session";
import { AuthProvider, RequireAuth } from "../auth";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** fetch that answers `status` with `body` and a content type, the way a proxy does. */
const answer = (status: number, body: string, type = "text/html") =>
  vi.stubGlobal("fetch", async () => new Response(body, { status, statusText: "", headers: { "content-type": type } }));

describe("M26: requests that get no answer, or the wrong kind", () => {
  it("no answer: gives up after REQUEST_TIMEOUT_MS with TIMED_OUT (status 0), and aborts the fetch", async () => {
    vi.useFakeTimers();
    let aborted = false;
    vi.stubGlobal("fetch", (_url: string, init: RequestInit = {}) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => { aborted = true; reject(new DOMException("aborted", "AbortError")); });
    }));
    const p = httpApi.me();
    const seen = expect(p).rejects.toMatchObject({ status: 0, message: TIMED_OUT });
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await seen;
    expect(aborted).toBe(true);
  }, 2000);

  it("a proxy's 502/503/504 page reads SERVER_AWAY; another HTML error UNREADABLE; never the literal \"error\"", async () => {
    for (const status of [502, 503, 504]) {
      answer(status, "<html><body>502 Bad Gateway</body></html>");
      await expect(httpApi.me()).rejects.toMatchObject({ status, message: SERVER_AWAY });
    }
    answer(500, "<html>oops</html>");
    await expect(httpApi.me()).rejects.toMatchObject({ status: 500, message: UNREADABLE });
  });

  it("a 200 that isn't JSON is UNREADABLE (an ApiRequestError), not a SyntaxError", async () => {
    answer(200, "<!doctype html><title>The Commons</title>");
    const e = await httpApi.me().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiRequestError);
    expect(e).toMatchObject({ status: 200, message: UNREADABLE });
  });

  it("the API's own { error } comes through word for word, as before", async () => {
    answer(409, JSON.stringify({ error: "You can have 5 agents; delete one first" }), "application/json");
    await expect(httpApi.me()).rejects.toMatchObject({ status: 409, message: "You can have 5 agents; delete one first" });
    answer(503, JSON.stringify({ error: "Starting up, try again in a moment" }), "application/json");
    await expect(httpApi.me()).rejects.toMatchObject({ status: 503, message: "Starting up, try again in a moment" });
  });
});

describe("M26: the first GET /me", () => {
  const me = { id: "u1", displayName: "Me" } as unknown as Me;
  it("firstMe: a 401 is signed out; a 5xx, a timeout or no network is an error to retry, never signed out", async () => {
    expect(await firstMe({ me: async () => me })).toEqual({ me });
    expect(await firstMe({ me: async () => { throw new ApiRequestError(401, "Not signed in"); } })).toEqual({});
    expect(await firstMe({ me: async () => { throw new ApiRequestError(502, SERVER_AWAY, SERVER_AWAY); } })).toEqual({ error: SERVER_AWAY });
    expect(await firstMe({ me: async () => { throw new ApiRequestError(0, TIMED_OUT, TIMED_OUT); } })).toEqual({ error: TIMED_OUT });
    expect(await firstMe({ me: async () => { throw new TypeError("Failed to fetch"); } })).toEqual({ error: BOOT_OFFLINE });
  });

  it("AuthProvider + RequireAuth: a 502 at boot shows the error page with TRY AGAIN (not sign-in); TRY AGAIN then shows the page", async () => {
    const spy = vi.spyOn(api, "me")
      .mockRejectedValueOnce(new ApiRequestError(502, SERVER_AWAY, SERVER_AWAY))
      .mockResolvedValue(me);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root: Root = createRoot(host);
    act(() => root.render(
      <MemoryRouter initialEntries={["/inside"]}>
        <AuthProvider>
          <Routes>
            <Route path="/inside" element={<RequireAuth><p>THE PAGE</p></RequireAuth>} />
            <Route path="/signin" element={<p>SIGN IN</p>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    ));
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    for (let i = 0; i < 50 && !host.textContent!.includes(SERVER_AWAY) && !host.textContent!.includes("SIGN IN"); i++) await settle();
    expect(host.textContent).not.toContain("SIGN IN");
    expect(host.textContent).toContain(SERVER_AWAY);
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "TRY AGAIN")!;
    expect(retry).toBeTruthy();
    act(() => { retry.click(); });
    for (let i = 0; i < 50 && !host.textContent!.includes("THE PAGE"); i++) await settle();
    expect(host.textContent).toContain("THE PAGE");
    expect(spy).toHaveBeenCalledTimes(2);
    act(() => root.unmount());
    host.remove();
  });
});

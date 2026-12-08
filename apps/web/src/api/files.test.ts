// What: UPLOADS-SPEC F1a on the web side, then F1f and F1g building it. CommonsApi gains every file method (api/files.ts
// FilesApi); FILES_METHODS is the one list of the names. filesNotBuilt() is the base each implementation spreads first:
// each of its stubs rejects with FilesNotBuiltError and sends nothing (fileUrl and adminFileUrl throw it).
// Why: F1f and F1g built against this interface while the API was built in parallel; a stub that quietly resolved could
// make a page look finished against nothing.
// How to tell it works: `npm test -w apps/web`; `npm run typecheck` proves both implementations satisfy CommonsApi.
// What makes it stale: a new files method (it lands in FILES_METHODS, then on both implementations).
// F1g (2026-12-03): every method is built on both, HTTP (api/files-http.ts) and mock (api/mock-files.ts): none of them
// is the stub any more.
import { afterEach, describe, expect, it, vi } from "vitest";
import { HTTP_FILES_READY, httpApi } from "./client";
import { mockApi } from "./mock";
import { httpFiles } from "./files-http";
import { FILES_METHODS, FILES_SYNC_METHODS, FilesNotBuiltError, filesNotBuilt } from "./files";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("files stubs (UPLOADS-SPEC F1a)", () => {
  it("FILES_METHODS names every method, once", () => {
    expect(Object.keys(filesNotBuilt()).sort()).toEqual([...FILES_METHODS].sort());
    expect(new Set(FILES_METHODS).size).toBe(FILES_METHODS.length);
    expect(FILES_METHODS.length).toBe(22); // card #20 (2026-12-06): filesStorage, the Admin home's FILE STORAGE row
  });

  it("card #20: filesStorage asks the API's GET /files/config", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ enabled: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    expect(await httpApi.filesStorage()).toEqual({ enabled: true });
    expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toMatch(/\/api\/v1\/files\/config$/);
  });

  it("DEPLOY step 18 part C: HTTP_FILES_READY is on, so filesConfig is the API's own answer, off when the server says off", async () => {
    expect(HTTP_FILES_READY).toBe(true);
    // The server's files ON: the config says on (the + button shows).
    const on = { enabled: true, maxBytes: 10_485_760 };
    const fetchOn = vi.fn(async () => new Response(JSON.stringify(on), { status: 200 }));
    vi.stubGlobal("fetch", fetchOn);
    expect(await httpApi.filesConfig()).toEqual(on);
    expect(fetchOn).toHaveBeenCalledTimes(1);
    expect(String((fetchOn.mock.calls[0] as unknown[])[0])).toMatch(/\/api\/v1\/files\/config$/);
    // The server's files OFF (FILES_ENABLED=0, part C's rollback): the config says off, so no + button.
    const fetchOff = vi.fn(async () => new Response(JSON.stringify({ enabled: false }), { status: 200 }));
    vi.stubGlobal("fetch", fetchOff);
    expect(await httpApi.filesConfig()).toEqual({ enabled: false });
    expect(fetchOff).toHaveBeenCalledTimes(1);
  });

  it("a stub rejects (or, for an address, throws) FilesNotBuiltError and sends nothing", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const stubs = filesNotBuilt() as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const name of FILES_METHODS) {
      if (FILES_SYNC_METHODS.includes(name)) expect(() => stubs[name]("x", "thumb"), name).toThrow(FilesNotBuiltError);
      else await expect(stubs[name]("x", "y"), name).rejects.toThrow(`${name} isn't built yet (files)`);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("F1g: no file method is a stub on the HTTP client or on the mock", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Not found" }), { status: 404 })));
    for (const name of FILES_METHODS) {
      // filesConfig is client.ts's own (behind HTTP_FILES_READY, true since part C); every other is files-http.ts's call.
      if (name !== "filesConfig") expect((httpApi as unknown as Record<string, unknown>)[name], name).toBe((httpFiles as unknown as Record<string, unknown>)[name]);
      for (const impl of [httpApi, mockApi]) {
        const fn = (impl as unknown as Record<string, (...a: unknown[]) => unknown>)[name];
        if (FILES_SYNC_METHODS.includes(name)) { expect(() => fn("x", "thumb"), name).not.toThrow(); continue; }
        const got = await (fn("x", "y") as Promise<unknown>).then(() => undefined, (e: unknown) => e);
        expect(got, name).not.toBeInstanceOf(FilesNotBuiltError);
      }
    }
  });
});

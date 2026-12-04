// What: UPLOADS-SPEC F1a on the web side. CommonsApi gains every file method (api/files.ts FilesApi) as a stub on BOTH
// implementations, HTTP and mock: each rejects with FilesNotBuiltError and sends nothing; fileUrl and adminFileUrl
// throw it. FILES_METHODS is the one list of the names.
// Why: F1f and F1g build against this interface while the API is built in parallel; a stub that quietly resolved could
// make a page look finished against nothing.
// How to tell it works: `npm test -w apps/web`; `npm run typecheck` proves both implementations satisfy CommonsApi.
// What makes it stale: F1f building the calls (each leaves the stub list here as its HTTP call and mock land).
// F1f part 1 (2026-12-03): F1c's upload calls are built on both (api/files-http.ts, api/mock-files.ts), and on the mock
// also reading my own file, its address and its description; the rest are still stubs here.
import { afterEach, describe, expect, it, vi } from "vitest";
import { httpApi } from "./client";
import { mockApi } from "./mock";
import { FILES_METHODS, FILES_SYNC_METHODS, FilesNotBuiltError, filesNotBuilt, type FilesApi } from "./files";

/** Built in F1f part 1: F1c's routes on both; on the mock also getFile, fileUrl and describeFile (my own pending file). */
const BUILT_HTTP: (keyof FilesApi)[] = [
  "filesConfig", "startUpload", "putUploadPiece", "putUploadThumb", "completeUpload", "getUpload", "cancelUpload", "myUploads", "roomFileUsage",
];
const BUILT_MOCK: (keyof FilesApi)[] = [...BUILT_HTTP, "getFile", "fileUrl", "describeFile"];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("files stubs (UPLOADS-SPEC F1a)", () => {
  it("FILES_METHODS names every stub, once", () => {
    expect(Object.keys(filesNotBuilt()).sort()).toEqual([...FILES_METHODS].sort());
    expect(new Set(FILES_METHODS).size).toBe(FILES_METHODS.length);
    expect(FILES_METHODS.length).toBe(20);
  });

  it("every file method not yet built rejects (or, for an address, throws) FilesNotBuiltError on the HTTP client and on the mock, and sends nothing", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (const [impl, built] of [[httpApi, BUILT_HTTP], [mockApi, BUILT_MOCK]] as const) {
      for (const name of FILES_METHODS.filter((n) => !built.includes(n))) {
        const fn = (impl as unknown as Record<string, (...a: unknown[]) => unknown>)[name];
        expect(typeof fn, name).toBe("function");
        if (FILES_SYNC_METHODS.includes(name)) {
          expect(() => fn("x", "thumb"), name).toThrow(FilesNotBuiltError);
          expect(() => fn("x", "content"), name).toThrow(`${name} isn't built yet (files)`);
        } else {
          await expect(fn("x", "y", "z"), name).rejects.toBeInstanceOf(FilesNotBuiltError);
          await expect(fn("x") as Promise<unknown>, name).rejects.toThrow(`${name} isn't built yet (files)`);
        }
      }
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

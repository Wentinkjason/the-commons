// What: MODEL-DOCS-SPEC CAD1a on the web side. CommonsApi gains every model method (api/models.ts ModelsApi) as a stub on
// BOTH implementations, HTTP and mock: each rejects with ModelsNotBuiltError and sends nothing; modelFileUrl throws it.
// MODELS_METHODS is the one list of the names.
// Why: CAD1d builds the model page against this interface while CAD1c builds the API; a stub that quietly resolved could
// make a page look finished against nothing.
// How to tell it works: `npm test -w apps/web`; `npm run typecheck` proves both implementations satisfy CommonsApi.
// What makes it stale: CAD1d building the calls (each leaves the stub list here as its HTTP call and mock land).
import { afterEach, describe, expect, it, vi } from "vitest";
import { httpApi } from "./client";
import { mockApi } from "./mock";
import { MODELS_METHODS, MODELS_SYNC_METHODS, ModelsNotBuiltError, modelsNotBuilt } from "./models";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("models stubs (MODEL-DOCS-SPEC CAD1a)", () => {
  it("MODELS_METHODS names every stub, once", () => {
    expect(Object.keys(modelsNotBuilt()).sort()).toEqual([...MODELS_METHODS].sort());
    expect(new Set(MODELS_METHODS).size).toBe(MODELS_METHODS.length);
    expect(MODELS_METHODS.length).toBe(14);
  });

  it("every model method rejects (or, for the address, throws) ModelsNotBuiltError on the HTTP client and on the mock, and sends nothing", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (const impl of [httpApi, mockApi]) {
      for (const name of MODELS_METHODS) {
        const fn = (impl as unknown as Record<string, (...a: unknown[]) => unknown>)[name];
        expect(typeof fn, name).toBe("function");
        if (MODELS_SYNC_METHODS.includes(name)) {
          expect(() => fn("b", "stl"), name).toThrow(ModelsNotBuiltError);
          expect(() => fn("b", "stl"), name).toThrow(`${name} isn't built yet (models)`);
        } else {
          await expect(fn("x", "y", "z"), name).rejects.toBeInstanceOf(ModelsNotBuiltError);
          await expect(fn("x") as Promise<unknown>, name).rejects.toThrow(`${name} isn't built yet (models)`);
        }
      }
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

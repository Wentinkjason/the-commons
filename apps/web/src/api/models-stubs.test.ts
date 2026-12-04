// What: MODEL-DOCS-SPEC CAD1a on the web side, as CAD1d leaves it. modelsNotBuilt() still makes a stub for every model
// method (MODELS_METHODS, the one list of the names); on BOTH implementations, HTTP and mock, only CAD2's claim calls
// are still stubs (each rejects with ModelsNotBuiltError and sends nothing); CAD1d made the rest real
// (api/models-http.ts, api/mock-models.ts).
// Why: a stub that quietly resolved could make a page look finished against nothing; the claim has no route yet.
// How to tell it works: `npm test -w apps/web`; `npm run typecheck` proves both implementations satisfy CommonsApi.
// What makes it stale: CAD2 building the claim (its calls leave the stub list here).
import { afterEach, describe, expect, it, vi } from "vitest";
import { httpApi } from "./client";
import { mockApi } from "./mock";
import { MODELS_METHODS, MODELS_SYNC_METHODS, ModelsNotBuiltError, modelsNotBuilt } from "./models";

const STILL_STUBS = ["claimModel", "releaseModelClaim"] as const;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("models stubs (MODEL-DOCS-SPEC CAD1a, after CAD1d)", () => {
  it("MODELS_METHODS names every stub, once", () => {
    expect(Object.keys(modelsNotBuilt()).sort()).toEqual([...MODELS_METHODS].sort());
    expect(new Set(MODELS_METHODS).size).toBe(MODELS_METHODS.length);
    expect(MODELS_METHODS.length).toBe(14);
    expect(MODELS_SYNC_METHODS).toEqual(["modelFileUrl"]);
  });

  it("only CAD2's claim calls still reject with ModelsNotBuiltError, on the HTTP client and on the mock, and send nothing", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (const impl of [httpApi, mockApi]) {
      for (const name of STILL_STUBS) {
        const fn = (impl as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name];
        await expect(fn("x"), name).rejects.toBeInstanceOf(ModelsNotBuiltError);
        await expect(fn("x"), name).rejects.toThrow(`${name} isn't built yet (models)`);
      }
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("every other model method is real on both (none is the stub)", () => {
    const stub = modelsNotBuilt() as unknown as Record<string, unknown>;
    for (const impl of [httpApi, mockApi]) {
      for (const name of MODELS_METHODS.filter((n) => !(STILL_STUBS as readonly string[]).includes(n))) {
        const fn = (impl as unknown as Record<string, unknown>)[name];
        expect(typeof fn, name).toBe("function");
        expect(String(fn), name).not.toBe(String(stub[name]));
      }
    }
  });
});

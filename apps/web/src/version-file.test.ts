// What: Grok walk fix 4 (2026-12-06): the build writes /version.json, the file an open tab compares with its own bundle
// (home/new-version.tsx). In Node, because vite.config.ts loads esbuild (home/new-version.test.tsx runs in jsdom).
// How to tell it works: `npm test -w apps/web -- version-file`.
// What makes it stale: the file's path or shape changing on one side only.
import { describe, expect, it } from "vitest";
import { versionFilePlugin } from "../vite.config";
import { VERSION_PATH } from "./home/new-version";

describe("versionFilePlugin", () => {
  it("writes /version.json with the build's version into the bundle", () => {
    const emitted: { fileName?: string; source?: unknown; type: string }[] = [];
    const plugin = versionFilePlugin("a1b2c3d");
    (plugin.generateBundle as unknown as (this: unknown) => void).call({ emitFile: (f: { fileName?: string; source?: unknown; type: string }) => { emitted.push(f); return ""; } });
    expect(VERSION_PATH).toBe(`/${emitted[0]?.fileName}`);
    expect(emitted).toEqual([{ type: "asset", fileName: "version.json", source: JSON.stringify({ version: "a1b2c3d" }) }]);
  });
});

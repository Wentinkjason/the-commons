// What: no file under docs/ (published with the repository: specs, the runbook, the test crew's logs) holds a path into
// someone's own machine: a Windows user folder (C:/Users/<name>/, either slash) or a Mac one (/Users/<name>/). (A Linux
// /home/<name>/ is left alone: the runbook names the server's own deploy account, /home/commons/, on purpose.)
// Why: outside review 2026-12-02, M29. The test crew's logs (docs/testlab/*.json) carried the maintainer's local paths
// (source files under the user folder, screenshots in a temp folder); they were scrubbed to repo-relative paths and
// "<scratchpad>/" on 2026-12-04, and this keeps the next log from bringing them back.
// How to tell it works: `npm test -w apps/api`; before the scrub it listed the three testlab logs.
// What makes it stale: docs moving out of docs/, or a doc that must show such a path (then mark it with a placeholder
// name such as <you>, which this does not match).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const docs = join(repo, "docs");
/** A real user's folder: a name made of letters, digits, dot, dash or underscore (not "<you>" or "...", placeholders). */
const LOCAL = /(?:[A-Za-z]:(?:\\\\|\\|\/)+Users(?:\\\\|\\|\/)+|(?<![\w.])\/Users\/)[A-Za-z0-9._-]+(?:\\\\|\\|\/)/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(md|json|txt|ya?ml)$/i.test(name) ? [p] : [];
  });
}

describe("M29: published docs hold no local user paths", () => {
  it("no file under docs/ names a user folder", () => {
    const found = files(docs)
      .map((f) => ({ f: relative(repo, f).split("\\").join("/"), m: LOCAL.exec(readFileSync(f, "utf8")) }))
      .filter((x) => x.m)
      .map((x) => `${x.f}: ${x.m![0]}`);
    expect(found).toEqual([]);
  });

  it("the rule itself: user folders match on every OS, placeholders and repo paths don't", () => {
    for (const s of ["C:/Users/sam/dev/x", "C:\\Users\\sam\\x", "C:\\\\Users\\\\sam\\\\x", "/Users/sam/code"]) expect(LOCAL.test(s), s).toBe(true);
    for (const s of ["apps/api/src/x.ts", "C:/Users/<you>/x", "/var/backups/commons", "/home/commons/app", "https://example.org/Users/x"]) {
      expect(LOCAL.test(s), s).toBe(false);
    }
  });
});

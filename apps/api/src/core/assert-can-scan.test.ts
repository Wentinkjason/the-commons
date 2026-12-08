// What: PHASE3-SPEC C0a's scan: every call of core/access.ts assertCan in the API's source is awaited (or returned),
// and (C0a repair) the name is never renamed on import, passed along or re-exported, which would hide calls from it.
// Why: assertCan is async from C0a (M2b will read the sanction tables in it). A call without `await` returns a promise
// nobody looks at: the refusal becomes an unhandled rejection and the write goes through. The repo has no lint setup, so
// one test instead of adopting @typescript-eslint/no-floating-promises (the spec's decision).
// How to tell it works: passes under `npm test -w apps/api`; it was red while chat/service.ts called assertCan bare.
// What makes it stale: a lint setup with no-floating-promises (this can go then), or assertCan renamed.
// Scope: apps/api/src/**/*.ts except tests (*.test.ts) and src/testing, which assert on assertCan's promise with
// expect(...).rejects. Comment lines are skipped.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "testing" ? [] : sources(p);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
  });
}

/**
 * Every use of assertCan that could leave its promise unawaited, as file:line:
 *   - a call (`assertCan(`) that isn't the definition and isn't right after `await` or `return`;
 *   - any other mention of the name in code (C0a repair): an import that renames it (`assertCan as can`, whose calls
 *     this scan could no longer see), a callback (`check(assertCan)`), a re-export. A plain import is fine.
 * `return assertCan(...)` passes, and is only safe in an async function whose own caller awaits it: inside a callback
 * nobody awaits (`members.forEach((m) => { return assertCan(...); })`) it floats like a bare call, and this scan does
 * not follow callers to tell. Write `await` at the call; keep `return` for an async function that is itself awaited.
 */
export function floatingAssertCan(files: { name: string; text: string }[], fn = "assertCan"): string[] {
  const bad: string[] = [];
  // MC-A1: the same scan for assertNotMuted (core/access.ts), by name. Letters only: it goes into a RegExp.
  if (!/^[A-Za-z]+$/.test(fn)) throw new Error(`floatingAssertCan: bad name ${fn}`);
  const word = new RegExp(`\\b${fn}\\b`, "g");
  const renamed = new RegExp(`\\b${fn}\\s+as\\b`);
  for (const { name, text } of files) {
    // Plain imports drop out (the name blanked, the lines kept); a renaming import stays in, and is caught below.
    const code = text.replace(/import\s+(?:type\s+)?\{[^}]*\}\s*from\s*["'][^"']*["']/g, (imp) =>
      renamed.test(imp) ? imp : imp.replace(word, (w) => " ".repeat(w.length)));
    code.split("\n").forEach((raw, i) => {
      const trimmed = raw.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
      const line = raw.replace(/(^|\s)\/\/.*$/, ""); // a trailing comment
      for (const m of line.matchAll(word)) {
        const after = line.slice(m.index! + m[0].length);
        if (!/^\s*\(/.test(after)) {
          bad.push(`${name}:${i + 1}`); // not a call: renamed, passed along, re-exported
          continue;
        }
        const before = line.slice(0, m.index!).trimEnd();
        if (/\bfunction$/.test(before)) continue; // the definition
        if (/\b(await|return)$/.test(before)) continue;
        bad.push(`${name}:${i + 1}`);
      }
    });
  }
  return bad;
}

describe("assertCan is always awaited", () => {
  it("finds a bare call, passes awaited and returned ones and the definition", () => {
    const files = [
      { name: "ok.ts", text: "export async function assertCan(a) {}\nawait assertCan(db, m, 'post', now);\nreturn assertCan(db, m, 'edit', now);\n// assertCan(m) in a comment" },
      { name: "bad.ts", text: "const x = 1;\n  assertCan(db, member, 'post', now);\nif (a) void assertCan(db, m, 'react', now);" },
    ];
    expect(floatingAssertCan(files)).toEqual(["bad.ts:2", "bad.ts:3"]);
  });

  it("C0a repair: finds a renaming import and the name passed along; a plain import, even over lines, passes", () => {
    const files = [
      { name: "alias.ts", text: "import { assertCan as can } from \"../core/access.js\";\ncan(db, m, 'post', now);" },
      { name: "callback.ts", text: "import { assertCan } from \"../core/access.js\";\ncheck(assertCan);\nexport { assertCan };" },
      { name: "plain.ts", text: "import {\n  agentPerms,\n  assertCan,\n} from \"../core/access.js\";\nawait assertCan(db, m, 'post', now); // assertCan here\nconst url = \"http://x\"; await assertCan(db, m, 'react', now);" },
    ];
    expect(floatingAssertCan(files)).toEqual(["alias.ts:1", "callback.ts:2", "callback.ts:3"]);
  });

  it("every call in apps/api/src is preceded by await or return", { timeout: 30_000 }, () => {
    const files = sources(SRC).map((p) => ({ name: relative(SRC, p).replace(/\\/g, "/"), text: readFileSync(p, "utf8") }));
    const callers = files.filter((f) => /\bassertCan\(/.test(f.text)).map((f) => f.name).sort();
    // The definition and every caller (REST through chat/service.ts, the hub's typing path; MCP goes through the services;
    // PHASE3-SPEC B1: chat/system-lines.ts hideMessage asks for moderate; B2a: boards/service.ts asks for work; B3a:
    // boards/cards.ts asks for work, for people and agents; B5: boards/assignees.ts asks for work too; B6:
    // boards/comments.ts asks for comment; D1b: docs/service.ts asks for work, for people and agents; TABLETOP-SPEC T1a:
    // tabletop/dice.ts asks for post, for people and agents; MODEL-DOCS-SPEC CAD1c part 2: models/service.ts asks for work
    // of a maker removing its own build or an author its own step; SPACES-SPEC L1a: library/service.ts asks an agent for
    // work in the room it shares a Library work with; TABLETOP-SPEC T2a: tabletop/service.ts asks every table write's
    // verb, post or work, for people and agents; SPACES-SPEC L2: library/notes.ts asks comment of anyone with a member row in
    // a room-stage work's room, before and again inside the write; MOD-CONTROLS-SPEC: moderation/service.ts asks
    // moderate of the issuer and the lifter, before and again under the room lock; the agent welcome W1: agents/arrival.ts
    // asks post, a seat's floor, before listing a free table seat in whoami's `waiting`, so no invitation leads to a wall).
    // POLLS (2026-12-05): polls/service.ts asks post (a new poll, a close) and vote, before and again under the lock.
    expect(callers).toEqual(["agents/arrival.ts", "boards/assignees.ts", "boards/cards.ts", "boards/comments.ts", "boards/service.ts", "chat/service.ts", "chat/system-lines.ts", "core/access.ts", "docs/service.ts", "library/notes.ts", "library/service.ts", "live/hub.ts", "models/service.ts", "moderation/service.ts", "openrouter/worker.ts", "polls/service.ts", "tabletop/dice.ts", "tabletop/service.ts"]);
    expect(floatingAssertCan(files)).toEqual([]);
  });

  it("MC-A1: every assertNotMuted call is awaited too (the seven doors that check a role by hand)", { timeout: 30_000 }, () => {
    expect(floatingAssertCan([{ name: "bad.ts", text: "assertNotMuted(tx, roomId, actor, now);\nawait assertNotMuted(tx, r, a, n);" }], "assertNotMuted"))
      .toEqual(["bad.ts:1"]);
    const files = sources(SRC).map((p) => ({ name: relative(SRC, p).replace(/\\/g, "/"), text: readFileSync(p, "utf8") }));
    const callers = files.filter((f) => /\bassertNotMuted\(/.test(f.text)).map((f) => f.name).sort();
    // The definition, and the doors of MOD-CONTROLS-SPEC section 5: make an invite and change a role (rooms/service.ts),
    // bring an agent, change one's settings and remove someone else's (rooms/agents.ts), delete another's message; and
    // three writes the room sees that the spec (written before them) didn't list: adding a file and describing a
    // picture (files/uploads.ts, files/reading.ts), sharing a Library work with the room (library/service.ts).
    // PHASE3-SPEC M1 (2026-12-05): a mod revoking someone else's invite code (rooms/invites.ts), before and under the lock.
    // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the owner or a mod granting or taking away an agent's trust (rooms/trusted.ts),
    // before and under the lock.
    expect(callers).toEqual([
      "chat/service.ts", "core/access.ts", "files/reading.ts", "files/uploads.ts", "library/service.ts",
      "people/invites.ts", // PEOPLE (2026-12-06): INVITE TO A ROOM, before and under the room's KEY SHARE (as a link)
      "rooms/about.ts", "rooms/agents.ts", "rooms/invites.ts", "rooms/service.ts", "rooms/trusted.ts",
    ]);
    expect(floatingAssertCan(files, "assertNotMuted")).toEqual([]);
    // Decided at the merge (2026-12-05): a review request to a member of a room I'm muted in (library/notes.ts), by the
    // rooms it would reach; its calls are awaited the same way.
    expect(files.filter((f) => /\bassertNotMutedInAny\(/.test(f.text)).map((f) => f.name).sort()).toEqual(["core/access.ts", "library/notes.ts"]);
    expect(floatingAssertCan(files, "assertNotMutedInAny")).toEqual([]);
  });
});

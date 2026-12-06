// What: scripts/make-emoji-data.mjs, the one-time maker of emoji-data.json (card #18, item 5): it reads exactly
// emojibase-data 18.0.0 and refuses any other version, so running it again gives the same file; its header names how
// to obtain that version and the command to run. The script is run from a copy in a temp folder (it writes beside
// itself), so the real list is never touched.
// Why: review card #18: "make-emoji-data.mjs header says exactly how it obtains emojibase-data 18.0.0 and the command
// to regenerate"; the header used to say `npm install --no-save emojibase-data@18`, any 18.x.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: moving to another emojibase-data version (change PINNED in the script and this test together).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "make-emoji-data.mjs");
const temps: string[] = [];
afterEach(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A copy of the script in a temp tree, and a fake emojibase-data folder of the given version with one emoji. */
function sandbox(version: string) {
  const root = mkdtempSync(join(tmpdir(), "commons-make-emoji-"));
  temps.push(root);
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "src", "emoji"), { recursive: true });
  copyFileSync(script, join(root, "scripts", "make-emoji-data.mjs"));
  const src = join(root, "emojibase-data");
  mkdirSync(join(src, "en"), { recursive: true });
  writeFileSync(join(src, "package.json"), JSON.stringify({ name: "emojibase-data", version }));
  writeFileSync(join(src, "en", "data.json"), JSON.stringify([{ emoji: "💩", hexcode: "1F4A9", label: "pile of poo", tags: ["poop"], group: 0, order: 1, version: 0.6 }]));
  writeFileSync(join(src, "en", "messages.json"), JSON.stringify({ groups: [{ key: "smileys-emotion", message: "smileys & emotion", order: 0 }] }));
  return { root, src, out: join(root, "src", "emoji", "emoji-data.json") };
}
function run(root: string, src: string) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [join(root, "scripts", "make-emoji-data.mjs"), src], { encoding: "utf8", stdio: "pipe" }) };
  } catch (e) {
    const x = e as { status: number; stderr: string };
    return { code: x.status, out: x.stderr };
  }
}

describe("make-emoji-data.mjs (card #18)", () => {
  it("refuses any emojibase-data but 18.0.0, and writes nothing", () => {
    for (const v of ["18.0.1", "17.0.0", "18.1.0"]) {
      const { root, src, out } = sandbox(v);
      const r = run(root, src);
      expect(r.code, v).toBe(1);
      expect(r.out, v).toContain("emojibase-data 18.0.0");
      expect(existsSync(out), v).toBe(false);
    }
  });

  it("reads 18.0.0 and writes the list", () => {
    const { root, src, out } = sandbox("18.0.0");
    expect(run(root, src).code).toBe(0);
    const file = JSON.parse(readFileSync(out, "utf8"));
    expect(file.source).toMatch(/^emojibase-data 18\.0\.0 \(MIT\)/);
    expect(file.groups[0].emoji).toEqual([["💩", "pile of poo", "poop"]]);
  });

  it("its header says how to obtain 18.0.0 and the command to regenerate", () => {
    const head = readFileSync(script, "utf8").split("\nimport ")[0];
    expect(head).toContain("npm pack emojibase-data@18.0.0");
    expect(head).toContain("node apps/web/scripts/make-emoji-data.mjs");
    expect(head).not.toMatch(/emojibase-data@18(?!\.0\.0)/);
  });
});

// What: every spelling the web's full emoji picker offers (apps/web/src/emoji/emoji-data.json, and each toned variant
// the picker makes for an emoji flagged to take a tone) is a reaction this API accepts and stores exactly as sent:
// validEmoji passes it and canonEmoji leaves it as it is (so the chip, the "pressed" state and taking it back all
// match the picker's spelling).
// Why: review card #18, item 5: the check must hold on Node 22 (the engines floor is >=22.12, and production's image
// is node:22-alpine), not only on Node 24 where it was first run. \p{RGI_Emoji} comes from the ICU Node ships: Node
// 22.12 has ICU 76.1 (Unicode 16.0), Node 22.23 and 24 ICU 78 (Unicode 17.0). The list stops at Emoji 16.0.
// How to tell it works: `npm test -w apps/api`; on another Node, run vitest with that Node's binary, for example
// `<node22>/node.exe node_modules/vitest/vitest.mjs run src/chat/picker-emoji.test.ts` in apps/api.
// What makes it stale: the picker's list regenerated (scripts/make-emoji-data.mjs) or its tone rule changing
// (apps/web/src/emoji/emoji-core.ts withTone; copied below).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { canonEmoji, validEmoji } from "./reactions.js";

type Row = [string, string, string] | [string, string, string, number];
const file = JSON.parse(readFileSync(fileURLToPath(new URL("../../../web/src/emoji/emoji-data.json", import.meta.url)), "utf8")) as {
  groups: { emoji: Row[] }[];
};

// apps/web/src/emoji/emoji-core.ts withTone, kept in step.
const MODIFIER_BASE = /\p{Emoji_Modifier_Base}/u;
const TONES = ["\u{1F3FB}", "\u{1F3FC}", "\u{1F3FD}", "\u{1F3FE}", "\u{1F3FF}"];
function withTone(e: string, tone: number): string {
  const cps = [...e];
  let out = "";
  for (let i = 0; i < cps.length; i++) {
    out += cps[i];
    if (MODIFIER_BASE.test(cps[i])) {
      out += TONES[tone - 1];
      if (cps[i + 1] === "\u{FE0F}") i++;
    }
  }
  return out;
}

describe(`the web picker's emoji are reactions the API stores as sent (Node ${process.version}, Unicode ${process.versions.unicode})`, () => {
  it("validEmoji passes, and canonEmoji keeps, every entry and every toned variant", () => {
    const offered: string[] = [];
    for (const g of file.groups) {
      for (const [e, , , tone] of g.emoji) {
        offered.push(e);
        if (tone === 1) for (let t = 1; t <= 5; t++) offered.push(withTone(e, t));
      }
    }
    expect(offered.length).toBeGreaterThan(3000); // 1,906 entries and 322 x 5 toned
    const refused = offered.filter((e) => !validEmoji(e));
    const changed = offered.filter((e) => canonEmoji(e) !== e);
    expect(refused).toEqual([]);
    expect(changed).toEqual([]);
  });
});

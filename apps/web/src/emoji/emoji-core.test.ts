// What: the full emoji picker's rules (emoji-core.ts) and the list it reads (emoji-data.json, made once by
// scripts/make-emoji-data.mjs): search by name and keyword ("poop" finds 💩) and its order, skin tones, the recently
// used list (newest first, once each, at most 16, junk in storage dropped), the grid's arrow keys, and the list itself:
// every entry and every toned variant one whole RGI emoji within the API's length rule (apps/api/src/chat/reactions.ts
// validEmoji), so a pick is never refused as "Not a valid emoji".
// Why: the owner (Ren's Place 2026-12-05 23:29): "I don't even get a poop emoji."
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: the list regenerated with another row shape, or the API's emoji rule changing.
import { describe, expect, it } from "vitest";
import raw from "./emoji-data.json";
import {
  RECENT_KEY, RECENT_MAX, RECENT_STORE_MAX, TONE_KEY, emojiName, moveInGrid, pushRecent, readEmojiData, readRecents, readTone, rememberRecent, saveTone,
  searchEmoji, shown, withTone, type EmojiDataFile,
} from "./emoji-core";

const data = readEmojiData(raw as EmojiDataFile);
const first = (q: string) => searchEmoji(data, q)[0]?.e;
const has = (q: string, e: string) => searchEmoji(data, q).some((x) => x.e === e);

function memStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, map: m };
}

describe("search", () => {
  it("finds 💩 by keyword (poop) and by name (pile, pile of poo), first", () => {
    expect(first("poop")).toBe("💩");
    expect(first("pile")).toBe("💩");
    expect(first("pile of poo")).toBe("💩");
    expect(first("POOP ")).toBe("💩"); // case and spaces
    expect(first(":poop:")).toBe("💩"); // a shortcode's colons
  });

  it("a name match ranks above a keyword match, and the whole name above a part", () => {
    expect(first("thumbs up")).toBe("👍");
    const thumb = searchEmoji(data, "thumb").map((x) => x.e);
    expect(thumb.slice(0, 2)).toEqual(["👍", "👎"]); // both names start "thumbs"; Unicode's order between them
    // "+1" is only a keyword of 👍.
    expect(first("+1")).toBe("👍");
    // "heart": every emoji with "heart" in its name comes before one that only has it as a keyword.
    const heart = searchEmoji(data, "heart");
    const byName = heart.findIndex((x) => !x.nameWords.some((w) => w.startsWith("heart")));
    expect(byName).toBeGreaterThan(5);
    expect(heart.slice(byName).every((x) => !x.nameWords.some((w) => w.startsWith("heart")))).toBe(true);
    expect(has("heart", "❤️")).toBe(true);
  });

  it("every word typed must match (in any order); a word may be the start of a name word or keyword", () => {
    expect(first("face poo")).toBe("💩");
    expect(has("party", "🎉")).toBe(true);
    expect(has("party pop", "🎉")).toBe(true);
    expect(has("party wrench", "🎉")).toBe(false);
    expect(has("united states", "🇺🇸")).toBe(true);
  });

  it("a pasted emoji finds itself (a toned one finds its emoji); nothing typed or nothing matching finds nothing", () => {
    expect(searchEmoji(data, "🎉").map((x) => x.e)).toEqual(["🎉"]);
    expect(searchEmoji(data, withTone("👍", 3)).map((x) => x.e)).toEqual(["👍"]);
    expect(searchEmoji(data, "")).toEqual([]);
    expect(searchEmoji(data, "   ")).toEqual([]);
    expect(searchEmoji(data, "zzqqxx")).toEqual([]);
  });
});

describe("skin tones", () => {
  it("puts the modifier after each modifier base, dropping a VS16 there", () => {
    expect(withTone("👍", 3)).toBe("👍🏽");
    expect(withTone("☝️", 1)).toBe("☝🏻");
    expect(withTone("🏃‍♀️", 5)).toBe("🏃🏿‍♀️");
    expect(withTone("👍", 0)).toBe("👍");
  });

  it("only items that take a tone get one; names say which", () => {
    const thumbs = data.lookup.get("👍")!.item;
    const poo = data.lookup.get("💩")!.item;
    expect(thumbs.tone).toBe(true);
    expect(poo.tone).toBe(false);
    expect(shown(thumbs, 4)).toBe("👍🏾");
    expect(shown(poo, 4)).toBe("💩");
    expect(emojiName(thumbs, 3)).toBe("thumbs up: medium skin tone");
    expect(emojiName(poo, 3)).toBe("pile of poo");
    expect(data.lookup.get("👍🏾")).toMatchObject({ item: thumbs, tone: 4 });
  });

  it("the tone is kept on this device (0 to 5; anything else is the default)", () => {
    const s = memStore();
    expect(readTone(s)).toBe(0);
    saveTone(4, s);
    expect(readTone(s)).toBe(4);
    s.map.set(TONE_KEY, "9");
    expect(readTone(s)).toBe(0);
    s.map.set(TONE_KEY, "x");
    expect(readTone(s)).toBe(0);
  });

  it("card #18: a crafted or overlong stored tone is dropped (only one digit 0 to 5 is a tone)", () => {
    const s = memStore();
    for (const bad of ["0x3", " 3", "3 ", "3.0", "3e0", "+3", "03", "", "0".repeat(100_000) + "3", "3".repeat(64)]) {
      s.map.set(TONE_KEY, bad);
      expect(readTone(s), JSON.stringify(bad.slice(0, 12))).toBe(0);
    }
    s.map.set(TONE_KEY, "5");
    expect(readTone(s)).toBe(5);
  });
});

describe("recently used", () => {
  it("newest first, once each, at most 16", () => {
    expect(pushRecent([], "💩")).toEqual(["💩"]);
    expect(pushRecent(["🎉", "💩", "👍"], "💩")).toEqual(["💩", "🎉", "👍"]);
    let list: string[] = [];
    const picks = data.all.slice(0, 20).map((x) => x.e);
    for (const e of picks) list = pushRecent(list, e);
    expect(RECENT_MAX).toBe(16);
    expect(list).toHaveLength(16);
    expect(list[0]).toBe(picks[19]);
    expect(list[15]).toBe(picks[4]);
  });

  it("is stored on this device and read back; anything stored that isn't on the list is dropped", () => {
    const s = memStore();
    rememberRecent("💩", data, s);
    rememberRecent("🎉", data, s);
    rememberRecent(withTone("👍", 2), data, s);
    rememberRecent("💩", data, s);
    expect(readRecents(data, s)).toEqual(["💩", "👍🏼", "🎉"]);
    expect(JSON.parse(s.map.get(RECENT_KEY)!)).toEqual(["💩", "👍🏼", "🎉"]);
    s.map.set(RECENT_KEY, JSON.stringify(["💩", "not an emoji", 7, "💩", "​"]));
    expect(readRecents(data, s)).toEqual(["💩"]);
    s.map.set(RECENT_KEY, "{broken");
    expect(readRecents(data, s)).toEqual([]);
    s.map.set(RECENT_KEY, JSON.stringify({ a: 1 }));
    expect(readRecents(data, s)).toEqual([]);
    const full = { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } };
    expect(rememberRecent("💩", data, full)).toEqual(["💩"]); // nothing kept, nothing thrown
  });

  it("card #18: a crafted or overlong stored list is checked against the generated set before anything is used", () => {
    const s = memStore();
    // Markup, a look-alike with glue, a toned spelling of an emoji that takes no tone, and an overlong entry: dropped.
    s.map.set(RECENT_KEY, JSON.stringify(["<img src=x onerror=alert(1)>", "💩", "👍‍", "💩🏽", "💩".repeat(40), "🎉"]));
    expect(readRecents(data, s)).toEqual(["💩", "🎉"]);
    // An overlong stored value is dropped whole, unparsed (a real list is at most 16 short entries).
    const long = JSON.stringify(["💩", ...Array<string>(20_000).fill("🎉")]);
    expect(long.length).toBeGreaterThan(RECENT_STORE_MAX);
    s.map.set(RECENT_KEY, long);
    expect(readRecents(data, s)).toEqual([]);
    // And remembering over it starts a clean list.
    expect(rememberRecent("🔥", data, s)).toEqual(["🔥"]);
    expect(JSON.parse(s.map.get(RECENT_KEY)!)).toEqual(["🔥"]);
  });
});

describe("the grid's arrow keys", () => {
  // Three sections: 3 recents, 10 in a group, 5 in the next; 4 columns.
  const sizes = [3, 10, 5];
  const mv = (at: number, key: string) => moveInGrid(sizes, at, key, 4);
  it("Left and Right step through the flat list, stopping at the ends", () => {
    expect(mv(0, "ArrowLeft")).toBe(0);
    expect(mv(2, "ArrowRight")).toBe(3);
    expect(mv(17, "ArrowRight")).toBe(17);
    expect(mv(3, "ArrowLeft")).toBe(2);
  });
  it("Down keeps the column, into the next section's first row; to the last item when a row is shorter", () => {
    expect(mv(1, "ArrowDown")).toBe(4); // recents col 1 -> group row 0 col 1
    expect(mv(3, "ArrowDown")).toBe(7); // group 0 -> 4
    expect(mv(7, "ArrowDown")).toBe(11); // group 4 -> 8
    expect(mv(8, "ArrowDown")).toBe(12); // group 5 -> 9 (row 2 has two)
    expect(mv(10, "ArrowDown")).toBe(12); // group 7 -> last of row 2 (9)
    expect(mv(12, "ArrowDown")).toBe(14); // group 9 (col 1) -> next section col 1
    expect(mv(17, "ArrowDown")).toBe(17); // last row of the last section: stays
  });
  it("Up keeps the column, into the previous section's last row; from the first row it is the search box", () => {
    expect(mv(0, "ArrowUp")).toBe("search");
    expect(mv(2, "ArrowUp")).toBe("search");
    expect(mv(4, "ArrowUp")).toBe(1); // group col 1 -> recents col 1
    expect(mv(6, "ArrowUp")).toBe(2); // group col 3 -> recents has 3: its last
    expect(mv(13, "ArrowUp")).toBe(11); // next section col 0 -> group row 2 col 0 (8)
    expect(mv(16, "ArrowUp")).toBe(12); // next section col 3 -> the group's last row has two: its last (9)
  });
  it("Home and End; other keys are not the grid's; empty sections are skipped", () => {
    expect(mv(9, "Home")).toBe(0);
    expect(mv(0, "End")).toBe(17);
    expect(mv(5, "a")).toBeUndefined();
    expect(moveInGrid([0, 4, 0, 3], 1, "ArrowDown", 4)).toBe(5);
    expect(moveInGrid([0, 4, 0, 3], 4, "ArrowUp", 4)).toBe(0);
    expect(moveInGrid([0, 4], 0, "ArrowUp", 4)).toBe("search");
  });
});

describe("the list (emoji-data.json)", () => {
  const RGI = new RegExp(String.raw`^\p{RGI_Emoji}$`, "v");
  it("has every group but the components, Unicode's order, and enough emoji", () => {
    expect(data.groups.map((g) => g.key)).toEqual([
      "smileys-emotion", "people-body", "animals-nature", "food-drink", "travel-places", "activities", "objects", "symbols", "flags",
    ]);
    expect(data.all.length).toBeGreaterThan(1800);
    expect(data.groups[0].items[0].e).toBe("😀");
    for (const e of ["💩", "👍", "❤️", "😂", "🎉", "🔧", "👀", "🔥", "🙏", "🫠"]) expect(data.lookup.has(e), e).toBe(true);
    expect((raw as EmojiDataFile).source).toMatch(/^emojibase-data \d+\.\d+\.\d+ \(MIT\)/);
  });

  it("every entry and every toned variant is one whole RGI emoji within the API's length rule, each once", () => {
    const seen = new Set<string>();
    let toned = 0;
    for (const item of data.all) {
      expect(seen.has(item.e), item.e).toBe(false);
      seen.add(item.e);
      expect(RGI.test(item.e), `${item.name} ${JSON.stringify(item.e)}`).toBe(true);
      expect(item.e.length).toBeLessThanOrEqual(64);
      expect([...item.e].length).toBeLessThanOrEqual(16);
      expect(item.name).toMatch(/\S/);
      if (!item.tone) continue;
      toned++;
      for (const t of [1, 2, 3, 4, 5] as const) expect(RGI.test(withTone(item.e, t)), `${item.name} tone ${t}`).toBe(true);
    }
    expect(toned).toBeGreaterThan(250);
  });
});

// What: makes apps/web/src/emoji/emoji-data.json, the full emoji picker's list (src/emoji/EmojiPicker.tsx), ONCE, from
// emojibase-data's English data (MIT; Unicode's emoji-test.txt with CLDR's short names and keywords). Each emoji keeps
// its fully-qualified spelling, its CLDR name ("pile of poo"), its keywords that aren't already words of the name
// ("poop", "dung", ...), its group, and a flag when its five one-tone skin variants are made by the one rule the picker
// uses (src/emoji/emoji-core.ts withTone: a skin-tone modifier after every Emoji_Modifier_Base code point, dropping a
// VS16 that followed it). The flag is set only when that rule gives exactly emojibase's own five spellings.
// Why: the owner in Ren's Place (2026-12-05, 23:29): "I only have six emojis to pick from, which seems antiquated by
// today's standards. I don't even get a poop emoji." The API already takes any emoji; the web offered six. A static
// list generated once costs no runtime dependency and no network: the page fetches it only when MORE is opened.
// How it obtains the source (card #18): exactly emojibase-data 18.0.0, the npm registry's tarball, unpacked outside
// the repo. It is not a dependency of the repo (no package.json or lockfile change, nothing in node_modules), and the
// script refuses any other version, so running it again writes the same file byte for byte. From the repo root, in
// a POSIX shell (Git Bash on Windows):
//     mkdir -p /tmp/emojibase && (cd /tmp/emojibase && npm pack emojibase-data@18.0.0 && tar xzf emojibase-data-18.0.0.tgz)
//     node apps/web/scripts/make-emoji-data.mjs /tmp/emojibase/package
// (npm pack downloads the published tarball, emojibase-data-18.0.0.tgz, and prints its sha512 integrity; the folder
// argument is the tarball's `package` folder. With no argument the script looks for an installed emojibase-data.)
// Checked 2026-12-06: run this way it reproduces the committed emoji-data.json exactly (1,906 emoji, 322 toned).
// It refuses to write if any emoji (or any toned variant) is not one whole RGI emoji to this Node's regex, the rule the
// API's validEmoji applies to anything with a ZWJ or VS16 in it (apps/api/src/chat/reactions.ts).
// How to tell it works: src/emoji/make-emoji-data.test.ts (the version pin, the header); src/emoji/emoji-core.test.ts
// (search finds "poop", every entry and toned variant is RGI, the counts); apps/api src/chat/picker-emoji.test.ts
// (every spelling the picker offers is a reaction the API stores as sent); src/model/chunks.test.ts (its own chunk).
// What makes it stale: a new Emoji version people's phones draw (raise MAX_VERSION, move PINNED to an emojibase-data
// that has it, and run it again); emojibase renaming its fields.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The newest Emoji version offered. 16.0 (2024) is drawn by every current phone and desktop the site sees (iOS 18.4,
 * Android 16 / One UI 8, Windows 11); 17.0 and newer still show as empty boxes on many (checked in headless Chrome on
 * Windows 11 on 2026-12-05: Emoji 18 drew boxes).
 */
const MAX_VERSION = 16.0;
/** The one source version read (card #18): another one could rename or regroup emoji, so the file would change. */
const PINNED = "18.0.0";
const COMPONENT_GROUP = 2; // skin-tone swatches and hair parts: pieces, not reactions
const GROUP_NAMES = {
  "smileys-emotion": "Smileys & emotion",
  "people-body": "People & body",
  "animals-nature": "Animals & nature",
  "food-drink": "Food & drink",
  "travel-places": "Travel & places",
  activities: "Activities",
  objects: "Objects",
  symbols: "Symbols",
  flags: "Flags",
};

const here = fileURLToPath(new URL(".", import.meta.url));
const outFile = join(here, "..", "src", "emoji", "emoji-data.json");
const srcDir = process.argv[2] ?? join(createRequire(import.meta.url).resolve("emojibase-data/package.json"), "..");
const pkg = JSON.parse(readFileSync(join(srcDir, "package.json"), "utf8"));
if (pkg.name !== "emojibase-data" || pkg.version !== PINNED) {
  console.error(`make-emoji-data: refused: this list is made from emojibase-data ${PINNED} only; ${srcDir} holds ${pkg.name} ${pkg.version}. See the header for how to get ${PINNED}.`);
  process.exit(1);
}
const data = JSON.parse(readFileSync(join(srcDir, "en", "data.json"), "utf8"));
const messages = JSON.parse(readFileSync(join(srcDir, "en", "messages.json"), "utf8"));

const RGI = new RegExp(String.raw`^\p{RGI_Emoji}$`, "v");
const MODIFIER_BASE = /\p{Emoji_Modifier_Base}/u;
const TONES = ["\u{1F3FB}", "\u{1F3FC}", "\u{1F3FD}", "\u{1F3FE}", "\u{1F3FF}"];

/** The picker's rule (keep in step with src/emoji/emoji-core.ts withTone). */
function withTone(e, tone) {
  const cps = [...e];
  let out = "";
  for (let i = 0; i < cps.length; i++) {
    out += cps[i];
    if (MODIFIER_BASE.test(cps[i])) {
      out += TONES[tone - 1];
      if (cps[i + 1] === "️") i++;
    }
  }
  return out;
}

const words = (s) => s.toLowerCase().split(/[^\p{L}\p{N}+'’]+/u).filter(Boolean);
const problems = [];
const groups = messages.groups
  .filter((g) => g.order !== COMPONENT_GROUP)
  .sort((a, b) => a.order - b.order)
  .map((g) => ({ key: g.key, name: GROUP_NAMES[g.key] ?? g.message, order: g.order, emoji: [] }));
const seen = new Set();
let toned = 0;

for (const e of [...data].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
  if (e.group === undefined || e.group === COMPONENT_GROUP || !(e.version <= MAX_VERSION)) continue;
  const g = groups.find((x) => x.order === e.group);
  if (!g) continue;
  if (seen.has(e.emoji)) { problems.push(`${e.hexcode}: listed twice`); continue; }
  seen.add(e.emoji);
  if (!RGI.test(e.emoji)) problems.push(`${e.hexcode} ${e.label}: not one whole RGI emoji`);
  const nameWords = new Set(words(e.label));
  const keys = [...new Set((e.tags ?? []).flatMap(words))].filter((w) => !nameWords.has(w));
  const one = (e.skins ?? []).filter((s) => typeof s.tone === "number" && s.version <= MAX_VERSION);
  let tone = 0;
  if (one.length === 5 && one.every((s) => withTone(e.emoji, s.tone) === s.emoji)) {
    tone = 1;
    toned++;
    for (const s of one) if (!RGI.test(s.emoji)) problems.push(`${s.hexcode} ${s.label}: not one whole RGI emoji`);
  }
  const row = [e.emoji, e.label, keys.join(" ")];
  if (tone) row.push(1);
  g.emoji.push(row);
}

if (problems.length) {
  console.error(`make-emoji-data: refused, ${problems.length} problem(s):\n${problems.join("\n")}`);
  process.exit(1);
}

const lines = [
  "{",
  `  "source": ${JSON.stringify(`emojibase-data ${pkg.version} (MIT), en; Emoji ${MAX_VERSION.toFixed(1)} and older; made by apps/web/scripts/make-emoji-data.mjs`)},`,
  '  "groups": [',
  groups.map((g) => [
    `    { "key": ${JSON.stringify(g.key)}, "name": ${JSON.stringify(g.name)}, "emoji": [`,
    g.emoji.map((r) => `      ${JSON.stringify(r)}`).join(",\n"),
    "    ] }",
  ].join("\n")).join(",\n"),
  "  ]",
  "}",
  "",
];
writeFileSync(outFile, lines.join("\n"));
const count = groups.reduce((n, g) => n + g.emoji.length, 0);
console.log(`make-emoji-data: ${count} emoji in ${groups.length} groups (${toned} with skin tones) from emojibase-data ${pkg.version} -> ${outFile}`);

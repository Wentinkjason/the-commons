// What: nameKey(), the one comparison form of a display name (people and agents), plus the agent-name rule, the
// characters no stored name may carry (nameCharsProblem), the word-boundary prefix test people's typed mentions use
// (isWordPrefix), and the agent key shape found anywhere in a text.
// Why: PHASE2-SPEC A1a: a name belongs to one person or one live agent site-wide, so "owned by Jason" means one
// Jason. Two names that render the same (case, full-width letters, a zero-width space or BOM slipped in, doubled spaces,
// a variation selector, a combining grapheme joiner) must collide. The API's name_keys table stores exactly this string;
// A3's mention matching compares on it too. A name that renders as another through a text-direction control (U+202E +
// "nosaJ" shows as "Jason"), carries a line break, or hides a blank-looking letter (Hangul filler, braille blank: "Ja" +
// U+3164 + "son" would be its own key, "ja son") is refused outright.
// How to tell it works: packages/shared/test/names.test.ts, and the API's agents.test.ts ("a zero-width variant of a
// taken name 409", "look-alike blanks and direction controls", "every invisible code point inside a name").
// What makes it stale: a look-alike letter check (Cyrillic "а" vs Latin "a", out of scope until Phase 3) or a change to
// what counts as invisible; then every stored key must be recomputed (the API's ensureNameKeys re-keys every row whose
// stored key no longer equals nameKey of the current name, at each start).
// Repair 2 (2026-12-01): invisible characters are removed in ONE place (stripInvisible) BEFORE whitespace is folded.
// JavaScript's \s matches U+FEFF, so the old order turned "Ja" + U+FEFF + "son" into "ja son", a second "Jason".
// Repair 3 (2026-12-02, PHASE2-SPEC "A1a-A3 repair 3"): rule C's reverse direction needs nothing here (isWordPrefix
// serves both); rule D refuses "@" in every stored name (NAME_AT); rule E refuses every space but U+0020 (Zs:
// NAME_SPACE_CHARS) and adds U+1D159 and U+16FE4 to the blank characters; nameKey folds Greek final sigma to σ, so a
// name keys the same alone and inside a lowercased body (finding 7); containsAgentKey also glues a key split by a
// backslash line continuation or a "> " quote marker (finding 6).
// A3 mentions by id (2026-12-02, PHASE2-SPEC): typed "@name" text reaches people only, agents are mentioned by id, so
// the agent-name overlap rules are removed: wordPrefixes (rule C's lookup) and the closing-punctuation rule
// (AGENT_NAME_END) are gone. Kept: one key per member, "@" refused, only U+0020, the invisible rules, final sigma.

/**
 * Characters that render as blank space but are not whitespace to `\s`: braille blank (U+2800), Hangul fillers
 * (U+115F, U+1160, U+3164, U+FFA0), the musical null notehead (U+1D159) and the Khitan small script filler (U+16FE4).
 * The last two are in no Unicode table that marks them (not Cf, Zs or default-ignorable), so they are listed by hand.
 */
const BLANK_CHARS = "⠀ᅟᅠㅤﾠ\u{1D159}\u{16FE4}";
const BLANKS = new RegExp(`[${BLANK_CHARS}]`, "gu");
const HAS_BLANK = new RegExp(`[${BLANK_CHARS}]`, "u"); // not global: .test() keeps no lastIndex

/** Control characters that are line or field breaks: read as a space, never as glue ("a\tb" is "a b", not "ab"). */
const CC_SPACES = /[\t\n\v\f\r\u001C-\u001F\u0085]/gu;

/**
 * Everything that draws nothing: format characters (Cf: zero-width space and joiners, BOM U+FEFF, soft hyphen, bidi
 * marks, tags), every remaining control character (Cc), default-ignorables (variation selectors, the combining grapheme
 * joiner, ...) and the object replacement character U+FFFC.
 */
const INVISIBLE = /[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}￼]/gu;

/**
 * The one place invisible characters go: blank-looking letters and control breaks become a space, every other
 * invisible character is removed. Runs before any whitespace folding (nameKey) or removal (containsAgentKey).
 */
export function stripInvisible(text: string): string {
  return text.replace(BLANKS, " ").replace(CC_SPACES, " ").replace(INVISIBLE, "");
}

/**
 * NFKC, invisible characters out (stripInvisible: blanks and control breaks to a space, the rest dropped), then every
 * whitespace run to one space, trim, lowercase, NFKC again, and Greek final sigma (ς) folded to σ. The last step
 * matters because toLowerCase() is context-sensitive for Σ only: "ΑΣ" alone lowers to "ας", but inside a body
 * ("@ΑΣ's car") to "ασ", so without the fold the mention matched someone else (repair 3, finding 7).
 */
export function nameKey(name: string): string {
  return stripInvisible(name.normalize("NFKC"))
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase()
    .normalize("NFKC")
    .replace(/ς/gu, "σ");
}

/** What may follow a name in a mention or a longer name without gluing to it (the mention regex's lookahead). */
const WORD_CHAR = /^[\p{L}\p{N}_]/u;

/**
 * Is key `short` a word-boundary prefix of key `long`: `long` starts with it, is longer, and the next character is
 * not a letter, digit or underscore? Exactly when "@<long>" also reads as "@<short>" ("jason" of "jason, the",
 * "jason can", "jason i"; not of "jasonn"). Both arguments are nameKeys.
 */
export function isWordPrefix(short: string, long: string): boolean {
  if (!short || long.length <= short.length || !long.startsWith(short)) return false;
  return !WORD_CHAR.test(long.slice(short.length));
}

export const AGENT_NAME_MAX = 40;

export const NAME_BAD_CHARS = "Names can't contain line breaks, control or text-direction characters";
export const NAME_BLANK_CHARS = "Names can't contain blank-looking characters (Hangul fillers, the braille blank and the like)";
export const NAME_SPACE_CHARS = "Names can use only the ordinary space (no no-break, thin or other special spaces)";
export const NAME_AT = "Names can't contain @";

/** Any space character other than U+0020 (Zs: no-break, thin, hair, narrow no-break, ideographic, ...). */
const SPECIAL_SPACE = /(?! )\p{Zs}/u;

/**
 * Any name, person or agent, as it will be stored: no control characters (a line break could forge a second line,
 * "Jason" + newline + "owned by Admin"), no line or paragraph separators (U+2028, U+2029: line breaks too), no bidi
 * controls (a reversed U+202E + "nosaJ" renders as "Jason" while its key is "nosaj"), no blank-looking characters
 * (they render as a space but are not one, so "Ja" + U+3164 + "son" would be a name of its own), no space but U+0020
 * (repair 3, rule E: "Ja" + U+200A + "son" draws as "Jason" but keys as "ja son"), and no "@" (repair 3, rule D: a
 * name holding "@" reads as a second mention, "Kit @Dana"). Checked before NFKC and after it. Null when fine.
 */
export function nameCharsProblem(name: string): string | null {
  const folded = name.normalize("NFKC");
  if (/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(name)) return NAME_BAD_CHARS;
  if (HAS_BLANK.test(name) || HAS_BLANK.test(folded)) return NAME_BLANK_CHARS;
  if (SPECIAL_SPACE.test(name) || SPECIAL_SPACE.test(folded)) return NAME_SPACE_CHARS;
  if (folded.includes("@")) return NAME_AT; // NFKC: a full-width ＠ too
  return null;
}

/**
 * Agent names, the character rules: 1-40 characters after trimming, no "@", not invisible, none of nameCharsProblem's
 * characters. The API adds the one rule that needs the database: one name key per person or live agent site-wide.
 * Since "A3 mentions by id" (PHASE2-SPEC) nothing else: typed "@name" text never reaches an agent, so an agent's name
 * can't capture anyone's mention, and the prefix and closing-punctuation rules of repairs 2 and 3 are gone.
 */
export function agentNameProblem(name: string): string | null {
  const n = name.trim();
  const len = [...n].length;
  if (len < 1 || len > AGENT_NAME_MAX) return `Agent names are 1-${AGENT_NAME_MAX} characters`;
  if (n.normalize("NFKC").includes("@")) return "Agent names can't contain @"; // NFKC: a full-width ＠ too
  const bad = nameCharsProblem(n);
  if (bad) return bad;
  if (!nameKey(n)) return "That name has no visible characters";
  return null;
}

/** An agent key's shape anywhere in a text (AGENT_KEY_PATTERN unanchored). Not global: no lastIndex state. */
export const AGENT_KEY_ANYWHERE = /cmn_[0-9a-f]{12}_[A-Za-z0-9_-]{43}/;

/**
 * Does `text` carry something shaped like an agent key? Checked as written, and again glued: invisible characters
 * (stripInvisible) out, a backslash before a line break (a shell or code line continuation) out, "> " quote markers at
 * the start of a line out (repair 3, finding 6), then all whitespace out. So neither a zero-width character nor a
 * space, line break, continuation or quoted line break slipped into a key hides it (PHASE2-SPEC security notes: a body
 * shaped like a key is refused). Ordinary text doesn't trip it: the shape needs "cmn_", exactly 12 lowercase hex
 * digits and "_" before the 43-character secret.
 */
export function containsAgentKey(text: string): boolean {
  if (AGENT_KEY_ANYWHERE.test(text)) return true;
  // Line glue first, on the raw text: stripInvisible turns line breaks into spaces.
  const lines = text.replace(/\\(?=\r?\n)/gu, "").replace(/(^|\n)[ \t]*(?:>[ \t]*)+/gu, "$1");
  const glued = stripInvisible(lines).replace(/\s+/gu, "");
  return glued.includes("cmn_") && AGENT_KEY_ANYWHERE.test(glued);
}

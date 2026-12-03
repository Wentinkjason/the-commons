// What: "draws nothing" for user text, shared by the API and the web (moved here from apps/api/src/core/text.ts on
// 2026-12-02 for profiles, which re-exports it unchanged): isBlankText (nothing visible once invisible characters are
// removed) and hasInvisible.
// Why: a signature or a link label is checked in the browser before the request with the API's own rule, so the rule
// has to live where both can import it.
// How to tell it works: apps/api/src/chat/text-rules.test.ts and chat/reaction-review.test.ts (through core/text.ts),
// packages/shared/test/profile.test.ts.
// What makes it stale: a Unicode update that adds drawn format characters (extend DRAWN_FORMAT).

// Characters that draw nothing: whitespace, controls, format characters (zero-width space/joiners, bidi marks),
// every Default_Ignorable code point (variation selectors, U+3164 and U+FFA0 Hangul fillers, soft hyphen, tags),
// and U+2800 (the blank Braille pattern) -- minus the format characters that do draw: Prepended_Concatenation_Mark
// (U+0600-0605 Arabic number signs, U+06DD end of ayah, U+070F, U+0890-0891, U+08E2, U+110BD, U+110CD). The review of
// run 1 found a message of only U+06DD refused as empty (chat/reaction-review.test.ts).
// JS regexes don't know \p{Prepended_Concatenation_Mark}, so the list (Unicode 16, PropList.txt) is spelled out.
// Set subtraction needs the v flag; the build targets ES2022, whose regex literals can't carry it, so the pattern goes
// through the RegExp constructor (Node 20+ and current browsers run it; package.json engines asks for 22).
const DRAWN_FORMAT = String.raw`[؀-؅۝܏࢐࢑࣢\u{110BD}\u{110CD}]`;
const INVISIBLE_CLASS = String.raw`[[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}⠀]--${DRAWN_FORMAT}]`;
const INVISIBLE = new RegExp(INVISIBLE_CLASS, "gv");
const ANY_INVISIBLE = new RegExp(INVISIBLE_CLASS, "v");

/** True when nothing visible is left once invisible characters are removed ("", "   ", "​", "ㅤ"). */
export const isBlankText = (s: string) => s.replace(INVISIBLE, "") === "";

/** True when `s` has at least one character that draws nothing (the same set isBlankText removes). */
export const hasInvisible = (s: string) => ANY_INVISIBLE.test(s);

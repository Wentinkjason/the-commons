// What: unit tests for nameKey() and agentNameProblem() (packages/shared/src/names.ts), the word-boundary prefix test
// (isWordPrefix, used by people's typed mentions) and the agent key shape (containsAgentKey, spaces and line breaks
// inside a key included).
// Repair 3: rule D ("@") and rule E (spaces but U+0020, U+1D159, U+16FE4) in nameCharsProblem; Greek final sigma in
// nameKey; a key split by backslash-newline or a quoted line break.
// A3 mentions by id (rule 5): agent names may end in punctuation again; wordPrefixes and AGENT_NAME_END are removed.
// Why: the site-wide one-name rule (PHASE2-SPEC A1a) is only as good as this comparison form.
// How to tell it works: `npm test -w packages/shared` green.
// What makes it stale: nameKey's folding rules change (then these cases, and every stored name_keys row, change too).
import { describe, expect, it } from "vitest";
import {
  AGENT_KEY_PATTERN, NAME_AT, NAME_BAD_CHARS, NAME_BLANK_CHARS, NAME_SPACE_CHARS, agentNameProblem,
  containsAgentKey, isWordPrefix, nameCharsProblem, nameKey,
} from "../src/index.js";

describe("nameKey", () => {
  it("folds case, width, invisible characters and spacing", () => {
    expect(nameKey("Jason")).toBe("jason");
    expect(nameKey("  JASON  ")).toBe("jason");
    expect(nameKey("Ja​son")).toBe("jason"); // zero-width space (Cf)
    expect(nameKey("Ja‍son﻿")).toBe("jason"); // zero-width joiner, BOM
    expect(nameKey("Ja\u0007son")).toBe("jason"); // a control character (Cc)
    expect(nameKey("Ｊａｓｏｎ")).toBe("jason"); // full-width letters (NFKC)
    expect(nameKey("Jason   Wentink")).toBe("jason wentink");
    expect(nameKey("Jason\tWentink")).toBe("jason wentink"); // a tab is whitespace, not glue
    expect(nameKey("Jason ​ Wentink")).toBe("jason wentink");
  });

  it("keeps different names apart, look-alike scripts included (the id is the identity)", () => {
    expect(nameKey("Jason")).not.toBe(nameKey("Jasonn"));
    expect(nameKey("Jason Wentink")).not.toBe(nameKey("JasonWentink"));
    expect(nameKey("Jаson")).not.toBe(nameKey("Jason")); // Cyrillic a: NFKC leaves it alone (PHASE2-SPEC security notes)
  });

  it("an invisible-only name folds to empty", () => {
    expect(nameKey("​‌")).toBe("");
  });

  // Repair (review finding "invisible and bidi characters outside Cf/Cc"): these render as "Jason" and were their own keys.
  it("folds variation selectors, the combining grapheme joiner, Hangul fillers and the braille blank", () => {
    expect(nameKey("Jason️")).toBe("jason"); // variation selector 16 (Mn)
    expect(nameKey("Jason͏")).toBe("jason"); // combining grapheme joiner (Mn)
    expect(nameKey("Jasonㅤ")).toBe("jason"); // Hangul filler (Lo)
    expect(nameKey("Jasonﾠ")).toBe("jason"); // half-width Hangul filler
    expect(nameKey("Jasonᅟᅠ")).toBe("jason"); // Hangul choseong / jungseong fillers
    expect(nameKey("Jason⠀")).toBe("jason"); // braille blank (So)
    expect(nameKey("Jason⠀Wentink")).toBe("jason wentink"); // a blank reads as a space, not glue
  });

  // Repair 2 (verifier finding): \s matches U+FEFF, and whitespace was folded before invisible characters were dropped,
  // so "Ja" + BOM + "son" keyed as "ja son", a second "Jason".
  it("drops invisible characters before folding whitespace: a BOM, U+FFFC inside a name", () => {
    expect(nameKey("Ja﻿son")).toBe("jason");
    expect(nameKey("Ja￼son")).toBe("jason");
    expect(nameKey("Ja\u0085son")).toBe("ja son"); // next line (Cc) is a break; refused in a stored name anyway
    expect(nameKey("Jason\nWentink")).toBe("jason wentink"); // a body's line break still separates words
    expect(nameKey("@Jason﻿ Wentink")).toBe("@jason wentink");
  });
});

describe("word-boundary prefixes", () => {
  it("isWordPrefix: the longer key reads as the shorter one plus a separate word or punctuation", () => {
    for (const long of ["jason, the", "jason can", "jason i", "jason's", "jason,", "jason bot"]) {
      expect(isWordPrefix("jason", long), long).toBe(true);
    }
    for (const long of ["jasonn", "jason_bot", "jason2", "jason", "jaso"]) expect(isWordPrefix("jason", long), long).toBe(false);
    expect(isWordPrefix("", "jason")).toBe(false);
  });
  it("only the shared helpers mention matching uses are exported (the agent-name overlap rule is gone)", async () => {
    const shared: Record<string, unknown> = await import("../src/index.js");
    for (const gone of ["wordPrefixes", "AGENT_NAME_END"]) expect(shared[gone], gone).toBeUndefined();
  });
});

describe("nameCharsProblem", () => {
  it("refuses control and text-direction characters in a stored name; ordinary names pass", () => {
    expect(nameCharsProblem("Jason Wentink")).toBeNull();
    expect(nameCharsProblem("Ren \u{1F319}")).toBeNull();
    expect(nameCharsProblem("‮nosaJ")).toBe(NAME_BAD_CHARS); // renders as "Jason", key "nosaj"
    expect(nameCharsProblem("Jason⁦x⁩")).toBe(NAME_BAD_CHARS); // isolates
    expect(nameCharsProblem("Jason‏")).toBe(NAME_BAD_CHARS); // right-to-left mark
    expect(nameCharsProblem("Jason\nowned by Admin")).toBe(NAME_BAD_CHARS);
    expect(nameCharsProblem("Jason\tWentink")).toBe(NAME_BAD_CHARS);
    expect(nameCharsProblem("Ja son")).toBe(NAME_BAD_CHARS); // line separator (Zl)
    expect(nameCharsProblem("Ja son")).toBe(NAME_BAD_CHARS); // paragraph separator (Zp)
    for (const blank of ["⠀", "ᅟ", "ᅠ", "ㅤ", "ﾠ"]) {
      expect(nameCharsProblem(`Ja${blank}son`), blank.codePointAt(0)!.toString(16)).toBe(NAME_BLANK_CHARS);
    }
  });
  // Repair 3, rule E (verifier finding 4): narrow and other special spaces gave a near-identical second name ("Ja" +
  // U+200A + "son" beside "Jason"); U+1D159 (a null notehead, drawn blank) and the Khitan filler stored as their own keys.
  it("refuses every space but U+0020, and blank-drawn U+1D159 and U+16FE4; the ordinary space passes", () => {
    const zs: number[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) if ((cp < 0xd800 || cp > 0xdfff) && /^\p{Zs}$/u.test(String.fromCodePoint(cp))) zs.push(cp);
    expect(zs.length).toBeGreaterThan(15);
    for (const cp of zs.filter((c) => c !== 0x20)) {
      expect(nameCharsProblem(`Ja${String.fromCodePoint(cp)}son`), cp.toString(16)).toBe(NAME_SPACE_CHARS);
    }
    expect(nameCharsProblem("Ja son")).toBeNull();
    for (const cp of [0x1d159, 0x16fe4]) {
      expect(nameCharsProblem(`Ja${String.fromCodePoint(cp)}son`), cp.toString(16)).toBe(NAME_BLANK_CHARS);
      expect(nameKey(`Ja${String.fromCodePoint(cp)}son`), cp.toString(16)).toBe("ja son"); // a blank reads as a space
    }
  });
  // Repair 3, rule D (verifier finding 3): "@" in a person's name let "Kit @Dana" sit on Dana's mentions.
  it("refuses @ in any stored name, the full-width one too", () => {
    expect(nameCharsProblem("Kit @Dana")).toBe(NAME_AT);
    expect(nameCharsProblem("Kit ＠Dana")).toBe(NAME_AT);
    expect(nameCharsProblem("me@home")).toBe(NAME_AT);
  });
});

// Repair 3 (verifier finding 7): the body is lowercased as a whole, so "ΑΣ's" lowercases its sigma to σ (not final),
// while the name "ΑΣ" alone lowercased to "ας". Final sigma now folds to σ on both sides.
describe("nameKey and Greek final sigma", () => {
  it("folds ς to σ, so a name keys the same alone and inside a body", () => {
    expect(nameKey("ΑΣ")).toBe("ασ");
    expect(nameKey("ασ")).toBe(nameKey("ΑΣ"));
    expect(nameKey("@ΑΣ's car")).toBe("@ασ's car");
    expect(nameKey("Οδυσσεύς")).toBe("οδυσσεύσ"); // accents stay (NFKC composes, it doesn't strip)
  });
});

describe("agentNameProblem", () => {
  it("accepts 1-40 visible characters without @", () => {
    expect(agentNameProblem("Hal")).toBeNull();
    expect(agentNameProblem("x".repeat(40))).toBeNull();
    expect(agentNameProblem("\u{1F916}".repeat(40))).toBeNull(); // counted in characters, not UTF-16 units
  });
  it("refuses empty, too long, @ (full-width too) and invisible names", () => {
    expect(agentNameProblem("")).toMatch(/1-40/);
    expect(agentNameProblem("   ")).toMatch(/1-40/);
    expect(agentNameProblem("x".repeat(41))).toMatch(/1-40/);
    expect(agentNameProblem("me@home")).toMatch(/@/);
    expect(agentNameProblem("me＠home")).toMatch(/@/);
    expect(agentNameProblem("​")).toMatch(/visible/);
  });
  // A3 mentions by id (rule 5): typed "@name" text never reaches an agent, so an agent's name can't capture anyone's
  // mention and the closing-punctuation rule (repair 2) is gone. Control, direction and blank characters stay refused.
  it("accepts a name ending in punctuation, a quote or a bracket; refuses control, direction and blank characters", () => {
    for (const n of ["Jason,", "Jason:", "Jason.", "Jason!", "Jason?", "Jason;", "Jason ,", "Jason…", "Ren (bot)", "Ren [beta]",
      "Ren {x}", "Ren <x>", "Ren '", "Ren\"", "Ren ’", "Ren »", "Jason。", "Hal 9000", "Ren \u{1F319}", "Ren ❤️", "Zoë",
      "J.A.R.V.I.S", "Jason's", "Jason-", "C#", "R2-D2"]) {
      expect(agentNameProblem(n), JSON.stringify(n)).toBeNull();
    }
    expect(agentNameProblem("Jaㅤson")).toBe(NAME_BLANK_CHARS);
    expect(agentNameProblem("‮nosaJ")).toBe(NAME_BAD_CHARS);
    expect(agentNameProblem("Jason\nowned by Admin")).toBe(NAME_BAD_CHARS);
  });
});

describe("AGENT_KEY_PATTERN", () => {
  it("matches the key shape only", () => {
    const good = `cmn_0123456789ab_${"A".repeat(43)}`;
    expect(AGENT_KEY_PATTERN.test(good)).toBe(true);
    expect(AGENT_KEY_PATTERN.test(good + "A")).toBe(false);
    expect(AGENT_KEY_PATTERN.test(good.replace("cmn_", "cmx_"))).toBe(false);
    expect(AGENT_KEY_PATTERN.test(`cmn_0123456789AB_${"A".repeat(43)}`)).toBe(false); // prefix is lowercase hex
  });
  it("containsAgentKey finds the shape anywhere in a text, a zero-width character slipped in included", () => {
    const good = `cmn_0123456789ab_${"A".repeat(43)}`;
    expect(containsAgentKey(`my key is ${good}, enjoy`)).toBe(true);
    expect(containsAgentKey(`${good.slice(0, 20)}​${good.slice(20)}`)).toBe(true);
    expect(containsAgentKey("cmn_ is how keys start")).toBe(false);
    expect(containsAgentKey(good.slice(0, -1))).toBe(false);
  });
  // Repair 2 (verifier finding): a key split by one space or a line break slipped past the check.
  it("containsAgentKey finds a key with a space, a line break or a BOM inside it", () => {
    const good = `cmn_0123456789ab_${"Ab9-_".repeat(8)}xyz`;
    expect(good).toMatch(AGENT_KEY_PATTERN);
    for (const split of [" ", "\n", "\r\n", "  ", "\t", "﻿", " ​"]) {
      for (const at of [3, 10, 17, 30, 59]) {
        const text = `here: ${good.slice(0, at)}${split}${good.slice(at)} ok`;
        expect(containsAgentKey(text), JSON.stringify([split, at])).toBe(true);
      }
    }
    expect(containsAgentKey(`cmn_0123 4567 89ab_${"A".repeat(20)}\n${"A".repeat(23)}`)).toBe(true);
  });
  // Repair 3 (verifier finding 6): a key split by a backslash line continuation, or by a line break and a "> " quote
  // marker, slipped past the check.
  it("containsAgentKey finds a key split by backslash-newline or by a quoted line break", () => {
    const good = `cmn_0123456789ab_${"Ab9-_".repeat(8)}xyz`;
    for (const split of ["\\\n", "\\\r\n", "\n> ", "\n>", "\r\n> > ", "\n  > "]) {
      for (const at of [2, 10, 17, 30, 59]) {
        const text = `> here: ${good.slice(0, at)}${split}${good.slice(at)} ok`;
        expect(containsAgentKey(text), JSON.stringify([split, at])).toBe(true);
      }
    }
    expect(containsAgentKey("> quoting someone\n> about cmn_ keys\\\nand more")).toBe(false);
  });
  it("containsAgentKey: no false positives on ordinary text, hashes, ids and code", () => {
    const ordinary = [
      "cmn_ is how keys start, and the secret is 43 characters of base64url after the 12-digit hex prefix",
      "commit 0123456789abcdef0123456789abcdef01234567 fixed the door code bug",
      "uuid 7f3c2a10-0000-4000-8000-000000000000 and sha256 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "const cmn = require('x'); cmn_ready = true; // 0123456789ab_not_a_key",
      "a cmn_0123456789ab_ prefix alone, then a few words: hello there",
      `long text ${"lorem ipsum dolor sit amet ".repeat(40)}`,
      "the cmn _ abc def _ thing is spaced out on purpose",
    ];
    for (const t of ordinary) expect(containsAgentKey(t), t.slice(0, 40)).toBe(false);
  });
});

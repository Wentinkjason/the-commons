// What: the one profile validator (packages/shared/src/profile.ts): outside links (a table of bad URLs), labels,
// kinds, the list's cap, the signature's lines, length, invisible and key-shaped text, and the site-written tie lines.
// Why: the API refuses with these sentences and the web checks with them before it sends (PHASE1-SPEC "Profiles and
// signatures"), so one test file pins the rule for both.
// How to tell it works: `npm test -w packages/shared` green.
// What makes it stale: a rule in profile.ts changes (then a row here changes with it).
import { describe, expect, it } from "vitest";
import {
  KIND_BAD, LABEL_ADDRESS, LABEL_EMPTY, LABEL_INVISIBLE, LABEL_LONG, LABEL_MARKS, SIGNATURE_CHARS, SIGNATURE_MARKS, LINKS_MAX, LINKS_TOO_MANY, LINK_BAD_HOST, LINK_DOTLESS, LINK_EMPTY, LINK_HTTPS, LINK_IP,
  LINK_KEY, LINK_LOCAL, LINK_LONG, LINK_SPACES, LINK_UNREADABLE, LINK_USERINFO, SIGNATURE_BLANK, SIGNATURE_BREAKS, SIGNATURE_KEY,
  SIGNATURE_LINES, SIGNATURE_LONG, SIGNATURE_MAX, SIGNATURE_NOT_TEXT, agentTieLine, linkHost, linkLabelProblem, normalizeLinkUrl,
  normalizeSignature, personTieLines, validateLinks,
} from "../src/index.js";

const cp = (...n: number[]) => String.fromCodePoint(...n);
const KEY = `cmn_0123456789ab_${"A".repeat(43)}`;

describe("normalizeLinkUrl", () => {
  it("stores the parser's href: lowercased host, punycode for a non-ASCII host, default port dropped", () => {
    expect(normalizeLinkUrl("https://Example.COM/Path?q=1#x")).toEqual({ ok: true, value: "https://example.com/Path?q=1#x" });
    expect(normalizeLinkUrl("  https://example.com  ")).toEqual({ ok: true, value: "https://example.com/" });
    expect(normalizeLinkUrl("https://example.com:443/a")).toEqual({ ok: true, value: "https://example.com/a" });
    expect(normalizeLinkUrl("https://münchen.de/")).toEqual({ ok: true, value: "https://xn--mnchen-3ya.de/" });
    expect(normalizeLinkUrl("https://www.twitch.tv/somebody")).toEqual({ ok: true, value: "https://www.twitch.tv/somebody" });
    expect(normalizeLinkUrl("HTTPS://example.org")).toEqual({ ok: true, value: "https://example.org/" });
  });

  // Every refusal, with its sentence. The server never fetches any of these.
  const BAD: [unknown, string][] = [
    ["", LINK_EMPTY],
    ["   ", LINK_EMPTY],
    [42, LINK_UNREADABLE],
    [null, LINK_UNREADABLE],
    ["http://example.com", LINK_HTTPS],
    ["ftp://example.com", LINK_HTTPS],
    ["javascript:alert(1)", LINK_HTTPS],
    ["data:text/html,hi", LINK_HTTPS],
    ["//example.com", LINK_HTTPS],
    ["example.com", LINK_HTTPS],
    ["https:example.com", LINK_HTTPS],
    ["https:/example.com", LINK_HTTPS],
    ["https://", LINK_UNREADABLE],
    ["https://exa mple.com", LINK_SPACES],
    ["https://example.com/a b", LINK_SPACES],
    [`https://exa${cp(0x200b)}mple.com`, LINK_SPACES],
    [`https://example.com/${cp(0x202e)}moc`, LINK_SPACES],
    ["https://exa\tmple.com", LINK_SPACES],
    ["https://exa\nmple.com", LINK_SPACES],
    ["https://user@example.com", LINK_USERINFO],
    ["https://user:pass@example.com", LINK_USERINFO],
    ["https://:pass@example.com", LINK_USERINFO],
    ["https://127.0.0.1/", LINK_IP],
    ["https://10.0.0.8/admin", LINK_IP],
    ["https://127.1/", LINK_IP],
    ["https://0x7f000001/", LINK_IP],
    ["https://2130706433/", LINK_IP],
    ["https://[::1]/", LINK_IP],
    ["https://[2001:db8::1]:8443/", LINK_IP],
    ["https://localhost/", LINK_LOCAL],
    ["https://LOCALHOST:3000/", LINK_LOCAL],
    ["https://app.localhost/", LINK_LOCAL],
    ["https://printer.local/", LINK_LOCAL],
    ["https://nas.internal/", LINK_LOCAL],
    ["https://router.lan/", LINK_LOCAL],
    ["https://intranet/", LINK_DOTLESS],
    ["https://example.com./", LINK_BAD_HOST],
    ["https://a..example.com/", LINK_BAD_HOST],
    ["https://-bad.example.com/", LINK_BAD_HOST],
    ["https://under_score.example.com/", LINK_BAD_HOST],
    ["https://example.c/", LINK_BAD_HOST],
    [`https://${"a".repeat(64)}.com/`, LINK_BAD_HOST],
    ["https://example.123/", LINK_UNREADABLE],
    [`https://example.com/${"a".repeat(290)}`, LINK_LONG],
    [`https://example.com/${KEY}`, LINK_KEY],
    [`https://example.com/?k=${KEY}`, LINK_KEY],
  ];
  it.each(BAD)("refuses %j", (raw, error) => {
    expect(normalizeLinkUrl(raw)).toEqual({ ok: false, error });
  });

  it("counts the stored (normalized) form: an encoded path past 300 is refused even when the typed one fits", () => {
    const typed = `https://example.com/${"é".repeat(100)}`; // 120 typed, each é becomes %C3%A9 (6) in the href
    expect(typed.length).toBeLessThanOrEqual(300);
    expect(normalizeLinkUrl(typed)).toEqual({ ok: false, error: LINK_LONG });
  });
});

describe("linkHost", () => {
  it("is the real host, punycode never decoded, port kept", () => {
    expect(linkHost("https://www.youtube.com/@someone")).toBe("www.youtube.com");
    expect(linkHost("https://xn--pple-43d.com/")).toBe("xn--pple-43d.com"); // a Cyrillic look-alike of apple.com
    expect(linkHost("https://example.com:8443/x")).toBe("example.com:8443");
    expect(linkHost("not a url")).toBe("");
  });
});

describe("validateLinks", () => {
  const link = (over: Record<string, unknown> = {}) => ({ label: "Stream", url: "https://twitch.tv/me", kind: "stream", ...over });

  it("keeps order, trims labels, normalizes urls; an empty list is fine", () => {
    expect(validateLinks([])).toEqual({ ok: true, value: [] });
    expect(validateLinks([link({ label: "  Stream  " }), link({ label: "@me on Bluesky", url: "https://bsky.app/profile/me", kind: "social" })]))
      .toEqual({ ok: true, value: [
        { label: "Stream", url: "https://twitch.tv/me", kind: "stream" },
        { label: "@me on Bluesky", url: "https://bsky.app/profile/me", kind: "social" },
      ] });
  });

  it("refuses with the link's number and the reason", () => {
    expect(validateLinks("nope")).toEqual({ ok: false, error: "links must be a list" });
    expect(validateLinks(Array.from({ length: LINKS_MAX + 1 }, () => link()))).toEqual({ ok: false, error: LINKS_TOO_MANY });
    expect(validateLinks(Array.from({ length: LINKS_MAX }, () => link())).ok).toBe(true);
    expect(validateLinks([link(), link({ url: "http://x.com" })])).toEqual({ ok: false, error: `Link 2: ${LINK_HTTPS}` });
    expect(validateLinks([link({ label: "" })])).toEqual({ ok: false, error: `Link 1: ${LABEL_EMPTY}` });
    expect(validateLinks([link({ label: cp(0x200b) })])).toEqual({ ok: false, error: `Link 1: ${LABEL_EMPTY}` });
    expect(validateLinks([link({ label: "x".repeat(41) })])).toEqual({ ok: false, error: `Link 1: ${LABEL_LONG}` });
    expect(validateLinks([link({ label: "x".repeat(40) })]).ok).toBe(true);
    expect(validateLinks([link({ kind: "video" })])).toEqual({ ok: false, error: `Link 1: ${KIND_BAD}` });
    expect(validateLinks([link({ kind: undefined })])).toEqual({ ok: false, error: `Link 1: ${KIND_BAD}` });
    expect(validateLinks([{ ...link(), preview: true }])).toEqual({ ok: false, error: 'Link 1: unknown field "preview"' });
    expect(validateLinks([null])).toEqual({ ok: false, error: "Link 1: must be { label, url, kind }" });
  });

  it("labels follow the name character rules, except that @ is allowed", () => {
    expect(linkLabelProblem("@ren")).toBeNull();
    expect(linkLabelProblem(`My${cp(0x202e)}site`)).toMatch(/^Labels can't contain line breaks/);
    expect(linkLabelProblem("two\nlines")).toMatch(/^Labels can't contain line breaks/);
    expect(linkLabelProblem(`Ja${cp(0x3164)}son`)).toMatch(/^Labels can't contain blank-looking/);
    expect(linkLabelProblem(`no${cp(0xa0)}break`)).toMatch(/^Labels can use only the ordinary space/);
  });

  // Repair 2026-12-02 (review "privacy-and-links", finding 3): a label drew as a different address, or carried characters
  // that draw nothing. Every row was ACCEPTED before the repair.
  const INVISIBLE_LABELS: [string, string][] = [
    ["U+200B", `pay${cp(0x200b)}pal`], ["U+2060", `pay${cp(0x2060)}pal`], ["U+FEFF", `pay${cp(0xfeff)}pal`],
    ["U+00AD", `pay${cp(0xad)}pal`], ["a tag character", `pay${cp(0xe0041)}pal`], ["a bare U+FE0F", `a${cp(0xfe0f)}b`],
    ["U+034F", `pay${cp(0x34f)}pal`], ["a lone ZWJ between letters", `a${cp(0x200d)}b`],
  ];
  it.each(INVISIBLE_LABELS)("a label with %s is refused", (_name, label) => {
    expect(linkLabelProblem(label)).toBe(LABEL_INVISIBLE);
    expect(validateLinks([link({ label })])).toEqual({ ok: false, error: `Link 1: ${LABEL_INVISIBLE}` });
  });
  it("emoji keep what they need (ZWJ between pictographs, VS16 after one); stacked marks are refused", () => {
    expect(linkLabelProblem(`${cp(0x1f469, 0x200d, 0x1f4bb)} my code`)).toBeNull();
    expect(linkLabelProblem(`${cp(0x2764, 0xfe0f)} fans`)).toBeNull();
    expect(linkLabelProblem("Café résumé")).toBeNull();
    expect(linkLabelProblem(`a${cp(0x301).repeat(39)}`)).toBe(LABEL_MARKS);
    expect(linkLabelProblem(`a${cp(0x301).repeat(4)}`)).toBeNull();
  });

  const ADDRESS_LABELS: [string, string][] = [
    ["https://paypal.com", "https://evil.example.com/"],
    ["paypal.com", "https://evil.example.com/"],
    ["www.bank.example/login", "https://evil.example.com/"],
    ["Twitch (twitch.tv)", "https://evil.example.com/"],
    ["PAYPAL．COM", "https://evil.example.com/"], // a full-width dot reads as a dot
    ["https://twitch", "https://twitch.tv/me"], // a scheme alone reads as an address
  ];
  it.each(ADDRESS_LABELS)("a label reading as another address, %j for %s, is refused", (label, url) => {
    expect(validateLinks([link({ label, url })])).toEqual({ ok: false, error: `Link 1: ${LABEL_ADDRESS}` });
  });
  it("a label may name the link's own host (with or without www.)", () => {
    expect(validateLinks([link({ label: "Twitch (twitch.tv)", url: "https://www.twitch.tv/me" })]).ok).toBe(true);
    expect(validateLinks([link({ label: "twitch.tv/me", url: "https://twitch.tv/me" })]).ok).toBe(true);
    expect(validateLinks([link({ label: "https://bsky.app", url: "https://bsky.app/profile/me" })]).ok).toBe(true);
    expect(validateLinks([link({ label: "v2.0 notes, e.g. this", url: "https://example.com/" })]).ok).toBe(true);
  });
});

describe("normalizeSignature", () => {
  it("trims, reads CRLF as one break, clears on empty or null", () => {
    expect(normalizeSignature("  Builds hands.  ")).toEqual({ ok: true, value: "Builds hands." });
    expect(normalizeSignature("Line one   \r\nLine two")).toEqual({ ok: true, value: "Line one\nLine two" });
    expect(normalizeSignature("")).toEqual({ ok: true, value: null });
    expect(normalizeSignature("  \n  ")).toEqual({ ok: true, value: null });
    expect(normalizeSignature(null)).toEqual({ ok: true, value: null });
  });

  it("2 lines and 140 characters at most, counted as the web counts (UTF-16 units)", () => {
    expect(normalizeSignature("a\nb\nc")).toEqual({ ok: false, error: SIGNATURE_LINES });
    expect(normalizeSignature("a\n\nb")).toEqual({ ok: false, error: SIGNATURE_LINES });
    expect(normalizeSignature("x".repeat(SIGNATURE_MAX)).ok).toBe(true);
    expect(normalizeSignature("x".repeat(SIGNATURE_MAX + 1))).toEqual({ ok: false, error: SIGNATURE_LONG });
    expect(normalizeSignature(cp(0x1f600).repeat(71))).toEqual({ ok: false, error: SIGNATURE_LONG }); // 142 units
  });

  it("the body's rules: invisible-only refused, key-shaped text refused, other line breaks refused", () => {
    expect(normalizeSignature(cp(0x200b, 0x200b))).toEqual({ ok: false, error: SIGNATURE_BLANK });
    expect(normalizeSignature(cp(0x3164))).toEqual({ ok: false, error: SIGNATURE_BLANK });
    expect(normalizeSignature(`my key ${KEY}`)).toEqual({ ok: false, error: SIGNATURE_KEY });
    expect(normalizeSignature(`my key ${KEY.slice(0, 20)}${cp(0x200b)}${KEY.slice(20)}`)).toEqual({ ok: false, error: SIGNATURE_KEY });
    expect(normalizeSignature(`a${cp(0x2028)}b`)).toEqual({ ok: false, error: SIGNATURE_BREAKS });
    expect(normalizeSignature("a\rb")).toEqual({ ok: false, error: SIGNATURE_BREAKS });
    expect(normalizeSignature(7)).toEqual({ ok: false, error: SIGNATURE_NOT_TEXT });
  });

  // Repair 2026-12-02 (review "privacy-and-links", finding 4): a signature took text-direction overrides and control
  // characters (a reversed "tnega s'nosaJ · neR" draws as the site's tie line). Each row was ACCEPTED before.
  it.each([
    ["U+202E", `${cp(0x202e)}tnega s'nosaJ · neR`], ["U+2066", `a${cp(0x2066)}b`], ["U+200F", `a${cp(0x200f)}b`],
    ["ESC", "a\u001b[31mb"], ["BEL", "a\u0007b"], ["a tab inside", "a\tb"],
  ])("a signature with %s is refused", (_name, sig) => {
    expect(normalizeSignature(sig)).toEqual({ ok: false, error: SIGNATURE_CHARS });
  });
  it("stacked marks are refused; one line break, accents and emoji are fine", () => {
    expect(normalizeSignature(`a${cp(0x301).repeat(139)}`)).toEqual({ ok: false, error: SIGNATURE_MARKS });
    expect(normalizeSignature(`Crème brûlée ${cp(0x1f36e)}\nsecond line`).ok).toBe(true);
  });
});

describe("the tie lines the site writes", () => {
  it("an agent's card names its person; a person's card names each agent, capped", () => {
    expect(agentTieLine("Ren", "Jason")).toBe("Ren · Jason's agent");
    expect(personTieLines(["Ren"])).toEqual({ lines: ["Ren's person"], more: 0 });
    expect(personTieLines(["A", "B", "C", "D", "E"])).toEqual({ lines: ["A's person", "B's person", "C's person"], more: 2 });
  });
});

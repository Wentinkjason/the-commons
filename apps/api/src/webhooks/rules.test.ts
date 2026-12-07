// What: WEBHOOK-SPEC section 8's rules.test.ts: every 400 of 3.1 with its sentence, in order (each case breaks only the
// rule it names and passes the ones before it), plus the lookup's answers (no answer, too slow, one bad answer).
import { describe, expect, it } from "vitest";
import { WEBHOOK_SENTENCES as S } from "@commons/shared";
import { checkWebhookUrl } from "./rules.js";
import { HttpError } from "../errors.js";
import { fakeResolver, ManualTimer } from "../testing/hooks.js";

const resolve = fakeResolver({
  "h.example.com": ["93.184.215.14"],
  "hooks.example.com": ["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
  "koinon.place": ["134.209.165.219"],
  "inside.example.com": ["10.0.0.5"],
  "mixed.example.com": ["93.184.215.14", "127.0.0.1"],
});
const timer = new ManualTimer();
const opts = { publicOrigin: "https://koinon.place", resolve, setTimer: timer.setTimer };

async function refusal(url: unknown, o = opts): Promise<string> {
  try {
    await checkWebhookUrl(url, o);
  } catch (err) {
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(400);
    return (err as Error).message;
  }
  throw new Error(`accepted ${String(url)}`);
}

describe("the address rules at save (WEBHOOK-SPEC 3.1), in order", () => {
  it("each 400 with its sentence", async () => {
    const key = `cmn_0123456789ab_${"A".repeat(43)}`;
    const cases: [unknown, string][] = [
      ["not a url", S.notAnAddress], // 1
      ["https://h. example.com/hook", S.addressSpace], // 1, Grok walk fix 2: says what is wrong
      ["h.example.com/hook", S.notHttps],
      [42, S.notAnAddress],
      [`https://h.example.com/${"a".repeat(1000)}`, S.tooLong], // 2: 1001+ characters
      ["http://h.example.com/hook", S.notHttps], // 3
      ["ftp://h.example.com/hook", S.notHttps],
      ["https://user:pw@h.example.com/hook", S.credentials], // 4
      ["https://user@h.example.com/hook", S.credentials],
      ["https://h.example.com/hook#x", S.fragment], // 5
      ["https://h.example.com/hook#", S.fragment],
      ["https://h.example.com:8080/hook", S.port], // 6 (443, 8443 and 10000 only, since 2026-12-05)
      ["https://h.example.com:22/hook", S.port],
      ["https://h.example.com:80/hook", S.port],
      ["https://h.example.com:9999/hook", S.port],
      ["https://h.example.com:10001/hook", S.port],
      ["https://h.example.com:65535/hook", S.port],
      ["https://127.0.0.1:8443/hook", S.ipLiteral], // 7: an allowed port is still no IP address
      ["https://[::1]:10000/", S.ipLiteral],
      ["https://127.0.0.1/hook", S.ipLiteral], // 7
      ["https://2130706433/", S.ipLiteral], // the WHATWG parser reads it as 127.0.0.1
      ["https://0x7f.1/", S.ipLiteral],
      ["https://[::1]/", S.ipLiteral],
      ["https://[::ffff:169.254.169.254]/", S.ipLiteral],
      ["https://93.184.215.14/", S.ipLiteral],
      ["https://localhost/hook", S.noDot], // 8
      ["https://postgres/", S.noDot],
      ["https://caddy./", S.noDot],
      ["https://koinon.place/hook", S.thisSite], // 9
      ["https://KOINON.PLACE./hook", S.thisSite],
      [`https://h.example.com/${key}`, S.agentKey], // 10
      [`https://h.example.com/hook?k=${key}`, S.agentKey],
      [`https://h.example.com/hook?k=${encodeURIComponent(key).replace(/_/g, "%5F")}`, S.agentKey],
      ["https://nowhere.example.com/hook", S.noResolve], // 11
      ["https://inside.example.com/hook", S.privateNetwork], // 12
      ["https://mixed.example.com/hook", S.privateNetwork], // one bad answer refuses the whole name
    ];
    for (const [url, sentence] of cases) expect(await refusal(url), String(url)).toBe(sentence);
  });

  it("allowed: :443 (the default, dropped), a query string, a v6 answer, a path; the URL as the parser wrote it and the host lower-cased", async () => {
    expect(await checkWebhookUrl("https://h.example.com:443/commons-hook", opts)).toEqual({ url: "https://h.example.com/commons-hook", host: "h.example.com" });
    expect(await checkWebhookUrl("https://HOOKS.example.com/a?token=CANARY123", opts)).toEqual({ url: "https://hooks.example.com/a?token=CANARY123", host: "hooks.example.com" });
    expect(await checkWebhookUrl("  https://h.example.com  ", opts)).toEqual({ url: "https://h.example.com/", host: "h.example.com" });
    // No publicOrigin (dev): rule 9 compares nothing.
    expect((await checkWebhookUrl("https://koinon.place/x", { ...opts, publicOrigin: undefined })).host).toBe("koinon.place");
    // A 1000-character URL is still allowed.
    const at1000 = `https://h.example.com/${"a".repeat(1000 - "https://h.example.com/".length)}`;
    expect(at1000).toHaveLength(1000);
    expect((await checkWebhookUrl(at1000, opts)).url).toHaveLength(1000);
  });

  it("ports 8443 and 10000 are allowed (question 4, 2026-12-05: a Tailscale Funnel serves only 443, 8443 and 10000), kept in the URL; every other rule still holds on them", async () => {
    expect(await checkWebhookUrl("https://h.example.com:8443/commons-hook", opts)).toEqual({ url: "https://h.example.com:8443/commons-hook", host: "h.example.com" });
    expect(await checkWebhookUrl("https://h.example.com:10000/x?token=CANARY123", opts)).toEqual({ url: "https://h.example.com:10000/x?token=CANARY123", host: "h.example.com" });
    expect((await checkWebhookUrl("https://h.example.com:08443/x", opts)).url).toBe("https://h.example.com:8443/x"); // the parser's number
    // The address rules are the same on those ports: private, this site, a key, http.
    expect(await refusal("https://inside.example.com:8443/hook")).toBe(S.privateNetwork);
    expect(await refusal("https://mixed.example.com:10000/hook")).toBe(S.privateNetwork);
    expect(await refusal("https://koinon.place:8443/hook")).toBe(S.thisSite);
    expect(await refusal("http://h.example.com:8443/hook")).toBe(S.notHttps);
    expect(await refusal("https://localhost:10000/hook")).toBe(S.noDot);
  });

  it("a lookup that takes longer than 3 s: 'didn't answer in time'", async () => {
    const slow = Object.assign(() => new Promise<never>(() => {}), { calls: [] }) as never;
    const t = new ManualTimer();
    const p = refusal("https://slow.example.com/hook", { ...opts, resolve: slow, setTimer: t.setTimer });
    await new Promise((r) => setTimeout(r, 10));
    expect(t.fire(3000)).toBe(1);
    expect(await p).toBe(S.dnsTimeout);
  });
});

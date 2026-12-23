// What: the My agents page's logic (agents-state.ts): field rules in the API's words, the allowed-addresses check
// against Node's own isIP (what the API uses), the key shown once and withheld from errors, the command lines never
// carrying a key, the edit diff, the /mcp probe rule.
// Why: PHASE2-SPEC A7a: "validated as the API validates them" and "the key shown ONCE ... never in ... an error message".
// How to tell it works: `npm test -w apps/web`. Stale when: apps/api/src/agents/cidr.ts or service.ts change their
// rules (then agents-state.ts and this file together).
// Repair 2026-12-02: one key at a time (KeySlot), errors when no answer came, the PowerShell set, the insecure-origin
// flag and the /mcp probe ignoring 5xx and 429.
// WEBHOOK-SPEC W2 (2026-12-04): the webhook secret's once-only rule in the same slot (one box at a time, key or secret).
import { isIP } from "node:net";
import { AGENT_KEY_ANYWHERE, type AgentView } from "@commons/shared";
import { describe, expect, it } from "vitest";
import { ApiRequestError } from "../api/errors";
import {
  NO_KEY, actionErrorText, addressNote, beginKey, capsLine, commandLines, createBody, dangerText, defaultShell, drawnSprite, editPatch, endKey,
  endSecret, fieldErrors, forgetKey, forgetSecret, insecureOrigin, ipFamily, ipInList, keyBlocked, lastUsedLine, mcpAnswered, normalizeCidrs,
  parseCidrText, publicOrigin, safeErrorText, shownKey, type ShownSecret,
  KEY_LIFETIME_CHOICES, KEY_LIFETIME_HINT, keyEndLine, keyExpiringLine, lifetimeBody,
} from "./agents-state";

const KEY = "cmn_0123456789ab_" + "A".repeat(20) + "-_" + "b".repeat(21);

const agent = (over: Partial<AgentView> = {}): AgentView => ({
  id: "a1", name: "Ren", status: "active", allowedCidrs: [], hasKey: true, createdAt: "2026-12-01T00:00:00.000Z", ...over,
});

describe("field rules", () => {
  it("name: the shared agentNameProblem sentences; model label and description: the API's limits by code point", () => {
    expect(fieldErrors({ name: "", modelLabel: "", description: "" }).name).toBe("Agent names are 1-40 characters");
    expect(fieldErrors({ name: "a".repeat(41), modelLabel: "", description: "" }).name).toBe("Agent names are 1-40 characters");
    expect(fieldErrors({ name: "Ren@home", modelLabel: "", description: "" }).name).toBe("Agent names can't contain @");
    expect(fieldErrors({ name: "Ren", modelLabel: "", description: "" })).toEqual({});
    expect(fieldErrors({ name: "Ren", modelLabel: "m".repeat(61), description: "" }).modelLabel).toBe("Model labels max out at 60 characters");
    // 60 emoji are 120 UTF-16 units but 60 characters to the API: allowed.
    expect(fieldErrors({ name: "Ren", modelLabel: "🤖".repeat(60), description: "" })).toEqual({});
    expect(fieldErrors({ name: "Ren", modelLabel: "", description: "d".repeat(501) }).description).toBe("Descriptions max out at 500 characters");
  });

  it("create body leaves empty optionals out and trims", () => {
    expect(createBody({ name: " Ren ", modelLabel: " ", description: "" }, null)).toEqual({ name: "Ren" });
    const avatar = { kind: "sprite" as const, rows: ["r"] };
    expect(createBody({ name: "Ren", modelLabel: " Opus ", description: "d" }, avatar)).toEqual({ name: "Ren", avatar, modelLabel: "Opus", description: "d" });
  });

  it("edit sends only what changed; cleared text is null; unchanged is {}", () => {
    const a = agent({ modelLabel: "Opus", description: "old", allowedCidrs: ["10.0.0.0/8"] });
    expect(editPatch(a, { name: "Ren", modelLabel: "Opus", description: "old" }, null, ["10.0.0.0/8"])).toEqual({});
    expect(editPatch(a, { name: "Ren 2", modelLabel: "", description: "old" }, null, [])).toEqual({ name: "Ren 2", modelLabel: null, allowedCidrs: [] });
    const sprite = { kind: "sprite" as const, rows: ["r"] };
    expect(editPatch(a, { name: "Ren", modelLabel: "Opus", description: "old" }, sprite, ["10.0.0.0/8"])).toEqual({ avatar: sprite });
    expect(editPatch(agent({ avatar: sprite }), { name: "Ren", modelLabel: "", description: "" }, null, [])).toEqual({ avatar: null });
  });

  // Agent review (2026-12-04): Scout's sprite was all blank pixels. One with nothing drawn is sent as no sprite, so the
  // agent shows the house robot; a blank one already stored goes with the next save.
  it("a sprite with no visible pixel is saved as none", () => {
    const blank = { kind: "sprite" as const, rows: Array.from({ length: 16 }, () => ".".repeat(16)) };
    const unknownOnly = { kind: "sprite" as const, rows: ["xqz.", "...."] }; // no palette key: Sprite.tsx draws nothing
    expect(drawnSprite(blank)).toBeNull();
    expect(drawnSprite(unknownOnly)).toBeNull();
    expect(createBody({ name: "Scout", modelLabel: "", description: "" }, blank)).toEqual({ name: "Scout" });
    expect(editPatch(agent({ name: "Scout" }), { name: "Scout", modelLabel: "", description: "" }, blank, [])).toEqual({});
    expect(editPatch(agent({ name: "Scout", avatar: blank }), { name: "Scout", modelLabel: "", description: "" }, blank, [])).toEqual({ avatar: null });
    const one = { kind: "sprite" as const, rows: [".......h........"] };
    expect(drawnSprite(one)).toBe(one);
    expect(createBody({ name: "Scout", modelLabel: "", description: "" }, one)).toEqual({ name: "Scout", avatar: one });
  });
});

describe("allowed addresses, as the API checks them", () => {
  // A corpus of near-misses and real addresses; ipFamily must agree with node:net isIP (the API's check) on each.
  const corpus = [
    "1.2.3.4", "0.0.0.0", "255.255.255.255", "256.1.1.1", "01.2.3.4", "1.2.3", "1.2.3.4.5", "1.2.3.-4", " 1.2.3.4", "1.2.3.4 ",
    "::", "::1", "1::", "2001:db8::", "2001:db8::1", "2001:0db8:0000:0000:0000:ff00:0042:8329", "::ffff:1.2.3.4", "::ffff:01.2.3.4",
    "fe80::1%eth0", "fe80::1%", "1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7::", "1::2::3", ":::", "12345::", "g::1",
    "1:2:3:4:5:6:1.2.3.4", "1:2:3:4:5::1.2.3.4", "::1.2.3.4", "1.2.3.4::", "localhost", "", "abc", "100.64.0.0", "::ffff:100.64.0.7",
    "2001:db8:85a3::8a2e:370:7334", "FE80::ABCD", "1:2:3:4:5:6:7", "::2:3:4:5:6:7:8", "1:2:3:4:5:6::8",
  ];
  it("ipFamily agrees with node:net isIP on every corpus entry", () => {
    for (const s of corpus) expect([s, ipFamily(s)]).toEqual([s, isIP(s)]);
  });

  it("ipFamily agrees with node:net isIP on 3000 random strings from address characters", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const alphabet = "0123456789abcdef:.%";
    for (let i = 0; i < 3000; i++) {
      const len = 1 + Math.floor(rnd() * 18);
      let s = "";
      for (let j = 0; j < len; j++) s += alphabet[Math.floor(rnd() * alphabet.length)];
      expect([s, ipFamily(s)]).toEqual([s, isIP(s)]);
    }
  });

  it("normalizeCidrs: the API's results and sentences", () => {
    expect(normalizeCidrs(["10.0.0.0/8", " 192.168.1.5 ", "2001:DB8::/32", "10.0.0.0/08", "10.0.0.0/8"])).toEqual({
      ok: true, list: ["10.0.0.0/8", "192.168.1.5", "2001:db8::/32"],
    });
    expect(normalizeCidrs(["10.0.0.0/33"])).toEqual({ ok: false, error: "Not an address or CIDR: 10.0.0.0/33" });
    expect(normalizeCidrs(["::/129"])).toEqual({ ok: false, error: "Not an address or CIDR: ::/129" });
    expect(normalizeCidrs(["::/128"])).toEqual({ ok: true, list: ["::/128"] });
    expect(normalizeCidrs(["1.2.3.4/8/9"])).toEqual({ ok: false, error: "Not an address or CIDR: 1.2.3.4/8/9" });
    expect(normalizeCidrs(["1.2.3.4/"])).toEqual({ ok: false, error: "Not an address or CIDR: 1.2.3.4/" });
    expect(normalizeCidrs(Array.from({ length: 21 }, (_, i) => `10.0.0.${i}`))).toEqual({ ok: false, error: "At most 20 allowed addresses" });
  });

  it("the text box splits on lines, commas and spaces; empty is anywhere", () => {
    expect(parseCidrText("")).toEqual({ ok: true, list: [] });
    expect(parseCidrText("10.0.0.1\n\n  10.0.0.2, 10.0.0.3 ")).toEqual({ ok: true, list: ["10.0.0.1", "10.0.0.2", "10.0.0.3"] });
    expect(parseCidrText("10.0.0.1\nnope")).toEqual({ ok: false, error: "Not an address or CIDR: nope" });
  });
});

describe("the key, once", () => {
  it("shownKey carries the key for its box and nothing else does", () => {
    const s = shownKey({ agent: agent(), key: KEY }, "created");
    expect(s).toEqual({ agentId: "a1", agentName: "Ren", key: KEY, why: "created" });
  });

  it("an error that somehow carries a key never shows it", () => {
    expect(AGENT_KEY_ANYWHERE.test(KEY)).toBe(true);
    const text = safeErrorText(new Error(`bad thing near ${KEY} here`), "x");
    expect(text).toBe("bad thing near [key withheld] here");
    expect(text).not.toContain(KEY.slice(17));
    expect(safeErrorText("not an error", "Couldn't save.")).toBe("Couldn't save.");
    expect(safeErrorText(new Error("You can have 5 agents; delete one first"), "x")).toBe("You can have 5 agents; delete one first");
  });

  it("a taken name says what to do (refusals ticket 2026-12-05)", () => {
    expect(safeErrorText(new ApiRequestError(409, "That name is taken"), "x"))
      .toBe("That name is taken. Pick another: every person and agent here has a name of their own.");
  });
});

describe("one key at a time (repair 2026-12-02)", () => {
  const k1 = shownKey({ agent: agent(), key: KEY }, "rotated");
  const k2 = shownKey({ agent: agent({ id: "a2", name: "Shed Bot" }), key: KEY.replace("A", "C") }, "created");

  it("a create or rotate may start only with no key shown and none on its way", () => {
    expect(keyBlocked(NO_KEY)).toBeNull();
    const started = beginKey(NO_KEY);
    expect(started).toEqual({ shown: null, pending: true });
    // A second request while the first is in flight (CREATE in an open form, a second rotate confirm): refused.
    expect(beginKey(started!)).toBeNull();
    expect(keyBlocked(started!)).toBe("Wait: another key is on its way.");
    const showing = endKey(started!, k1);
    expect(showing).toEqual({ shown: k1, pending: false });
    // The verifier's scenario: a key on screen, then CREATE in a form opened earlier, or a second rotate confirm.
    expect(beginKey(showing)).toBeNull();
    expect(keyBlocked(showing)).toBe("Close the key box first.");
  });

  it("an answer never replaces a key on screen; a failure frees the slot", () => {
    const showing = endKey(beginKey(NO_KEY)!, k1);
    expect(endKey(showing, k2)).toBe(showing);
    expect(endKey(beginKey(NO_KEY)!, null)).toEqual(NO_KEY);
  });
});

describe("the webhook secret, once (WEBHOOK-SPEC W2: A7a's key-box rules, one box at a time)", () => {
  const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
  const s1: ShownSecret = { agentId: "a1", agentName: "Juno", secret: SECRET, why: "set" };
  const s2: ShownSecret = { agentId: "a2", agentName: "Scout", secret: SECRET.replace("B", "C"), why: "rotated" };
  const k1 = shownKey({ agent: agent(), key: KEY }, "rotated");

  it("a save or rotate starts only with no box shown and nothing on its way, and says what it waits for", () => {
    const started = beginKey(NO_KEY, "secret");
    expect(started).toEqual({ shown: null, pending: true, waiting: "secret" });
    expect(keyBlocked(started!)).toBe("Wait: a webhook secret is on its way.");
    expect(beginKey(started!, "secret")).toBeNull(); // a second SAVE or ROTATE SECRET
    expect(beginKey(started!)).toBeNull(); // a key create or rotate meanwhile
    const showing = endSecret(started!, s1);
    expect(showing).toEqual({ shown: null, pending: false, secret: s1 });
    expect(keyBlocked(showing)).toBe("Close the secret box first.");
    expect(beginKey(showing)).toBeNull();
    expect(beginKey(showing, "secret")).toBeNull();
  });

  it("one box at a time: a secret never replaces a key on screen, a key never replaces a secret, nor a secret another", () => {
    const keyShown = endKey(beginKey(NO_KEY)!, k1);
    expect(endSecret(keyShown, s1)).toBe(keyShown);
    const secretShown = endSecret(beginKey(NO_KEY, "secret")!, s1);
    expect(endKey(secretShown, k1)).toBe(secretShown);
    expect(endSecret(secretShown, s2)).toBe(secretShown);
  });

  it("no secret in the answer (a failure, or a changed address the agent already had): the slot is free again", () => {
    expect(endSecret(beginKey(NO_KEY, "secret")!, null)).toEqual(NO_KEY);
  });

  it("CLEAR or a delete closes that agent's secret box only; a revoke (forgetKey) leaves it (the secret still works)", () => {
    const shown = endSecret(beginKey(NO_KEY, "secret")!, s1);
    expect(forgetSecret(shown, "a1")).toEqual(NO_KEY);
    expect(forgetSecret(shown, "a2")).toBe(shown);
    expect(forgetKey(shown, "a1")).toBe(shown);
    const keyShown = endKey(beginKey(NO_KEY)!, k1);
    expect(forgetSecret(keyShown, k1.agentId)).toBe(keyShown);
  });
});

describe("errors after a request that may have gone through (repair 2026-12-02)", () => {
  it("an HTTP answer is the API's sentence; no answer says it may have happened", () => {
    expect(actionErrorText("rotate", new ApiRequestError(409, "x", "Not now"))).toBe("Not now");
    const lost = new TypeError("Failed to fetch");
    expect(actionErrorText("rotate", lost)).toMatch(/may have gone through.*old key no longer works.*rotate again/);
    expect(actionErrorText("create", lost)).toMatch(/may have been made anyway/);
    expect(actionErrorText("revoke", lost)).toMatch(/may have been revoked/);
    expect(actionErrorText("delete", lost)).toMatch(/may have been deleted/);
    expect(actionErrorText("rotate", new ApiRequestError(500, "x", `oops ${KEY}`))).toBe("oops [key withheld]");
  });
});

describe("command lines", () => {
  it("read the key from $COMMONS_AGENT_KEY at the public origin; never a key", () => {
    const l = commandLines("https://commons.example");
    expect(l.setKey).toBe("read -rs COMMONS_AGENT_KEY && export COMMONS_AGENT_KEY");
    expect(l.curl).toBe('curl -sS -H "Authorization: Bearer $COMMONS_AGENT_KEY" https://commons.example/api/v1/agents/me');
    expect(l.mcp).toBe('claude mcp add --transport http commons https://commons.example/mcp --header "Authorization: Bearer $COMMONS_AGENT_KEY"');
    for (const line of Object.values(l)) expect(AGENT_KEY_ANYWHERE.test(line)).toBe(false);
  });

  it("PowerShell set: $env:, no echo, curl.exe (5.1's curl is Invoke-WebRequest); never a key", () => {
    const l = commandLines("https://commons.example", "powershell");
    expect(l.setKey).toBe("$env:COMMONS_AGENT_KEY = [Net.NetworkCredential]::new('', (Read-Host -AsSecureString 'Agent key')).Password");
    expect(l.curl).toBe('curl.exe -sS -H "Authorization: Bearer $env:COMMONS_AGENT_KEY" https://commons.example/api/v1/agents/me');
    expect(l.mcp).toBe('claude mcp add --transport http commons https://commons.example/mcp --header "Authorization: Bearer $env:COMMONS_AGENT_KEY"');
    for (const line of Object.values(l)) {
      expect(AGENT_KEY_ANYWHERE.test(line)).toBe(false);
      expect(line).not.toMatch(/\$COMMONS_AGENT_KEY/); // the POSIX form is an unset PowerShell variable: "Bearer "
      expect(line).not.toMatch(/^read |&&/);
    }
  });

  it("the shell offered first: PowerShell on Windows, bash/zsh elsewhere", () => {
    expect(defaultShell("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131")).toBe("powershell");
    expect(defaultShell("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15")).toBe("posix");
    expect(defaultShell("Mozilla/5.0 (X11; Linux x86_64)")).toBe("posix");
  });

  it("an origin is insecure when it is plain HTTP to another machine (lines withheld)", () => {
    expect(insecureOrigin("https://commons.example")).toBe(false);
    expect(insecureOrigin("http://127.0.0.1:5180")).toBe(false);
    expect(insecureOrigin("http://127.8.0.1")).toBe(false);
    expect(insecureOrigin("http://localhost:8080")).toBe(false);
    expect(insecureOrigin("http://[::1]:3000")).toBe(false);
    expect(insecureOrigin("http://192.168.1.20")).toBe(true);
    expect(insecureOrigin("http://renbox:80")).toBe(true);
    expect(insecureOrigin("http://commons.example")).toBe(true);
    expect(insecureOrigin("http://localhost.evil.example")).toBe(true);
    expect(insecureOrigin("not an origin")).toBe(true);
  });

  it("public origin: VITE_PUBLIC_ORIGIN when it is an origin, else the page's", () => {
    const loc = { origin: "http://127.0.0.1:5180" };
    expect(publicOrigin({}, loc)).toBe("http://127.0.0.1:5180");
    expect(publicOrigin({ VITE_PUBLIC_ORIGIN: "https://commons.example/" }, loc)).toBe("https://commons.example");
    expect(publicOrigin({ VITE_PUBLIC_ORIGIN: "commons.example" }, loc)).toBe("http://127.0.0.1:5180");
    expect(publicOrigin({ VITE_PUBLIC_ORIGIN: "https://a.example/path" }, loc)).toBe("http://127.0.0.1:5180");
  });

  it("/mcp counts as built only when it answers something but 404 that isn't the web app's HTML", () => {
    expect(mcpAnswered(404, "application/json")).toBe(false);
    expect(mcpAnswered(200, "text/html; charset=utf-8")).toBe(false); // vite's SPA fallback
    expect(mcpAnswered(405, "application/json")).toBe(true); // A6: GET /mcp is 405 Allow: POST
    expect(mcpAnswered(401, null)).toBe(true);
    // Repair 2026-12-02: a proxy's gateway error while the API restarts, or a rate limit, says nothing about /mcp.
    for (const s of [500, 502, 503, 504, 429]) expect([s, mcpAnswered(s, "text/plain")]).toEqual([s, false]);
    expect(mcpAnswered(502, null)).toBe(false);
  });
});

describe("caps, last use, confirmations", () => {
  it("caps line", () => {
    expect(capsLine(2)).toBe("2 of 10 agents · at most 10 new in any 24 hours (deleted ones count)");
  });

  it("last use", () => {
    const rel = () => "4 minutes ago";
    expect(lastUsedLine({ hasKey: false }, rel)).toMatch(/^No key/);
    expect(lastUsedLine({ hasKey: true }, rel)).toBe("Key never used yet");
    expect(lastUsedLine({ hasKey: true, keyLastUsedAt: "x", keyLastUsedIp: "100.88.12.7" }, rel)).toBe("Key last used 4 minutes ago from 100.88.12.7");
  });

  it("each destructive action says what it does", () => {
    expect(dangerText("rotate", "Ren").ask).toContain("old key stops working at once");
    expect(dangerText("delete", "Ren").ask).toContain("leaves every room");
    expect(dangerText("delete", "Ren").ask).toContain("held for 30 days");
    expect(dangerText("revoke", "Ren").ask).toContain("stops working at once");
  });
});

// Test crew run 3 (2026-12-02): the key box after a revoke or delete, NEW KEY after a revoke, the allowed addresses.
describe("test crew run 3", () => {
  const k = (agentId: string) => shownKey({ agent: agent({ id: agentId }), key: KEY }, "created");

  it("forgetKey closes the box of the agent whose key was revoked or which was deleted, and nobody else's", () => {
    const slot = endKey(beginKey(NO_KEY)!, k("a1"));
    expect(forgetKey(slot, "a1")).toEqual(NO_KEY);
    expect(forgetKey(slot, "a2")).toBe(slot);
    const pending = beginKey(NO_KEY)!;
    expect(forgetKey(pending, "a1")).toBe(pending);
  });

  it("a rotate on an agent with no key asks to make one (NEW KEY), never about an old key; a pinned agent's list is repeated", () => {
    const fresh = dangerText("rotate", "Ren", { hasKey: false });
    expect(fresh.go).toBe("NEW KEY");
    expect(fresh.ask).not.toMatch(/old key/i);
    expect(dangerText("rotate", "Ren", { hasKey: true }).go).toBe("ROTATE KEY");
    expect(dangerText("rotate", "Ren", { hasKey: true, cidrs: ["10.0.0.0/8"] }).ask).toContain("works only from 10.0.0.0/8");
    expect(lastUsedLine({ hasKey: false }, () => "")).toBe("No key: it was revoked. NEW KEY makes one.");
  });

  it("a bad address is quoted with its whole line when the line holds more than it", () => {
    expect(parseCidrText("10.0.0.1\noffice 10.0.0.2")).toEqual({ ok: false, error: 'Not an address or CIDR: office (in the line "office 10.0.0.2")' });
    expect(parseCidrText("nope")).toEqual({ ok: false, error: "Not an address or CIDR: nope" });
  });

  it("ipInList agrees with node:net's BlockList (what the API's ipAllowed uses) over a corpus", async () => {
    const { BlockList } = await import("node:net");
    const lists = [["10.0.0.0/8"], ["192.168.1.20"], ["100.64.0.0/10", "::1"], ["2001:db8::/32"], ["fe80::/10", "127.0.0.1/32"], ["0.0.0.0/0"], ["::/0"]];
    const ips = ["10.1.2.3", "11.0.0.1", "192.168.1.20", "192.168.1.21", "100.88.12.7", "100.128.0.1", "::1", "::2", "2001:db8::5", "2001:db9::1",
      "fe80::1", "127.0.0.1", "127.0.0.2", "::ffff:10.9.9.9", "::ffff:192.168.1.20", "1:2:3:4:5:6:7:8", "2001:db8:0:0:0:0:0:1"];
    for (const cidrs of lists) {
      const bl = new BlockList();
      for (const c of cidrs) {
        const [a, b] = c.split("/");
        const t = isIP(a) === 4 ? "ipv4" : "ipv6";
        if (b === undefined) bl.addAddress(a, t); else bl.addSubnet(a, Number(b), t);
      }
      for (const ip of ips) {
        const plain = ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
        const fam = isIP(plain);
        // Only same-family answers are compared: BlockList can also match across families, a case no list here needs.
        if (cidrs.every((c) => isIP(c.split("/")[0]) !== fam)) { expect(ipInList(ip, cidrs), `${ip} in ${cidrs}`).toBe(false); continue; }
        expect(ipInList(ip, cidrs), `${ip} in ${cidrs}`).toBe(bl.check(plain, fam === 4 ? "ipv4" : "ipv6"));
      }
    }
    expect(ipInList("anything", [])).toBe(true);
    expect(ipInList("not an ip", ["10.0.0.0/8"])).toBeNull();
  });

  it("addressNote says a call from elsewhere looks like a wrong key, and warns when the last address is outside", () => {
    expect(addressNote(agent())).toBeNull();
    const inside = addressNote(agent({ allowedCidrs: ["100.64.0.0/10"], keyLastUsedIp: "100.88.12.7" }))!;
    expect(inside.note).toContain("same \"Invalid agent key\" answer as a wrong key");
    expect(inside.warn).toBeNull();
    const outside = addressNote(agent({ allowedCidrs: ["10.0.0.0/8"], keyLastUsedIp: "127.0.0.1" }))!;
    expect(outside.warn).toBe("The key was last used from 127.0.0.1, which this list leaves out: calls from there now fail. Add it here if that is where the agent runs.");
  });
});

// Key expiry (2026-12-22): the lifetime picker, the request it sends, the KEY line's end, the bell line, the rotate's words.
describe("key expiry", () => {
  const day = (iso: string) => iso.slice(0, 10);

  it("the picker offers Never (first: the API's default), 30 days, 90 days and 1 year, and sends nothing for never", () => {
    expect(KEY_LIFETIME_CHOICES).toEqual([
      { value: "never", label: "Never" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "365", label: "1 year" },
    ]);
    expect(lifetimeBody("never")).toEqual({});
    expect(lifetimeBody("90")).toEqual({ keyLifetimeDays: 90 });
    expect(createBody({ name: "Ren", modelLabel: "", description: "" }, null)).toEqual({ name: "Ren" });
    expect(createBody({ name: "Ren", modelLabel: "", description: "" }, null, "365")).toEqual({ name: "Ren", keyLifetimeDays: 365 });
  });

  it("the KEY line: never expires, the date, or EXPIRED with the next step; nothing without a key", () => {
    expect(keyEndLine(agent(), day)).toBe("never expires");
    expect(keyEndLine(agent({ keyExpiresAt: "2027-01-21T10:00:00.000Z" }), day)).toBe("expires 2027-01-21");
    expect(keyEndLine(agent({ keyExpiresAt: "2027-01-21T10:00:00.000Z", keyExpired: true }), day))
      .toBe("EXPIRED 2027-01-21: it no longer works, nor do apps signed in as this agent. ROTATE KEY makes a new one.");
    expect(keyEndLine(agent({ hasKey: false }), day)).toBe("");
  });

  it("the bell line names the agent and the date and where to fix it; a closed one names nothing", () => {
    const by = { type: "agent" as const, id: "a1", name: "Ren", isAgent: true as const };
    expect(keyExpiringLine({ agent: by, keyExpiresAt: "2027-01-21T10:00:00.000Z" } as never, day))
      .toEqual({ who: "Ren's key", did: "expires 2027-01-21, and apps signed in as it stop then too. Before then:", where: "ROTATE KEY on YOUR AGENTS" });
    expect(keyExpiringLine({ closed: true }, day).who).toBe("An agent's key");
  });

  it("the rotate's question says the new key's end is chosen now and the old date isn't kept", () => {
    expect(dangerText("rotate", "Ren").ask).toContain("expires when you choose below (the old key's date isn't kept)");
  });

  it("the picker's hint says apps signed in as the agent (OAuth) stop at the end too (the lead's decision, 2026-12-22)", () => {
    expect(KEY_LIFETIME_HINT).toContain("apps signed in as the agent (OAuth) stop too");
  });
});

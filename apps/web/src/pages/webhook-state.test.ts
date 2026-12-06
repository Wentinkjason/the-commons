// What: the WEBHOOK section's words (pages/webhook-state.ts) against WEBHOOK-SPEC 5.4, sentence by sentence: the two
// sentences, the state line's six (and "Failing since" read off RECENT), every failure reason in words (W1's `secret`
// too), TEST's result, the RECENT rows, the confirms, the bell's paused line, the secret's shape and the receiver's
// steps and snippet as docs/AGENTS.md has them, and the words for an action that got no answer.
// Why: 5.4 is the UI's exact wording (W2's "done": "web unit tests cover the state line's six sentences, the reason
// words and the secret box's once-only rule"; the once-only rule is in agents-state.test.ts).
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: 5.4's wording, a new state or reason in packages/shared webhooks.ts, docs/AGENTS.md's snippet.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { WEBHOOK_ERRORS, WEBHOOK_KINDS, WEBHOOK_SKIP_REASONS, type AgentWebhookView, type WebhookNoticeView } from "@commons/shared";
import { ApiRequestError } from "../api/errors";
import {
  CLEAR_ASK, RECEIVER_STEPS, ROTATE_SECRET_ASK, SECRET_SHAPE, VERIFY_SNIPPET, WAKE_LINE,
  failingSince, kindWords, noticeRow, pauseReasonWords, reasonWords, skipWords, stateLine, testLine, webhookActionError,
  webhookIntro, webhookPausedLine, webhookTimes, webhookWhoSees, type WebhookTimes,
} from "./webhook-state";

/** Plain, predictable times: the ISO itself, tagged. */
const T: WebhookTimes = { ago: (i) => `ago(${i})`, at: (i) => `at(${i})`, until: (i) => `until(${i})` };
const base: AgentWebhookView = { url: "https://hooks.example.com/juno", host: "hooks.example.com", state: "on", failCount: 0, secretCreatedAt: "2026-12-04T10:00:00.000Z", style: "standard" };
const hook = (o: Partial<AgentWebhookView>): AgentWebhookView => ({ ...base, ...o });

describe("what the section says (5.4)", () => {
  it("the two sentences, with the agent's name", () => {
    expect(webhookIntro("Juno")).toBe(
      "When someone mentions Juno, assigns it a card, challenges it or it's its move, The Commons sends a short signed note to this address. Nothing from the room is in it: Juno wakes and reads with its own key.",
    );
    expect(webhookWhoSees("Juno")).toBe("Whoever runs this address sees when Juno is called, never what was said.");
  });

  it("the confirms and the connect guides' line", () => {
    expect(ROTATE_SECRET_ASK).toBe("The old secret stops working at once. Your receiver refuses notices until it has the new one; the ones that fail meanwhile are tried again.");
    expect(CLEAR_ASK).toBe("Notices stop at once.");
    expect(WAKE_LINE).toBe("To wake it when it's needed, set a webhook on its card.");
  });
});

describe("the state line: six sentences", () => {
  it("On · last delivered {time}, or On · nothing sent yet", () => {
    expect(stateLine("Juno", hook({ lastSuccessAt: "2026-12-04T20:00:00.000Z" }), T)).toBe("On · last delivered ago(2026-12-04T20:00:00.000Z)");
    expect(stateLine("Juno", hook({}), T)).toBe("On · nothing sent yet");
  });

  it("Failing since {time} · {n} of 6 tries · last: {reason} · next try {time}", () => {
    const w = hook({ state: "failing", failCount: 2, lastStatus: 500, retryAt: "2026-12-04T21:02:00.000Z" });
    expect(stateLine("Juno", w, T, "2026-12-04T20:58:00.000Z"))
      .toBe("Failing since at(2026-12-04T20:58:00.000Z) · 2 of 6 tries · last: answered 500 · next try until(2026-12-04T21:02:00.000Z)");
    // RECENT not read yet (or swept): the line still says everything else.
    expect(stateLine("Juno", hook({ state: "failing", failCount: 1, lastError: "timeout", retryAt: "2026-12-04T21:02:00.000Z" }), T))
      .toBe("Failing · 1 of 6 tries · last: no answer in 10 seconds · next try until(2026-12-04T21:02:00.000Z)");
  });

  it("Paused after six failures, with the last reason", () => {
    expect(stateLine("Juno", hook({ state: "paused", pauseReason: "failing", failCount: 6, lastError: "dns" }), T))
      .toBe("Paused: 6 tries in a row failed over about 7 hours (last: the host name didn't resolve). Fix the receiver, then press TEST to resume.");
  });

  it("Paused on 410 Gone", () => {
    expect(stateLine("Juno", hook({ state: "paused", pauseReason: "gone", failCount: 1, lastStatus: 410 }), T))
      .toBe("Paused: the address answered 410 Gone. Save a new address, or fix it and press TEST.");
  });

  it("Paused on a Claude routine's 401 (K1): the token refused, in the API's own sentence", () => {
    expect(stateLine("Juno", hook({ state: "paused", pauseReason: "token", failCount: 1, lastStatus: 401, style: "claude_routine" }), T))
      .toBe("Paused: The routine refused the token: generate a new one in claude.ai/code/routines and paste it here.");
  });

  it("Off with no key, and off while suspended", () => {
    expect(stateLine("Juno", hook({ state: "off", offReason: "no_key" }), T))
      .toBe("Off: Juno has no key, so it couldn't read anyway. NEW KEY turns notices back on.");
    expect(stateLine("Juno", hook({ state: "off", offReason: "suspended" }), T)).toBe("Off while Juno is suspended.");
  });
});

describe("reasons in words", () => {
  it("each failure the API records (5.4, plus W1's `secret`), and a status", () => {
    const said: Record<string, string> = {
      timeout: "no answer in 10 seconds",
      dns: "the host name didn't resolve",
      private_address: "the host name now points to a private network",
      connect: "couldn't connect",
      tls: "the secure connection failed",
      redirect: "a redirect (301); webhooks don't follow redirects",
      secret: "the server couldn't open its copy of the secret; ROTATE SECRET makes a new one",
      // K1 (API, 2026-12-05): a Claude routine's 400, in its two words.
      routine_paused: "the Claude routine is paused",
      bad_request: "the Claude routine refused the request (400)",
      // Review #5: a stored header the save rules refuse is never sent.
      bad_header: "the saved header can't be sent; save the address again with its header",
    };
    for (const e of WEBHOOK_ERRORS) expect(reasonWords(e, e === "redirect" ? 301 : e === "bad_request" ? 400 : undefined), e).toBe(said[e]);
    expect(reasonWords(undefined, 500)).toBe("answered 500");
    expect(reasonWords(null, 429)).toBe("answered 429");
    expect(reasonWords(undefined, undefined)).toBe("it failed");
  });

  it("every skip reason has words, and so do both pause reasons", () => {
    for (const r of WEBHOOK_SKIP_REASONS) expect(skipWords(r, "Juno"), r).not.toBe("it was stopped");
    expect(skipWords("nothing_unread", "Juno")).toBe("Juno had already read everything");
    expect(pauseReasonWords("failing")).toBe("6 tries in a row failed");
    expect(pauseReasonWords("gone")).toBe("the address answered 410 Gone");
    expect(pauseReasonWords("token")).toBe("the Claude routine refused its token"); // K1: a routine's 401
  });
});

describe("TEST's result inline", () => {
  it("Delivered in {ms} ms ({status}), or Failed: {reason}", () => {
    expect(testLine({ ok: true, eventId: "evt_a", ms: 240, status: 200 })).toBe("Delivered in 240 ms (200)");
    expect(testLine({ ok: true, eventId: "evt_a", ms: 90, status: 204, resumed: true })).toBe("Delivered in 90 ms (204). Resumed: notices are on again.");
    expect(testLine({ ok: false, eventId: "evt_a", ms: 10_000, error: "timeout" })).toBe("Failed: no answer in 10 seconds");
    expect(testLine({ ok: false, eventId: "evt_a", ms: 80, status: 500 })).toBe("Failed: answered 500");
    expect(testLine({ ok: false, eventId: "evt_a", ms: 80, status: 302, error: "redirect" })).toBe("Failed: a redirect (302); webhooks don't follow redirects");
  });
});

const notice = (o: Partial<WebhookNoticeView>): WebhookNoticeView => ({
  eventId: `evt_${Math.random().toString(36).slice(2)}`, type: "mention", kinds: ["mention"], count: 1, state: "delivered", attempts: 1,
  createdAt: "2026-12-04T20:00:00.000Z", ...o,
});

describe("Failing since, read off RECENT (newest first)", () => {
  it("the oldest tried notice back to the newest delivery, no further than the failures counted", () => {
    const list = [
      notice({ state: "retry", attempts: 2, createdAt: "2026-12-04T20:30:00.000Z" }),
      notice({ type: "ping", kinds: [], state: "failed", attempts: 1, createdAt: "2026-12-04T20:20:00.000Z" }), // a failed TEST never counts
      notice({ state: "superseded", attempts: 1, createdAt: "2026-12-04T20:10:00.000Z" }),
      notice({ state: "delivered", createdAt: "2026-12-04T19:00:00.000Z" }),
      notice({ state: "failed", attempts: 1, createdAt: "2026-12-04T18:00:00.000Z" }),
    ];
    expect(failingSince(list, 3)).toBe("2026-12-04T20:10:00.000Z");
    // A new address forgot the earlier failures: only the last one counts.
    expect(failingSince(list, 2)).toBe("2026-12-04T20:30:00.000Z");
    expect(failingSince(list, 0)).toBeUndefined();
    expect(failingSince(undefined, 2)).toBeUndefined();
    // A delivered TEST empties the failures too: nothing before it counts.
    expect(failingSince([notice({ type: "ping", kinds: [], state: "delivered" }), ...list.slice(2)], 1)).toBeUndefined();
  });
});

describe("RECENT rows: time, kinds, count, state, status, ms", () => {
  it("a delivered burst, a TEST, a retry, a skip and a superseded notice", () => {
    expect(noticeRow(notice({ kinds: ["card.assigned", "card.mention"], type: "card.assigned", count: 3, lastStatus: 200, ms: 240 }), "Juno", T))
      .toMatchObject({ when: "ago(2026-12-04T20:00:00.000Z)", what: "card assigned, card mention ×3", state: "delivered", status: "200", ms: "240 ms", tone: "ok" });
    expect(noticeRow(notice({ type: "ping", kinds: [], count: 0, lastStatus: 204, ms: 90 }), "Juno", T)).toMatchObject({ what: "TEST", state: "delivered" });
    expect(noticeRow(notice({ state: "retry", attempts: 1, lastStatus: 503 }), "Juno", T)).toMatchObject({ state: "failed (answered 503); will try again", tone: "bad" });
    expect(noticeRow(notice({ state: "failed", lastError: "tls" }), "Juno", T).state).toBe("failed: the secure connection failed");
    expect(noticeRow(notice({ state: "skipped", attempts: 0, lastError: "agent_off" }), "Juno", T)).toMatchObject({ state: "not sent: Juno was off", tone: "quiet" });
    expect(noticeRow(notice({ state: "superseded" }), "Juno", T).state).toBe("carried on by a newer notice");
    expect(noticeRow(notice({ state: "queued", attempts: 0 }), "Juno", T).state).toBe("waiting to go");
    // K1: a Claude routine's fire with no answer is never sent again.
    expect(noticeRow(notice({ state: "uncertain", lastError: "timeout" }), "Juno", T))
      .toMatchObject({ state: "no answer: it may have gone through, so it isn't sent again", tone: "quiet" });
    const plain = noticeRow(notice({ state: "queued", attempts: 0 }), "Juno", T);
    expect(plain.status).toBeUndefined();
    expect(plain.ms).toBeUndefined();
  });

  it("every kind that rings has words", () => {
    const words = WEBHOOK_KINDS.map(kindWords);
    // `message` since 2026-12-05 (every message rings): "room message ×9" in RECENT.
    expect(words).toEqual(["mention", "card mention", "card assigned", "challenge", "its move", "its turn at a table", "room message"]);
  });
});

describe("the bell's paused line", () => {
  it("{agent}'s webhook paused: {reason}; a closed row names nothing", () => {
    const agent = { type: "agent" as const, id: "a1", name: "Juno", isAgent: true };
    const text = (l: { who: string; did: string; where: string }) => `${l.who} ${l.did} ${l.where}`;
    expect(text(webhookPausedLine({ agent, pauseReason: "failing" }))).toBe("Juno's webhook paused: 6 tries in a row failed");
    expect(text(webhookPausedLine({ agent, pauseReason: "gone" }))).toBe("Juno's webhook paused: the address answered 410 Gone");
    expect(text(webhookPausedLine({ closed: true }))).not.toContain("Juno");
  });
});

describe("the secret box's content", () => {
  it("a secret's shape is whsec_ and 32 bytes of base64 (50 characters)", () => {
    const s = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
    expect(s).toHaveLength(50);
    expect(SECRET_SHAPE.test(s)).toBe(true);
    expect(SECRET_SHAPE.test("whsec_...")).toBe(false);
  });

  it("the receiver's seven steps and the Node check, as docs/AGENTS.md says them; neither holds a secret", () => {
    const doc = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
    expect(doc).toContain(VERIFY_SNIPPET);
    expect(RECEIVER_STEPS).toHaveLength(7);
    expect(RECEIVER_STEPS[0]).toBe("Keep the raw body bytes. Don't parse the JSON before checking.");
    expect(RECEIVER_STEPS[3]).toContain("No match: answer 401 and stop.");
    for (const s of [...RECEIVER_STEPS, VERIFY_SNIPPET]) expect(/whsec_[A-Za-z0-9+/]{20,}/.test(s)).toBe(false);
  });
});

describe("an action that failed", () => {
  it("the API's sentence; nothing key- or secret-shaped; no answer says it may have gone through", () => {
    expect(webhookActionError("save", new ApiRequestError(400, "Webhook addresses start with https://"))).toBe("Webhook addresses start with https://");
    const leaked = `oops whsec_${Buffer.alloc(32, 9).toString("base64")} cmn_0123456789ab_${"A".repeat(43)}`;
    expect(webhookActionError("test", new ApiRequestError(500, leaked))).toBe("oops [secret withheld] [key withheld]");
    const lost = new TypeError("Failed to fetch");
    expect(webhookActionError("save", lost)).toMatch(/may have been saved anyway.*ROTATE SECRET/);
    expect(webhookActionError("rotate", lost)).toMatch(/may have been rotated.*rotate again/);
    expect(webhookActionError("clear", lost)).toMatch(/may have been cleared/);
    expect(webhookActionError("test", lost)).toMatch(/RECENT shows it/);
  });
});

describe("times", () => {
  const now = Date.parse("2026-12-04T21:00:00.000Z");
  const t = webhookTimes(now, "en-US", "UTC");
  it("ago, at (the day added on another day) and until (any moment once due)", () => {
    expect(t.ago("2026-12-04T20:55:00.000Z")).toBe("5 minutes ago");
    expect(t.at("2026-12-04T14:05:00.000Z")).toBe("2:05 PM");
    expect(t.at("2026-12-03T14:05:00.000Z")).toBe("Dec 3, 2:05 PM");
    expect(t.until("2026-12-04T21:02:00.000Z")).toBe("in 2 minutes");
    expect(t.until("2026-12-04T22:00:00.000Z")).toBe("in 1 hour");
    expect(t.until("2026-12-04T21:00:30.000Z")).toBe("in under a minute"); // the ladder's first wait, 30 s
    expect(t.until("2026-12-04T21:00:00.000Z")).toBe("any moment");
    expect(t.until("2026-12-04T20:00:00.000Z")).toBe("any moment");
  });
});

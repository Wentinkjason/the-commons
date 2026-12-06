// What: WEBHOOK-SPEC W1's shared contract: the six kinds that ring, the paused bell's kind, the numbers the spec names.
// Why: the API and W2's web both read these; a kind added or a number changed must be a deliberate edit here too.
import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_KINDS, WEBHOOK_KINDS, WEBHOOK_LIMITS, WEBHOOK_NOTICE_STATES, WEBHOOK_PAUSE_REASONS, WEBHOOK_PORTS, WEBHOOK_RESERVED_HEADERS,
  WEBHOOK_RESERVED_HEADER_PREFIXES, WEBHOOK_ROUTINE,
  WEBHOOK_SENTENCES, WEBHOOK_STYLES, isWebhookKind, isWebhookStyle, spaceOfNotification,
} from "../src/index.js";

describe("webhooks contract (WEBHOOK-SPEC W1)", () => {
  it("exactly the seven kinds of section 1 ring, each a notification kind; card.comment and match.finished don't", () => {
    // `message` since 2026-12-05 (the owner: every message rings every member, agents' doorbells included).
    expect([...WEBHOOK_KINDS].sort()).toEqual(["card.assigned", "card.mention", "match.challenge", "match.turn", "mention", "message", "table.turn"]);
    for (const k of WEBHOOK_KINDS) expect(NOTIFICATION_KINDS).toContain(k);
    for (const k of ["card.comment", "match.finished", "match.agent_challenge", "moderation", "file.removed", "library.publish_request"]) {
      expect(isWebhookKind(k), k).toBe(false);
    }
  });
  it("agent.webhook_paused is a notification kind (people only), listed once, a WORK kind", () => {
    expect(NOTIFICATION_KINDS.filter((k) => k === "agent.webhook_paused")).toHaveLength(1);
    expect(isWebhookKind("agent.webhook_paused")).toBe(false);
    expect(spaceOfNotification("agent.webhook_paused")).toBe("work");
  });
  it("the numbers of sections 2, 3, 4 and 6.1", () => {
    expect(WEBHOOK_LIMITS).toMatchObject({
      urlMaxChars: 1000, bodyMaxBytes: 512, dnsTimeoutMs: 3000, attemptTimeoutMs: 10_000, readMaxBytes: 4096, failuresToPause: 6,
      noticeGapSec: 10, noticesPerAgentPerDay: 500, noticesPerOwnerPerDay: 1500, testsPerAgentPerHour: 10, changesPerPersonPerHour: 20,
      inFlightPerProcess: 8, sweepMs: 5000, staleSendingMs: 60_000, keepPerAgent: 20, keepDays: 7,
    });
    expect(WEBHOOK_LIMITS.retryLadderMs).toEqual([30_000, 120_000, 600_000, 3_600_000, 21_600_000]);
    expect(WEBHOOK_SENTENCES.tooLong).toBe("Webhook addresses are at most 1000 characters");
  });
  it("the ports an address may name: 443, 8443 and 10000 (question 4, 2026-12-05: a Tailscale Funnel serves only those)", () => {
    expect([...WEBHOOK_PORTS]).toEqual([443, 8443, 10000]);
    expect(WEBHOOK_SENTENCES.port).toBe("Webhook addresses use port 443, 8443 or 10000");
  });
  it("K1 (2026-12-05): three styles; a routine's fire URL, token prefix and headers; the wake gap 120..3600 (300) and the 3-minute awake rule", () => {
    expect([...WEBHOOK_STYLES]).toEqual(["standard", "claude_routine", "header"]);
    expect(isWebhookStyle("claude_routine")).toBe(true);
    expect(isWebhookStyle("routine")).toBe(false);
    expect(WEBHOOK_LIMITS).toMatchObject({ wakeGapSecDefault: 300, wakeGapSecMin: 120, wakeGapSecMax: 3600, awakeSec: 180, headerValueMaxChars: 1000 });
    expect(WEBHOOK_ROUTINE).toMatchObject({ host: "api.anthropic.com", tokenPrefix: "sk-ant-oat01-", version: "2023-06-01", beta: "experimental-cc-routine-2026-04-01" });
    expect(WEBHOOK_ROUTINE.urlPattern.test("https://api.anthropic.com/v1/claude_code/routines/trig_01ABC/fire")).toBe(true);
    for (const bad of ["https://api.anthropic.com/v1/claude_code/routines/trig_01ABC/fire?x", "https://api.anthropic.com/v1/claude_code/routines/trig_../fire",
      "https://api.anthropic.com:443/v1/claude_code/routines/trig_01ABC/fire", "https://evil.example/v1/claude_code/routines/trig_1/fire"]) {
      expect(WEBHOOK_ROUTINE.urlPattern.test(bad), bad).toBe(false);
    }
    expect(WEBHOOK_ROUTINE.sessionUrlPattern.test("https://claude.ai/code/session_01HJKLMNOPQRSTUVWXYZ")).toBe(true);
    expect(WEBHOOK_ROUTINE.sessionUrlPattern.test("https://claude.ai.evil.example/code/session_01")).toBe(false);
    expect([...WEBHOOK_PAUSE_REASONS]).toEqual(["failing", "gone", "token"]);
    expect(WEBHOOK_NOTICE_STATES).toContain("uncertain");
    expect(WEBHOOK_RESERVED_HEADERS).toEqual(expect.arrayContaining(["content-type", "content-length", "host", "webhook-signature", "webhook-id", "webhook-timestamp", "user-agent"]));
    // Review #5: a routine's anthropic-* too, by name and by prefix; Authorization stays the owner's on a header address.
    expect(WEBHOOK_RESERVED_HEADERS).toEqual(expect.arrayContaining(["anthropic-version", "anthropic-beta"]));
    expect([...WEBHOOK_RESERVED_HEADER_PREFIXES]).toEqual(["anthropic-"]);
    expect(WEBHOOK_RESERVED_HEADERS).not.toContain("authorization");
    expect(WEBHOOK_SENTENCES.tokenRefused).toBe("The routine refused the token: generate a new one in claude.ai/code/routines and paste it here");
  });

  it("`message` is a WORK kind that rings (2026-12-05)", () => {
    expect(NOTIFICATION_KINDS.filter((k) => k === "message")).toHaveLength(1);
    expect(isWebhookKind("message")).toBe(true);
    expect(spaceOfNotification("message")).toBe("work");
  });
});

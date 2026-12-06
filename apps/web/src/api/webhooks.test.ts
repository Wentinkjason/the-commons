// What: WEBHOOK-SPEC W2's web calls (api/webhooks.ts): each of W1's five owner routes, its method, path and body,
// through client.ts's request (ids escaped). Why: the real half has no other check before the browser.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a route in apps/api/src/webhooks/routes.ts changing.
import { describe, expect, it } from "vitest";
import { httpWebhooks } from "./webhooks";

describe("httpWebhooks", () => {
  it("sends each call to W1's route", async () => {
    const calls: unknown[][] = [];
    const request = (async (...a: unknown[]) => { calls.push(a); return {}; }) as never;
    const w = httpWebhooks(request);
    await w.setWebhook("a1", { url: "https://hooks.example.com/x?token=1" });
    // K3: K1's whole body goes as it is.
    const routine = { url: "https://api.anthropic.com/v1/claude_code/routines/trig_1/fire", style: "claude_routine" as const, token: "sk-ant-oat01-x", gapSec: 600 };
    await w.setWebhook("a1", routine);
    await w.clearWebhook("a1");
    await w.rotateWebhookSecret("a1");
    await w.testWebhook("a1");
    await w.listWebhookNotices("a/1");
    expect(calls).toEqual([
      ["PUT", "/agents/a1/webhook", { url: "https://hooks.example.com/x?token=1" }],
      ["PUT", "/agents/a1/webhook", routine],
      ["DELETE", "/agents/a1/webhook"],
      ["POST", "/agents/a1/webhook/secret"],
      ["POST", "/agents/a1/webhook/test"],
      ["GET", "/agents/a%2F1/webhook/notices"],
    ]);
  });
});

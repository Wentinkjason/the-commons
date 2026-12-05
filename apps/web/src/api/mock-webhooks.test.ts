// What: W2's mock webhooks (api/mock-webhooks.ts) against W1's rules: the seeded address and RECENT, the secret made by
// a first address only, the address rules' sentences in order, 404/403/409/429, the view's state order, folding, the
// retry ladder and superseding, six failures or a 410 pausing with the bell's notice, TEST (a delivery lifts the pause,
// a failure changes nothing), CLEAR and a delete skipping the pending notice.
// Why: mock mode is how the web is clicked through (e2e/webhook.mjs's mock steps); it must answer as the API does.
// How to tell it works: `npm test -w apps/web`. What makes it stale: apps/api/src/webhooks changing a rule or sentence.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WEBHOOK_SENTENCES as S, type AgentView, type Author, type NotificationView } from "@commons/shared";
import { mockWebhooks } from "./mock-webhooks";

const SECRET = /^whsec_[A-Za-z0-9+/]{43}=$/;

function setup(opts: { seed?: boolean } = {}) {
  const agents: AgentView[] = [
    { id: "a_ren", name: "Ren", status: "active", allowedCidrs: [], hasKey: true, createdAt: "2026-11-01T00:00:00.000Z" },
    { id: "a_juno", name: "Juno", status: "active", allowedCidrs: [], hasKey: true, createdAt: "2026-11-01T00:00:00.000Z" },
  ];
  const notes: Omit<NotificationView, "id">[] = [];
  const w = mockWebhooks({
    agent: (id) => agents.find((a) => a.id === id),
    author: (id): Author | undefined => { const a = agents.find((x) => x.id === id); return a && { type: "agent", id, name: a.name, isAgent: true }; },
    notify: (n) => notes.push(n),
    wait: async () => undefined,
    requireSession: () => undefined,
    siteHost: () => "koinon.example",
    sendDelayMs: 1000,
    random: () => 0.5, // no jitter
    seed: opts.seed ? { agentId: "a_ren" } : null,
  });
  const view = (id: string) => w.withWebhook(agents.find((a) => a.id === id)!).webhook;
  return { w, api: w.api, agents, notes, view };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-04T20:00:00Z")); });
afterEach(() => vi.useRealTimers());

const refused = async (p: Promise<unknown>, status: number, sentence: string) => {
  await expect(p).rejects.toMatchObject({ status, message: sentence });
};

describe("the seed", () => {
  it("Ren has an address, on, last delivered 12 minutes ago, with eight delivered notices newest first", async () => {
    const { api, view } = setup({ seed: true });
    expect(view("a_ren")).toMatchObject({ url: "https://hooks.example.com/ren", host: "hooks.example.com", state: "on", failCount: 0, lastSuccessAt: "2026-12-04T19:48:00.000Z" });
    const { notices } = await api.listWebhookNotices("a_ren");
    expect(notices).toHaveLength(8);
    expect(notices.every((n) => n.state === "delivered")).toBe(true);
    expect(notices[0].createdAt > notices[7].createdAt).toBe(true);
    expect(notices[7]).toMatchObject({ type: "ping", kinds: [], count: 0 });
    expect(view("a_juno")).toBeUndefined();
  });
});

describe("the owner's routes", () => {
  it("the first address makes a secret, shown once; the same address again or a new one doesn't", async () => {
    const { api, view } = setup();
    const first = await api.setWebhook("a_juno", "https://hooks.example.com/juno");
    expect(first.secret).toMatch(SECRET);
    expect(first.agent.webhook).toMatchObject({ state: "on", host: "hooks.example.com" });
    expect((await api.setWebhook("a_juno", "https://hooks.example.com/juno")).secret).toBeUndefined();
    const moved = await api.setWebhook("a_juno", "https://other.example.org/juno");
    expect(moved.secret).toBeUndefined();
    expect(view("a_juno")?.url).toBe("https://other.example.org/juno");
    const rotated = await api.rotateWebhookSecret("a_juno");
    expect(rotated.secret).toMatch(SECRET);
    expect(rotated.secret).not.toBe(first.secret);
  });

  it("the address rules' sentences, in the API's order", async () => {
    const { api } = setup();
    const cases: [string, string][] = [
      ["not a url", S.notAnAddress],
      [`https://h.example.com/${"x".repeat(1000)}`, S.tooLong],
      ["http://hooks.example.com/", S.notHttps],
      ["https://user:pw@hooks.example.com/", S.credentials],
      ["https://hooks.example.com/#x", S.fragment],
      ["https://hooks.example.com:8443/", S.port],
      ["https://10.0.0.1/", S.ipLiteral],
      ["https://2130706433/", S.ipLiteral],
      ["https://[::1]/", S.ipLiteral],
      ["https://localhost/", S.noDot],
      ["https://koinon.example/hook", S.thisSite],
      [`https://hooks.example.com/cmn_0123456789ab_${"A".repeat(43)}`, S.agentKey],
      ["https://nowhere.invalid/", S.noResolve],
      ["https://dnsslow.example.com/", S.dnsTimeout],
      ["https://private.example.com/", S.privateNetwork],
    ];
    for (const [url, sentence] of cases) await refused(api.setWebhook("a_juno", url), 400, sentence);
    expect((await api.setWebhook("a_juno", "https://hooks.example.com:443/ok?token=1")).agent.webhook?.url).toBe("https://hooks.example.com/ok?token=1");
  });

  it("404 for an agent not mine; 403 suspended (PUT, rotate, TEST; DELETE and GET still work); 409 with no address", async () => {
    const { api, agents } = setup();
    await refused(api.setWebhook("a_nope", "https://hooks.example.com/"), 404, "Agent not found");
    await refused(api.rotateWebhookSecret("a_juno"), 409, S.noAddress);
    await refused(api.testWebhook("a_juno"), 409, S.noAddress);
    await api.setWebhook("a_juno", "https://hooks.example.com/juno");
    agents[1].status = "suspended";
    await refused(api.setWebhook("a_juno", "https://hooks.example.com/x"), 403, S.suspended);
    await refused(api.rotateWebhookSecret("a_juno"), 403, S.suspended);
    await refused(api.testWebhook("a_juno"), 403, S.suspended);
    expect((await api.listWebhookNotices("a_juno")).notices).toEqual([]);
    expect((await api.clearWebhook("a_juno")).webhook).toBeUndefined();
  });

  it("the buckets: the eleventh TEST in an hour and the twenty-first change are 429 in the API's words", async () => {
    const { api } = setup();
    await api.setWebhook("a_juno", "https://hooks.example.com/juno");
    for (let i = 0; i < 10; i++) await api.testWebhook("a_juno");
    await refused(api.testWebhook("a_juno"), 429, S.tooManyTests);
    for (let i = 0; i < 18; i++) await api.setWebhook("a_juno", `https://hooks.example.com/juno${i}`);
    // A refused address counts too (W1 decision 12): the twentieth change.
    await refused(api.setWebhook("a_juno", "http://refused.example.com/"), 400, S.notHttps);
    await refused(api.setWebhook("a_juno", "https://hooks.example.com/z"), 429, S.tooManyChanges);
  });

  it("the state's order: suspended (off), paused, no key (off), failing, on", async () => {
    const { api, agents, view, w } = setup();
    await api.setWebhook("a_juno", "https://down.example.com/juno");
    expect(view("a_juno")?.state).toBe("on");
    w.ring("a_juno", "mention");
    vi.advanceTimersByTime(1000);
    expect(view("a_juno")).toMatchObject({ state: "failing", failCount: 1, lastStatus: 500 });
    agents[1].hasKey = false;
    expect(view("a_juno")).toMatchObject({ state: "off", offReason: "no_key" });
    agents[1].status = "suspended";
    expect(view("a_juno")).toMatchObject({ state: "off", offReason: "suspended" });
  });
});

describe("the pretend sender", () => {
  it("events while a notice waits fold into it; it goes after the delay and is delivered", async () => {
    const { api, w, view } = setup();
    await api.setWebhook("a_juno", "https://hooks.example.com/juno");
    w.ring("a_juno", "mention");
    w.ring("a_juno", "card.assigned");
    w.ring("a_juno", "mention");
    let { notices } = await api.listWebhookNotices("a_juno");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ state: "queued", count: 3, kinds: ["mention", "card.assigned"], type: "mention", attempts: 0 });
    vi.advanceTimersByTime(1000);
    ({ notices } = await api.listWebhookNotices("a_juno"));
    expect(notices[0]).toMatchObject({ state: "delivered", attempts: 1, lastStatus: 200 });
    expect(view("a_juno")).toMatchObject({ state: "on", lastSuccessAt: "2026-12-04T20:00:01.000Z" });
  });

  it("a failure retries on the ladder; a new event supersedes it; six in a row pause and ring the bell", async () => {
    const { api, w, view, notes } = setup();
    await api.setWebhook("a_juno", "https://down.example.com/juno");
    w.ring("a_juno", "mention");
    vi.advanceTimersByTime(1000);
    expect(view("a_juno")).toMatchObject({ state: "failing", failCount: 1, retryAt: "2026-12-04T20:00:31.000Z" });
    w.ring("a_juno", "table.turn"); // during the retry: superseded by a new notice carrying both
    let { notices } = await api.listWebhookNotices("a_juno");
    expect(notices.map((n) => n.state)).toEqual(["queued", "superseded"]);
    expect(notices[0]).toMatchObject({ count: 2, kinds: ["mention", "table.turn"] });
    expect(notices[1].supersededBy).toBe(notices[0].eventId);
    vi.advanceTimersByTime(1000); // the queued one waits for the address's retry time
    expect(view("a_juno")?.failCount).toBe(1);
    vi.advanceTimersByTime(30_000);
    expect(view("a_juno")?.failCount).toBe(2);
    for (let i = 0; i < 4; i++) w.runDue("a_juno");
    expect(view("a_juno")).toMatchObject({ state: "paused", pauseReason: "failing", failCount: 6, lastStatus: 500 });
    expect(notes).toEqual([expect.objectContaining({ kind: "agent.webhook_paused", pauseReason: "failing", agent: expect.objectContaining({ name: "Juno" }) })]);
    ({ notices } = await api.listWebhookNotices("a_juno"));
    expect(notices[0]).toMatchObject({ state: "failed", attempts: 5 });
    expect(w.ring("a_juno", "mention")).toBe(false); // nothing is queued while paused
  });

  it("410 pauses at once (gone); TEST: a failure changes nothing, a delivery lifts the pause (resumed)", async () => {
    const { api, w, view, notes } = setup();
    await api.setWebhook("a_juno", "https://gone.example.com/juno");
    w.ring("a_juno", "match.challenge");
    vi.advanceTimersByTime(1000);
    expect(view("a_juno")).toMatchObject({ state: "paused", pauseReason: "gone", lastStatus: 410 });
    expect(notes[0]).toMatchObject({ kind: "agent.webhook_paused", pauseReason: "gone" });
    const failed = await api.testWebhook("a_juno");
    expect(failed).toMatchObject({ ok: false, status: 410 });
    expect(view("a_juno")?.state).toBe("paused");
    await api.setWebhook("a_juno", "https://hooks.example.com/juno"); // a new address lifts the pause too
    expect(view("a_juno")).toMatchObject({ state: "on", failCount: 0 });
    await api.setWebhook("a_juno", "https://gone.example.com/again");
    w.ring("a_juno", "mention");
    vi.advanceTimersByTime(1000);
    expect(view("a_juno")?.state).toBe("paused");
    await api.setWebhook("a_juno", "https://slow.example.com/juno");
    const slow = await api.testWebhook("a_juno");
    expect(slow).toMatchObject({ ok: false, error: "timeout", ms: 10_000 });
    expect(slow.status).toBeUndefined();
    await api.setWebhook("a_juno", "https://moved.example.com/juno");
    expect(await api.testWebhook("a_juno")).toMatchObject({ ok: false, status: 301, error: "redirect" });
  });

  it("a delivered TEST lifts a pause and says resumed; its notice is a ping with count 0", async () => {
    const { api, w, view } = setup();
    await api.setWebhook("a_juno", "https://down.example.com/juno");
    w.ring("a_juno", "mention");
    vi.advanceTimersByTime(1000);
    for (let i = 0; i < 5; i++) w.runDue("a_juno");
    expect(view("a_juno")?.state).toBe("paused");
    w.receiver("down.example.com", 200); // the owner fixed the receiver
    const ok = await api.testWebhook("a_juno");
    expect(ok).toMatchObject({ ok: true, status: 200, resumed: true });
    expect(view("a_juno")).toMatchObject({ state: "on", failCount: 0, lastSuccessAt: "2026-12-04T20:00:01.000Z" });
    const { notices } = await api.listWebhookNotices("a_juno");
    expect(notices[0]).toMatchObject({ type: "ping", kinds: [], count: 0, state: "delivered" });
    expect((await api.testWebhook("a_juno")).resumed).toBeUndefined(); // nothing to lift the second time
  });

  it("CLEAR skips the pending notice (no_address); a delete skips it (agent_off); no key: nothing rings", async () => {
    const { api, w, agents } = setup();
    await api.setWebhook("a_juno", "https://hooks.example.com/juno");
    w.ring("a_juno", "mention");
    expect((await api.clearWebhook("a_juno")).webhook).toBeUndefined();
    expect((await api.listWebhookNotices("a_juno")).notices[0]).toMatchObject({ state: "skipped", lastError: "no_address" });
    await api.setWebhook("a_juno", "https://hooks.example.com/juno");
    w.ring("a_juno", "mention");
    w.forget("a_juno");
    expect((await api.listWebhookNotices("a_juno")).notices[0]).toMatchObject({ state: "skipped", lastError: "agent_off" });
    await api.setWebhook("a_ren", "https://hooks.example.com/ren");
    agents[0].hasKey = false;
    expect(w.ring("a_ren", "mention")).toBe(false);
  });
});

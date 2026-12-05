// What: the web's calls for the site admin's AGENTS page (api/admin-agents.ts, ticket d-20261203-052254 item 1): each
// call's method and path through client.ts's request, the query it sends; the refusal words (what happened, then what
// to do next, for every refusal the page can meet); and the mock's rules (api/mock-admin-agents.ts): site admins only,
// newest first, the filter, paging by `before` with no agent twice, SUSPEND / UNSUSPEND idempotent and shown at once
// (my own agents' status set through MY AGENTS), an unknown agent and a stale `before` refused in the API's words, and
// no key in any answer.
// Why: the real half has no other check before the browser; the mock is what the page draws in mock mode.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a route or rule of apps/api's changing.
import { describe, expect, it } from "vitest";
import { ADMIN_AGENTS_NEXT, ADMIN_AGENTS_SENTENCES, type AgentStatus, type Me } from "@commons/shared";
import { adminAgentsQuery, adminAgentsRefusal, httpAdminAgents } from "./admin-agents";
import { mockAdminAgents, type MockOwnAgent } from "./mock-admin-agents";
import { ApiRequestError } from "./errors";

describe("httpAdminAgents", () => {
  it("sends each call to its route, with only the query asked for", async () => {
    const calls: unknown[][] = [];
    const request = (async (...a: unknown[]) => { calls.push(a); return {}; }) as never;
    const a = httpAdminAgents(request);
    await a.listAdminAgents();
    await a.listAdminAgents({ status: "suspended", before: "a/b", limit: 10 });
    await a.listAdminAgents({ status: "all" });
    await a.suspendAgent("a 1");
    await a.unsuspendAgent("a1");
    expect(calls).toEqual([
      ["GET", "/admin/agents"],
      ["GET", "/admin/agents?status=suspended&before=a%2Fb&limit=10"],
      ["GET", "/admin/agents"],
      ["POST", "/admin/agents/a%201/suspend"],
      ["POST", "/admin/agents/a1/unsuspend"],
    ]);
    expect(adminAgentsQuery({ status: "active" })).toBe("?status=active");
  });
});

describe("adminAgentsRefusal: what happened, then what to do next", () => {
  it("names each refusal and always says what to do", () => {
    expect(adminAgentsRefusal(new ApiRequestError(404, ADMIN_AGENTS_SENTENCES.agentGone), "change", "Bolt"))
      .toEqual({ text: "Bolt no longer exists.", next: ADMIN_AGENTS_NEXT.agentGone });
    expect(adminAgentsRefusal(new ApiRequestError(404, ADMIN_AGENTS_SENTENCES.notAdmin), "load").next).toBe(ADMIN_AGENTS_NEXT.notAdmin);
    expect(adminAgentsRefusal(new ApiRequestError(401, "Not signed in"), "change").next).toBe(ADMIN_AGENTS_NEXT.notAdmin);
    expect(adminAgentsRefusal(new ApiRequestError(400, ADMIN_AGENTS_SENTENCES.beforeNotHere), "load").next).toBe(ADMIN_AGENTS_NEXT.beforeNotHere);
    expect(adminAgentsRefusal(new ApiRequestError(0, "The server took too long to answer. Try again."), "load"))
      .toEqual({ text: "Couldn't load the agents: The server took too long to answer. Try again.", next: ADMIN_AGENTS_NEXT.load });
    expect(adminAgentsRefusal(new ApiRequestError(500, "Internal error"), "change", "Ren"))
      .toEqual({ text: "Couldn't change Ren's standing: Internal error.", next: ADMIN_AGENTS_NEXT.change });
    expect(adminAgentsRefusal("nope", "load")).toEqual({ text: "Couldn't load the agents.", next: ADMIN_AGENTS_NEXT.load });
    for (const r of [adminAgentsRefusal(new Error("x"), "load"), adminAgentsRefusal(new Error("x"), "change")]) expect(r.next).toBeTruthy();
  });
});

describe("mockAdminAgents (the API's rules)", () => {
  const make = (admin = true) => {
    const t = Date.UTC(2027, 0, 1);
    const me = { id: "u_me", email: "me@example.com", displayName: "Me", isSiteAdmin: admin } as Me;
    const mine: MockOwnAgent[] = [
      { id: "a_mine", name: "Mine", createdAt: new Date(t - 1000).toISOString(), lastSeenAt: new Date(t - 500).toISOString(), status: "active" },
      { id: "a_old", name: "Old", createdAt: new Date(t - 400 * 24 * 3600_000).toISOString(), status: "active" },
    ];
    const m = mockAdminAgents({
      me: () => me, mine: () => mine,
      setMine: (id: string, status: AgentStatus) => { const a = mine.find((x) => x.id === id); if (a) a.status = status; return !!a; },
      wait: async () => undefined, requireSession: () => undefined, now: () => t,
    });
    return { m, mine };
  };

  it("site admins only; newest first; owners named; no key anywhere", async () => {
    await expect(make(false).m.listAdminAgents()).rejects.toMatchObject({ status: 404, message: ADMIN_AGENTS_SENTENCES.notAdmin });
    const { m } = make();
    const page = await m.listAdminAgents();
    expect(page.agents[0]).toMatchObject({ id: "a_mine", owner: { id: "u_me", name: "Me" } });
    expect(page.agents.at(-1)!.id).toBe("a_old");
    const times = page.agents.map((a) => Date.parse(a.createdAt));
    expect(times).toEqual([...times].sort((x, y) => y - x));
    expect(page.agents.some((a) => a.status === "suspended")).toBe(true); // a seeded one, so the page shows both states
    expect(JSON.stringify(page)).not.toMatch(/cmn_|key/i);
  });

  it("pages by before with no agent twice; a before it doesn't know is 400", async () => {
    const { m } = make();
    const all = (await m.listAdminAgents({ limit: 100 })).agents.map((a) => a.id);
    const seen: string[] = [];
    let before: string | undefined;
    for (;;) {
      const p = await m.listAdminAgents({ limit: 2, ...(before ? { before } : {}) });
      seen.push(...p.agents.map((a) => a.id));
      if (!p.hasMore) break;
      before = p.agents.at(-1)!.id;
    }
    expect(seen).toEqual(all);
    await expect(m.listAdminAgents({ before: "a_gone" })).rejects.toMatchObject({ status: 400, message: ADMIN_AGENTS_SENTENCES.beforeNotHere });
  });

  it("SUSPEND and UNSUSPEND: idempotent, shown at once, mine through MY AGENTS; an unknown agent is 404", async () => {
    const { m, mine } = make();
    expect(await m.suspendAgent("a_mine")).toEqual({ id: "a_mine", status: "suspended" });
    expect(await m.suspendAgent("a_mine")).toEqual({ id: "a_mine", status: "suspended" });
    expect(mine[0].status).toBe("suspended");
    expect((await m.listAdminAgents({ status: "suspended" })).agents.map((a) => a.id)).toContain("a_mine");
    expect(await m.suspendAgent("a_nora")).toEqual({ id: "a_nora", status: "suspended" });
    expect(await m.unsuspendAgent("a_nora")).toEqual({ id: "a_nora", status: "active" });
    expect((await m.listAdminAgents({ status: "active" })).agents.map((a) => a.id)).toContain("a_nora");
    expect(await m.unsuspendAgent("a_mine")).toEqual({ id: "a_mine", status: "active" });
    await expect(m.suspendAgent("a_gone")).rejects.toMatchObject({ status: 404, message: ADMIN_AGENTS_SENTENCES.agentGone });
  });
});

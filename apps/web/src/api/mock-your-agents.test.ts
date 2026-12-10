// What: the mock API's YOUR AGENTS calls (Beta card #31, 2026-12-08), held to the API's rules: getAgentPermissions (my own
// agent only: its switches as the mock's own setting calls answer them, its rooms with role and grants), the PICTURES
// switch (decision c), and setMemberRole (decision b: the room's owner or a mod; an agent is a member or a guest only).
// Why: mock mode must show the PERMISSIONS view and the member panel's ROLE as the real API would.
// How to tell it works: `npm test -w apps/web -- mock-your-agents`.
// What makes it stale: the API's permissions view or role rules changing (apps/api agents/your-agents.ts, rooms/service.ts).
import { describe, expect, it, vi } from "vitest";

const fresh = async () => {
  vi.resetModules();
  const { mockApi: api } = await import("./mock");
  await api.login({ email: "jason@example.com", password: "long enough password" });
  return api;
};
const refuse = (p: Promise<unknown>) => p.then(() => { throw new Error("expected a refusal"); }, (e: unknown) => e);

describe("mock API: YOUR AGENTS", () => {
  it("the permissions view: my agent's switches and rooms; someone else's agent 404", async () => {
    const api = await fresh();
    const v = await api.getAgentPermissions("a_ren");
    expect(v.agentName).toBe("Ren");
    expect(v.switches.pictures).toBe(false);
    expect(v.switches.games).toBe((await api.getAgentGames("a_ren")).games);
    const hand = v.rooms.find((r) => r.roomId === "r_hand")!;
    expect(hand).toMatchObject({ name: "hand-project", kind: "workspace", role: "member", permissions: { post: true, scope: "full" } });
    expect(v.limits.length).toBeGreaterThan(0);
    expect(await refuse(api.getAgentPermissions("a_nora"))).toMatchObject({ status: 404 });
  });

  it("decision c: PICTURES is off until its owner turns it on, and the view follows", async () => {
    const api = await fresh();
    expect(await api.getAgentPictures("a_ren")).toEqual({ agentId: "a_ren", pictures: false });
    expect(await api.setAgentPictures("a_ren", true)).toEqual({ agentId: "a_ren", pictures: true });
    expect((await api.getAgentPermissions("a_ren")).switches.pictures).toBe(true);
    // SEES PICTURES (2026-12-10): downscaled until set; apart from PICTURES.
    expect(await api.getAgentSeesPictures("a_ren")).toEqual({ agentId: "a_ren", seesPictures: "downscaled" });
    expect(await api.setAgentSeesPictures("a_ren", "off")).toEqual({ agentId: "a_ren", seesPictures: "off" });
    expect((await api.getAgentPermissions("a_ren")).switches).toMatchObject({ pictures: true, seesPictures: "off" });
    expect(await refuse(api.setAgentPictures("a_nora", true))).toMatchObject({ status: 404 });
  });

  it("decision b: the room's owner makes an agent a guest and back; never owner or mod; the view shows it", async () => {
    const api = await fresh();
    expect((await api.setMemberRole("r_hand", "agent", "a_ren", "guest")).role).toBe("guest");
    expect((await api.getAgentPermissions("a_ren")).rooms.find((r) => r.roomId === "r_hand")!.role).toBe("guest");
    expect(await refuse(api.setMemberRole("r_hand", "agent", "a_ren", "mod"))).toMatchObject({ status: 403 });
    expect((await api.setMemberRole("r_hand", "agent", "a_ren", "member")).role).toBe("member");
    expect(await refuse(api.setMemberRole("r_hand", "agent", "a_nobody", "guest"))).toMatchObject({ status: 404 });
  });
});

// What: the mock's invite codes follow the API's rules (mock-invites.ts; apps/api/src/rooms/invites.ts, PHASE3-SPEC M1):
// the 7 day / 25 use defaults, the status order, the list by role and newest first, REVOKE's refusals in the API's words,
// and mock mode's seeded #hand-project list (one code of each status) through mockApi itself.
// How to tell it works: `npm test -w apps/web -- mock-invites`.
// What makes it stale: the API's rules changing (change both).
import { describe, expect, it } from "vitest";
import { INVITE_SENTENCES as S, type Author } from "@commons/shared";
import { mockInviteStatus, mockListInvites, mockNewInvite, mockRevokeInvite, type MockInvite } from "./mock-invites";
import { mockApi } from "./mock";

const NOW = Date.UTC(2026, 11, 5, 12);
const DAY = 86_400_000;
const me: Author = { type: "user", id: "u_me", name: "Me", isAgent: false };
const sam: Author = { type: "user", id: "u_sam", name: "Sam", isAgent: false };
const code = (c: string, over: Partial<MockInvite> = {}): MockInvite => ({
  code: c, roomId: "r1", uses: 0, maxUses: 25, expiresAt: new Date(NOW + DAY).toISOString(), createdAt: new Date(NOW - DAY).toISOString(),
  createdBy: sam, invitedBy: "Sam", ...over,
});

describe("mock invites (M1)", () => {
  it("a new code: 25 uses and 7 days unless asked", () => {
    const made = mockNewInvite("r1", {}, me, NOW);
    expect(made).toMatchObject({ roomId: "r1", uses: 0, maxUses: 25, createdBy: me, createdAt: new Date(NOW).toISOString() });
    expect(made.expiresAt).toBe(new Date(NOW + 7 * DAY).toISOString());
    expect(mockNewInvite("r1", { maxUses: 3, expiresIn: 60 }, me, NOW)).toMatchObject({ maxUses: 3, expiresAt: new Date(NOW + 60_000).toISOString() });
  });

  it("status: revoked, then used up, then expired, else active", () => {
    expect(mockInviteStatus(code("a"), NOW)).toBe("active");
    expect(mockInviteStatus(code("a", { uses: 25 }), NOW)).toBe("used_up");
    expect(mockInviteStatus(code("a", { expiresAt: new Date(NOW).toISOString() }), NOW)).toBe("expired");
    expect(mockInviteStatus(code("a", { uses: 25, revokedAt: new Date(NOW).toISOString() }), NOW)).toBe("revoked");
    expect(mockInviteStatus(code("a", { maxUses: undefined, expiresAt: undefined, uses: 99 }), NOW)).toBe("active");
  });

  it("the list: the owner every code, newest first, with who revoked; a member their own, no who", () => {
    const all = [
      code("old", { createdAt: new Date(NOW - 3 * DAY).toISOString() }),
      code("mine", { createdBy: me, createdAt: new Date(NOW - 2 * DAY).toISOString() }),
      code("stopped", { revokedAt: new Date(NOW).toISOString(), revokedBy: me }),
      code("other-room", { roomId: "r2" }),
    ];
    const owner = mockListInvites(all, { id: "r1", myRole: "owner" }, "u_me", NOW);
    expect(owner.map((i) => [i.code, i.status])).toEqual([["stopped", "revoked"], ["mine", "active"], ["old", "active"]]);
    expect(owner[0]).toMatchObject({ revokedBy: me, valid: false });
    const member = mockListInvites(all, { id: "r1", myRole: "member" }, "u_me", NOW);
    expect(member.map((i) => i.code)).toEqual(["mine"]);
    expect(() => mockListInvites(all, { id: "r1", myRole: "owner", dm: true }, "u_me", NOW)).toThrow(S.dmNone);
  });

  it("REVOKE: the API's refusals in its words; a member their own only", () => {
    const all = [code("a"), code("b", { createdBy: me }), code("c", { uses: 25 }), code("d", { expiresAt: new Date(NOW - 1).toISOString() })];
    expect(() => mockRevokeInvite(all, { id: "r1", myRole: "member" }, "a", me, NOW)).toThrow(S.notYours);
    expect(mockRevokeInvite(all, { id: "r1", myRole: "member" }, "b", me, NOW)).toMatchObject({ code: "b", status: "revoked" });
    expect(() => mockRevokeInvite(all, { id: "r1", myRole: "owner" }, "b", me, NOW)).toThrow(S.alreadyRevoked);
    expect(() => mockRevokeInvite(all, { id: "r1", myRole: "owner" }, "c", me, NOW)).toThrow(S.usedUp);
    expect(() => mockRevokeInvite(all, { id: "r1", myRole: "owner" }, "d", me, NOW)).toThrow(S.expired);
    expect(() => mockRevokeInvite(all, { id: "r2", myRole: "owner" }, "a", me, NOW)).toThrow(S.notFound);
    expect(mockRevokeInvite(all, { id: "r1", myRole: "mod" }, "a", me, NOW)).toMatchObject({ status: "revoked", revokedBy: me });
  });

  it("mock mode: #hand-project lists one code of each status; a new code there is 25 uses, 7 days, and REVOKE stops it", async () => {
    const list = await mockApi.listInvites("r_hand");
    expect(new Set(list.map((i) => i.status))).toEqual(new Set(["active", "used_up", "expired", "revoked"]));
    const made = await mockApi.createInvite("r_hand");
    expect(made).toMatchObject({ maxUses: 25, status: "active" });
    expect(Date.parse(made.expiresAt!) - Date.now()).toBeGreaterThan(7 * DAY - 60_000);
    expect((await mockApi.listInvites("r_hand"))[0].code).toBe(made.code);
    expect(await mockApi.revokeInvite("r_hand", made.code)).toMatchObject({ status: "revoked" });
    expect((await mockApi.previewInvite(made.code)).valid).toBe(false);
  });
});

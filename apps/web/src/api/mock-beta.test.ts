// What: the mock API follows the closed beta gate's rules (mock-beta.ts): in invite mode a sign-up needs a code minted
// on /admin/invites (one use is one sign-up; revoked, used-up, wrong or missing codes and a taken email all get the API's
// one sentence), open mode is as before; the mock's Jason is a site admin; reports: required text, at most 2000
// characters, five an hour, listed and closed as the API does.
// Why: "Mock mode follows the rules": the pages are clicked through on the mock as on the real API.
// How to tell it works: `npm test -w apps/web`; written before mock-beta.ts existed.
// What makes it stale: the API's rules changing (beta-gate.test.ts and reports.test.ts there).
import { afterEach, describe, expect, it } from "vitest";
import { INVITE_CODE_INVALID, TERMS_VERSION } from "@commons/shared";
import { mockApi } from "./mock";
import { setMockSignupMode } from "./mock-beta";
import { ApiRequestError } from "./errors";

const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof ApiRequestError ? { status: e.status, message: e.message } : { status: 0, message: String(e) };
  }
  return null;
};
const form = (inviteCode?: string, email = `m${Math.random()}@example.com`) => ({ email, password: "long enough password", displayName: "Friend", inviteCode, birthYear: 1990, hadBirthday: true, acceptTerms: TERMS_VERSION });

afterEach(() => setMockSignupMode("open"));

describe("mock: closed beta gate", () => {
  it("open by default; invite mode needs a minted code, once; wrong, missing and revoked codes and a taken email get the one sentence", async () => {
    expect(await mockApi.signupMode()).toEqual({ mode: "open", terms: true }); // the terms gate (2026-12-06): the mock shows the box
    expect(await refusal(mockApi.signup(form()))).toBeNull();
    setMockSignupMode("invite");
    expect(await mockApi.signupMode()).toEqual({ mode: "invite", terms: true });
    const me = await mockApi.me();
    expect(me.isSiteAdmin).toBe(true);
    const { code, invite } = await mockApi.createSiteInvite({ uses: 1, note: "for a friend" });
    expect(code).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
    const bad = { status: 400, message: INVITE_CODE_INVALID };
    expect(await refusal(mockApi.signup(form()))).toEqual(bad);
    expect(await refusal(mockApi.signup(form("ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ")))).toEqual(bad);
    expect(await refusal(mockApi.signup(form(code, "taken@example.com")))).toEqual(bad);
    expect(await refusal(mockApi.signup(form(code.toLowerCase())))).toBeNull();
    expect(await refusal(mockApi.signup(form(code)))).toEqual(bad);
    const listed = (await mockApi.listSiteInvites()).find((i) => i.id === invite.id)!;
    expect(listed).toMatchObject({ uses: 1, usesLeft: 0, state: "used", note: "for a friend" });
    expect(JSON.stringify(await mockApi.listSiteInvites())).not.toContain(code);
    const other = await mockApi.createSiteInvite({ uses: 2 });
    expect((await mockApi.revokeSiteInvite(other.invite.id)).state).toBe("revoked");
    expect(await refusal(mockApi.signup(form(other.code)))).toEqual(bad);
    expect(await refusal(mockApi.createSiteInvite({ uses: 0 }))).toEqual({ status: 400, message: "uses must be between 1 and 100" });
  });

  it("reports: required, at most 2000 characters, five an hour; the admin lists and closes them", async () => {
    expect(await refusal(mockApi.sendReport({ body: "  " }))).toEqual({ status: 400, message: "Say what happened" });
    expect(await refusal(mockApi.sendReport({ body: "x".repeat(2001) }))).toEqual({ status: 400, message: "Reports max out at 2000 characters" });
    const sent = await mockApi.sendReport({ body: "the bell froze", page: "/r/r_work?x=1", appVersion: "dev" });
    for (let i = 0; i < 4; i++) await mockApi.sendReport({ body: `more ${i}` });
    expect((await refusal(mockApi.sendReport({ body: "sixth" })))?.status).toBe(429);
    const open = (await mockApi.listReports("open")).reports;
    expect(open[open.length - 1]).toMatchObject({ id: sent.id, body: "the bell froze", page: "/r/r_work", appVersion: "dev" });
    const closed = await mockApi.closeReport(sent.id);
    expect(closed.closedAt).toBeTruthy();
    expect((await mockApi.listReports("open")).reports.map((r) => r.id)).not.toContain(sent.id);
    expect((await mockApi.listReports("closed")).reports.map((r) => r.id)).toContain(sent.id);
  });
});

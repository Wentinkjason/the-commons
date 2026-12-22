// What: the web's calls for decision 11 (api/account.ts; owner decisions 2026-12-04): each route's method and path
// through client.ts's request; the refusal words (the API's sentence, then a next step in plain words); and the mock's
// rules (api/mock-account.ts): the current password asked once one is set, the same one twice and a short one refused,
// ten wrong then 429; a site admin's code for a person the mock knows, shown once, a newer code replacing the older,
// unknown emails 404 in words; the reset's one refusal for every kind of wrong, once only, then the new password needed
// at sign-in; SIGN OUT EVERYWHERE and a reset of my own account sign this tab out.
// Why: the real half has no other check before the browser; the mock is what every page draws in mock mode.
// The Admin home (2026-12-05, ticket d-20261205-233802): the list of codes that still work, its route, and the mock's
// rules (admins only, newest first, used, expired and replaced codes left out, never a code).
// How to tell it works: `npm test -w apps/web`. What makes it stale: a route or rule of apps/api's changing.
import { describe, expect, it } from "vitest";
import { ACCOUNT_NEXT, ACCOUNT_SENTENCES, DATA_EXPORT_FORMAT, DATA_EXPORT_SENTENCES, DATA_EXPORTS_PER_DAY, RESET_CODE_HOURS, type Me } from "@commons/shared";
import { accountRefusal, fetchDownload, filenameOf, httpAccount } from "./account";
import { mockAccount } from "./mock-account";
import { ApiRequestError } from "./errors";

describe("httpAccount", () => {
  it("sends each call to its route", async () => {
    const calls: unknown[][] = [];
    const request = (async (...a: unknown[]) => { calls.push(a); return {}; }) as never;
    const a = httpAccount(request);
    await a.changePassword({ currentPassword: "old password!", newPassword: "new password!" });
    await a.logoutEverywhere();
    await a.makeResetCode({ email: "sam@example.com" });
    await a.resetWithCode({ email: "sam@example.com", code: "AAAAA", newPassword: "new password!" });
    await a.listResetCodes();
    await a.revokeResetCode("rc_1");
    expect(calls).toEqual([
      ["POST", "/me/password", { currentPassword: "old password!", newPassword: "new password!" }],
      ["POST", "/auth/logout-all"],
      ["POST", "/admin/password-resets", { email: "sam@example.com" }],
      ["POST", "/auth/reset", { email: "sam@example.com", code: "AAAAA", newPassword: "new password!" }],
      ["GET", "/admin/password-resets"],
      ["POST", "/admin/password-resets/rc_1/revoke"],
    ]);
  });
});

describe("accountRefusal: the API's sentence and what to do next", () => {
  it("pairs each sentence with its next step; a 429 says the wait is only a wait", () => {
    expect(accountRefusal(new ApiRequestError(400, ACCOUNT_SENTENCES.currentWrong))).toEqual({ text: `${ACCOUNT_SENTENCES.currentWrong}.`, next: ACCOUNT_NEXT.currentWrong });
    expect(accountRefusal(new ApiRequestError(400, ACCOUNT_SENTENCES.resetRefused)).next).toBe(ACCOUNT_NEXT.resetRefused);
    expect(accountRefusal(new ApiRequestError(404, ACCOUNT_SENTENCES.noAccount)).next).toBe(ACCOUNT_NEXT.noAccount);
    expect(accountRefusal(new ApiRequestError(429, ACCOUNT_SENTENCES.resetTooFast))).toEqual({ text: `${ACCOUNT_SENTENCES.resetTooFast}.`, next: ACCOUNT_NEXT.tooFast });
    expect(accountRefusal(new ApiRequestError(400, "Passwords need at least 10 characters"))).toEqual({ text: "Passwords need at least 10 characters" });
    expect(accountRefusal("nope", "Couldn't.")).toEqual({ text: "Couldn't." });
  });
});

describe("mockAccount (the API's rules)", () => {
  const make = (admin = true) => {
    let signedOut = 0;
    let t = Date.UTC(2027, 0, 1);
    const me = { id: "u_me", email: "me@example.com", displayName: "Me", isSiteAdmin: admin } as Me;
    const m = mockAccount({
      me: () => me, others: [{ id: "u_sam", name: "Sam", email: "sam@example.com" }],
      signOut: () => { signedOut++; }, requireSession: () => undefined, wait: async () => undefined, now: () => t,
    });
    return { ...m, signedOut: () => signedOut, later: (ms: number) => { t += ms; } };
  };
  const refusedWith = async (p: Promise<unknown>, status: number, text?: string) => {
    const err = await p.then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect((err as ApiRequestError).status).toBe(status);
    if (text) expect((err as ApiRequestError).message).toBe(text);
  };

  it("change password: the cheap refusals, then the current one is asked; the new one is needed at sign-in", async () => {
    const m = make();
    await refusedWith(m.api.changePassword({ currentPassword: "anything long", newPassword: "short" }), 400);
    await refusedWith(m.api.changePassword({ currentPassword: "same password", newPassword: "same password" }), 400, ACCOUNT_SENTENCES.samePassword);
    expect(m.loginAllowed("me@example.com", "any old password")).toBe(true);
    await m.api.changePassword({ currentPassword: "first password", newPassword: "second password" });
    expect(m.loginAllowed("me@example.com", "first password")).toBe(false);
    expect(m.loginAllowed("ME@example.com ", "second password")).toBe(true);
    await refusedWith(m.api.changePassword({ currentPassword: "first password", newPassword: "third password" }), 400, ACCOUNT_SENTENCES.currentWrong);
    for (let i = 0; i < 9; i++) await refusedWith(m.api.changePassword({ currentPassword: `wrong one ${i}`, newPassword: "third password" }), 400);
    await refusedWith(m.api.changePassword({ currentPassword: "second password", newPassword: "third password" }), 429, ACCOUNT_SENTENCES.changeTooFast);
    m.later(15 * 60 * 1000 + 1);
    await m.api.changePassword({ currentPassword: "second password", newPassword: "third password" });
  });

  it("sign out everywhere signs this tab out", async () => {
    const m = make();
    await m.api.logoutEverywhere();
    expect(m.signedOut()).toBe(1);
  });

  it("a code: admins only, for someone known; a newer code replaces the older; once; expires; the one refusal", async () => {
    await refusedWith(make(false).api.makeResetCode({ email: "sam@example.com" }), 404);
    const m = make();
    await refusedWith(m.api.makeResetCode({ email: "nobody@example.com" }), 404, ACCOUNT_SENTENCES.noAccount);
    const old = await m.api.makeResetCode({ email: " SAM@example.com" });
    const made = await m.api.makeResetCode({ email: "sam@example.com" });
    expect(made.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
    expect(made.user).toEqual({ id: "u_sam", name: "Sam", email: "sam@example.com" });
    expect(new Date(made.expiresAt).getTime()).toBe(Date.UTC(2027, 0, 1) + RESET_CODE_HOURS * 3600_000);
    const body = (code: string, email = "sam@example.com") => ({ email, code, newPassword: "a new password" });
    await refusedWith(m.api.resetWithCode(body(old.code)), 400, ACCOUNT_SENTENCES.resetRefused);
    await refusedWith(m.api.resetWithCode(body(made.code, "me@example.com")), 400, ACCOUNT_SENTENCES.resetRefused);
    await m.api.resetWithCode(body(made.code.toLowerCase().replace(/-/g, " ")));
    await refusedWith(m.api.resetWithCode(body(made.code)), 400, ACCOUNT_SENTENCES.resetRefused);
    const late = await m.api.makeResetCode({ email: "sam@example.com" });
    m.later(RESET_CODE_HOURS * 3600_000);
    await refusedWith(m.api.resetWithCode(body(late.code)), 400, ACCOUNT_SENTENCES.resetRefused);
    expect(m.signedOut()).toBe(0); // Sam's reset ends Sam's sessions, not mine
  });

  it("the list (the Admin home): admins only; the codes that still work, newest first; never a code", async () => {
    await refusedWith(make(false).api.listResetCodes(), 404, "Not found");
    const m = make();
    expect(await m.api.listResetCodes()).toEqual({ codes: [], more: false });
    const sam = await m.api.makeResetCode({ email: "sam@example.com" });
    m.later(1000);
    const mine = await m.api.makeResetCode({ email: "me@example.com" });
    const list = await m.api.listResetCodes();
    expect(list.codes.map((c) => c.user.email)).toEqual(["me@example.com", "sam@example.com"]);
    expect(list.codes[1]).toEqual({
      id: expect.any(String), user: { id: "u_sam", name: "Sam", email: "sam@example.com" }, createdBy: { id: "u_me", name: "Me" },
      createdAt: new Date(Date.UTC(2027, 0, 1)).toISOString(), expiresAt: sam.expiresAt,
    });
    expect(JSON.stringify(list)).not.toContain(sam.code.replace(/-/g, ""));
    expect(JSON.stringify(list)).not.toContain(mine.code);
    await m.api.makeResetCode({ email: "sam@example.com" }); // replaces Sam's
    await m.api.resetWithCode({ email: "me@example.com", code: mine.code, newPassword: "my new password" }); // used
    expect((await m.api.listResetCodes()).codes.map((c) => c.user.email)).toEqual(["sam@example.com"]);
    m.later(RESET_CODE_HOURS * 3600_000);
    expect((await m.api.listResetCodes()).codes).toEqual([]);
  });

  it("card #20, revoke (the mock as the API): admins only; gone from the list; never resets; again the same; used 409; unknown 404", async () => {
    const m = make();
    const sam = await m.api.makeResetCode({ email: "sam@example.com" });
    const [view] = (await m.api.listResetCodes()).codes;
    await refusedWith(make(false).api.revokeResetCode(view.id), 404, "Not found");
    const revoked = await m.api.revokeResetCode(view.id);
    expect(revoked).toEqual({ ...view, revokedAt: new Date(Date.UTC(2027, 0, 1)).toISOString() });
    expect(JSON.stringify(revoked)).not.toContain(sam.code.replace(/-/g, ""));
    expect((await m.api.listResetCodes()).codes).toEqual([]);
    await refusedWith(m.api.resetWithCode({ email: "sam@example.com", code: sam.code, newPassword: "a new password" }), 400, ACCOUNT_SENTENCES.resetRefused);
    m.later(1000);
    expect(await m.api.revokeResetCode(view.id)).toEqual(revoked);
    await refusedWith(m.api.revokeResetCode("rc_nope"), 404, ACCOUNT_SENTENCES.resetCodeNotFound);
    const again = await m.api.makeResetCode({ email: "sam@example.com" });
    const [fresh] = (await m.api.listResetCodes()).codes;
    await m.api.resetWithCode({ email: "sam@example.com", code: again.code, newPassword: "a new password" });
    await refusedWith(m.api.revokeResetCode(fresh.id), 409, ACCOUNT_SENTENCES.resetCodeUsed);
  });

  it("my own reset: the new password is needed at sign-in and this tab is signed out; ten refusals, then 429", async () => {
    const m = make();
    const made = await m.api.makeResetCode({ email: "me@example.com" });
    await m.api.resetWithCode({ email: "me@example.com", code: made.code, newPassword: "my new password" });
    expect(m.signedOut()).toBe(1);
    expect(m.loginAllowed("me@example.com", "any old password")).toBe(false);
    expect(m.loginAllowed("me@example.com", "my new password")).toBe(true);
    for (let i = 0; i < 10; i++) await refusedWith(m.api.resetWithCode({ email: "me@example.com", code: "AAAAA", newPassword: "my new password" }), 400);
    await refusedWith(m.api.resetWithCode({ email: "me@example.com", code: "AAAAA", newPassword: "my new password" }), 429, ACCOUNT_SENTENCES.resetTooFast);
  });
});

// DOWNLOAD MY DATA (2026-12-22): the route and body, the file's name, the refusals as the API sends them, the words the
// page shows for each, and the mock's rules.
describe("DOWNLOAD MY DATA (exportMyData)", () => {
  const answer = (status: number, body: string, headers: Record<string, string> = {}) =>
    new Response(body, { status, headers: { "content-type": "application/json", ...headers } });

  it("POSTs the password to /me/export with the session's header, and hands back the file under the API's name", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return answer(200, '{"complete":true}', { "content-disposition": 'attachment; filename="commons-my-data-2026-12-22.json"' });
    }) as unknown as typeof fetch;
    const a = httpAccount((async () => undefined) as never, fetchDownload("/api/v1", fetcher));
    const file = await a.exportMyData("my password!");
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe("/api/v1/me/export");
    expect(seen[0].init).toMatchObject({ method: "POST", credentials: "include", body: JSON.stringify({ password: "my password!" }) });
    expect((seen[0].init.headers as Record<string, string>)["X-Commons"]).toBe("1");
    expect(file.filename).toBe("commons-my-data-2026-12-22.json");
    expect(await file.blob.text()).toBe('{"complete":true}');
  });

  it("names the file for today when the API gave no name", () => {
    expect(filenameOf(null, new Date(Date.UTC(2027, 1, 3)))).toBe("commons-my-data-2027-02-03.json");
    expect(filenameOf('attachment; filename="x.json"')).toBe("x.json");
  });

  it("turns a refusal into the API's sentence, with retryAfter, and a page that isn't JSON into plain words", async () => {
    const said = async (res: Response) => {
      const d = fetchDownload("", (async () => res) as unknown as typeof fetch);
      return d("/me/export", { password: "x" }).then(() => undefined, (e: unknown) => e as ApiRequestError);
    };
    const wrong = await said(answer(400, JSON.stringify({ error: ACCOUNT_SENTENCES.currentWrong })));
    expect([wrong!.status, wrong!.message]).toEqual([400, ACCOUNT_SENTENCES.currentWrong]);
    const many = await said(answer(429, JSON.stringify({ error: DATA_EXPORT_SENTENCES.tooMany, retryAfter: 3600 })));
    expect([many!.status, many!.message, many!.extra.retryAfter]).toEqual([429, DATA_EXPORT_SENTENCES.tooMany, 3600]);
    const proxy = await said(new Response("<html>bad gateway</html>", { status: 502 }));
    expect([proxy!.status, proxy!.message]).toEqual([502, "Couldn't make your file. Try again."]);
  });

  it("says each refusal with the right next step: a wrong password's, and none that blames guessing for the day's limit", () => {
    expect(accountRefusal(new ApiRequestError(400, ACCOUNT_SENTENCES.currentWrong)).next).toBe(ACCOUNT_NEXT.currentWrong);
    expect(accountRefusal(new ApiRequestError(429, DATA_EXPORT_SENTENCES.tooMany))).toEqual({ text: `${DATA_EXPORT_SENTENCES.tooMany}.` });
    expect(accountRefusal(new ApiRequestError(429, DATA_EXPORT_SENTENCES.underWay))).toEqual({ text: `${DATA_EXPORT_SENTENCES.underWay}.` });
    expect(accountRefusal(new ApiRequestError(429, ACCOUNT_SENTENCES.changeTooFast)).next).toBe(ACCOUNT_NEXT.tooFast);
  });

  it("the mock: the password asked, wrong ones counted with CHANGE PASSWORD's, three a day, a file of the API's shape", async () => {
    let t = Date.UTC(2027, 0, 1);
    const me = { id: "u_me", email: "me@example.com", displayName: "Me", isSiteAdmin: false as boolean } as Me;
    const m = mockAccount({ me: () => me, others: [], signOut: () => undefined, requireSession: () => undefined, wait: async () => undefined, now: () => t });
    await m.api.changePassword({ currentPassword: "first password", newPassword: "second password" });
    const wrong = await m.api.exportMyData("first password").then(() => undefined, (e: unknown) => e as ApiRequestError);
    expect(wrong?.message).toBe(ACCOUNT_SENTENCES.currentWrong);
    for (let i = 0; i < DATA_EXPORTS_PER_DAY; i++) {
      const file = await m.api.exportMyData("second password");
      const json = JSON.parse(await file.blob.text());
      expect(json).toMatchObject({ format: DATA_EXPORT_FORMAT, complete: true, sections: { account: { data: { email: "me@example.com" } } } });
      expect(file.filename).toBe("commons-my-data-2027-01-01.json");
    }
    const more = await m.api.exportMyData("second password").then(() => undefined, (e: unknown) => e as ApiRequestError);
    expect([more?.status, more?.message]).toEqual([429, DATA_EXPORT_SENTENCES.tooMany]);
    t += 24 * 3600_000 + 1;
    expect((await m.api.exportMyData("second password")).filename).toBe("commons-my-data-2027-01-02.json");
  });
});

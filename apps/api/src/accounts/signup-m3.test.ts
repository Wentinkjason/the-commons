// What: invite-mode sign-up's order (outside review 2026-12-02, M3). A display name claimName would refuse for its
// characters ("@", a bidi control, nothing visible) is refused before any argon2 work and before the code is looked at;
// a taken name (409, reached only past a good code) counts against the sign-up limiter like a bad code, so probing codes
// with a taken name is held to the same ten tries.
// Why: sign-up hashed the password and took the code before claimName looked at the name, and the route refunded the
// 409, so a good code told itself apart from a bad one for free, with an argon2 run nobody counted.
// How to tell it works: `npm test -w apps/api`; on the code before, the bad names each cost one argon2 run, and the
// taken-name tries never reach 429.
// What makes it stale: the sign-up limiter's numbers (LoginLimiter's default 10) or the order in accounts/service.ts
// signup changing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { siteInvites } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { LoginLimiter } from "./rate-limit.js";
import { PasswordWork } from "./password.js";
import { mintSiteInvite } from "../beta/site-invites.js";

class CountingWork extends PasswordWork {
  runs = 0;
  override async run<T>(job: () => Promise<T>): Promise<T> {
    this.runs++;
    return super.run(job);
  }
}

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => { await close?.(); });

let n = 0;
const signup = (app: ReturnType<typeof buildApp>, displayName: string, inviteCode: string) =>
  app.inject({
    method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
    payload: { email: `m3-${++n}-${Date.now()}@example.com`, password: "correct horse battery", displayName, inviteCode },
  });
const usesOf = async (id: string) => (await db.select({ uses: siteInvites.uses }).from(siteInvites).where(eq(siteInvites.id, id)))[0].uses;

describe("M3: invite-mode sign-up checks the name before the work and the code", () => {
  it("a name with \"@\", a bidi control or nothing visible: 400 in claimName's words, no argon2 run, the code untouched", async () => {
    const work = new CountingWork();
    const app = buildApp({ db, signupMode: "invite", passwordWork: work, badKeyLimiter: new LoginLimiter(100_000) });
    await app.ready();
    try {
      const { invite, code } = await mintSiteInvite(db, null, { uses: 1, note: "m3 names" }, Date.now());
      for (const name of ["Ren @ home", "evil‮eman", "ㅤㅤ"]) {
        const res = await signup(app, name, code);
        expect(res.statusCode, `${name}: ${res.body}`).toBe(400);
        expect(res.json().error).not.toBe("That invite code isn't valid");
      }
      expect(work.runs).toBe(0);
      expect(await usesOf(invite.id)).toBe(0);
      // The same code still works for a good name.
      expect((await signup(app, `Good Name ${n}`, code)).statusCode).toBe(201);
      expect(work.runs).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("a taken name past a good code counts like a bad code: the eleventh try in the window is 429", async () => {
    const app = buildApp({ db, signupMode: "invite", badKeyLimiter: new LoginLimiter(100_000) });
    await app.ready();
    try {
      const first = await mintSiteInvite(db, null, { uses: 1, note: "m3 holder" }, Date.now());
      const taken = `Taken Name ${++n}`;
      expect((await signup(app, taken, first.code)).statusCode).toBe(201);
      const { code } = await mintSiteInvite(db, null, { uses: 50, note: "m3 probe" }, Date.now());
      const codes: number[] = [];
      for (let i = 0; i < 11; i++) codes.push((await signup(app, taken, code)).statusCode);
      expect(codes.slice(0, 10)).toEqual(Array(10).fill(409));
      expect(codes[10]).toBe(429);
    } finally {
      await app.close();
    }
  });
});

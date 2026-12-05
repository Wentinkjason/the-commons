// What: the session cookie as production sends it (closed-beta checklist "fix before strangers", ticket
// d-20261203-052254 item 2). How the app decides: accounts/routes.ts sets the cookie `Secure` when the plugin's
// `secureCookies` option says so, else when NODE_ENV is exactly "production" (read once, when the app starts); HttpOnly,
// SameSite=Lax and Path=/ always. Production's NODE_ENV comes from infra/docker-compose.prod.yml (the api service) and
// apps/api/Dockerfile, both read here, so the test runs with the value production really has. In that configuration
// every cookie the API sets is `Secure; HttpOnly; SameSite=Lax; Path=/`: sign-up, sign-in, the slide when a session is
// renewed, and the clearing ones (sign-out, sign out everywhere, a stale cookie). And dev (dev-server.ts and the root
// docker-compose.yml set no NODE_ENV=production) still works over plain http: the cookie has no Secure, and a real http
// listener on 127.0.0.1 signs up, keeps the session and reads /me with it.
// Why: a session cookie without Secure goes out over plain http (a coffee-shop network sees it); without HttpOnly a
// script can read it; SameSite=Lax keeps other sites' forms from riding it (with the X-Commons header rule beside it).
// How to tell it works: `npm test -w apps/api` (PGlite; the dev half listens on an ephemeral 127.0.0.1 port).
// What makes it stale: the cookie gaining a __Host- name or a Domain, NODE_ENV leaving the compose file, or the app
// deciding Secure per request (then the production half must send X-Forwarded-Proto from the trusted proxy).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { sessions } from "../db/schema.js";
import { testDb } from "../testing/db.js";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const read = (p: string) => readFileSync(`${repo}${p}`, "utf8");

/** NODE_ENV as production sets it: the api service's environment in the prod compose file, and the image's ENV. */
function productionNodeEnv(): string {
  const compose = read("infra/docker-compose.prod.yml");
  const api = compose.slice(compose.indexOf("\n  api:"), compose.indexOf("\n  caddy:"));
  const fromCompose = /^\s+NODE_ENV:\s*"?([^"\s#]+)"?/m.exec(api)?.[1];
  const fromImage = /^ENV NODE_ENV=(\S+)/m.exec(read("apps/api/Dockerfile"))?.[1];
  expect(fromCompose, "infra/docker-compose.prod.yml api NODE_ENV").toBe("production");
  expect(fromImage, "apps/api/Dockerfile ENV NODE_ENV").toBe("production");
  return fromCompose!;
}

/** Build and start an app with NODE_ENV as given (the accounts plugin reads it when the app starts). */
async function appWithNodeEnv(db: Db, nodeEnv: string | undefined) {
  const was = process.env.NODE_ENV;
  if (nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = nodeEnv;
  try {
    const app = buildApp({ db, logger: false, sessionSweepMs: 0 });
    await app.ready();
    return app;
  } finally {
    process.env.NODE_ENV = was;
  }
}

/** The raw Set-Cookie line(s) for the session cookie, attributes split and lowercased by name. */
function sessionCookieLines(headers: Record<string, unknown>): { value: string; attrs: Map<string, string> }[] {
  const raw = headers["set-cookie"];
  const lines = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]) as string[];
  return lines.filter((l) => l.startsWith(`${SESSION_COOKIE}=`)).map((l) => {
    const [first, ...rest] = l.split(";").map((s) => s.trim());
    const attrs = new Map(rest.map((a) => { const [k, ...v] = a.split("="); return [k.toLowerCase(), v.join("=")] as [string, string]; }));
    return { value: first.slice(SESSION_COOKIE.length + 1), attrs };
  });
}

function expectProductionCookie(headers: Record<string, unknown>, what: string) {
  const lines = sessionCookieLines(headers);
  expect(lines.length, `${what}: one session Set-Cookie`).toBe(1);
  const { attrs } = lines[0];
  expect(attrs.has("secure"), `${what}: Secure`).toBe(true);
  expect(attrs.has("httponly"), `${what}: HttpOnly`).toBe(true);
  expect(attrs.get("samesite"), `${what}: SameSite`).toBe("Lax");
  expect(attrs.get("path"), `${what}: Path`).toBe("/");
  expect(attrs.has("domain"), `${what}: no Domain (host-only)`).toBe(false);
  return lines[0];
}

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => {
  await close?.();
});

let n = 0;
const fresh = () => ({ email: `cookie-${++n}-${Date.now()}@example.com`, password: "correct horse battery", displayName: `Cookie ${n}` });
const H = { "x-commons": "1" };

describe("the session cookie in production's configuration", () => {
  it("every cookie the API sets is Secure, HttpOnly, SameSite=Lax, Path=/: sign-up, sign-in, the slide, and every clearing", async () => {
    const app = await appWithNodeEnv(db, productionNodeEnv());
    try {
      const who = fresh();
      const up = await app.inject({ method: "POST", url: "/api/v1/auth/signup", headers: H, payload: who });
      expect(up.statusCode, up.body).toBe(201);
      const made = expectProductionCookie(up.headers, "sign-up");
      expect(Number(made.attrs.get("max-age"))).toBe(30 * 24 * 60 * 60);

      const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", headers: H, payload: { email: who.email, password: who.password } });
      expect(login.statusCode, login.body).toBe(200);
      const sid = expectProductionCookie(login.headers, "sign-in").value;

      // The slide: a session past its renewal point is renewed on the next request, and the cookie re-sent the same way.
      await db.update(sessions).set({ expiresAt: new Date(Date.now() + 60 * 60 * 1000) }).where(eq(sessions.userId, up.json().id));
      const slid = await app.inject({ method: "GET", url: "/api/v1/me", cookies: { [SESSION_COOKIE]: sid } });
      expect(slid.statusCode).toBe(200);
      expectProductionCookie(slid.headers, "the slide");

      // A cookie that is no session is cleared with the same attributes (a browser only replaces a cookie set alike).
      const stale = await app.inject({ method: "GET", url: "/api/v1/me", cookies: { [SESSION_COOKIE]: "x".repeat(43) } });
      expect(stale.statusCode).toBe(401);
      const cleared = expectProductionCookie(stale.headers, "a stale cookie cleared");
      expect(cleared.value).toBe("");

      const out = await app.inject({ method: "POST", url: "/api/v1/auth/logout", headers: H, cookies: { [SESSION_COOKIE]: sid } });
      expect(out.statusCode).toBe(204);
      expect(expectProductionCookie(out.headers, "sign-out").value).toBe("");

      const again = await app.inject({ method: "POST", url: "/api/v1/auth/login", headers: H, payload: { email: who.email, password: who.password } });
      const sid2 = expectProductionCookie(again.headers, "sign-in again").value;
      const all = await app.inject({ method: "POST", url: "/api/v1/auth/logout-all", headers: H, cookies: { [SESSION_COOKIE]: sid2 } });
      expect(all.statusCode).toBe(204);
      expect(expectProductionCookie(all.headers, "sign out everywhere").value).toBe("");
    } finally {
      await app.close();
    }
  });

  it("the value is the session's token, never its stored hash, and nothing else rides in a cookie", async () => {
    const app = await appWithNodeEnv(db, "production");
    try {
      const up = await app.inject({ method: "POST", url: "/api/v1/auth/signup", headers: H, payload: fresh() });
      const lines = ([] as string[]).concat(up.headers["set-cookie"] as string | string[]);
      expect(lines).toHaveLength(1); // one cookie, the session's
      const token = sessionCookieLines(up.headers)[0].value;
      const stored = await db.select({ id: sessions.id }).from(sessions);
      expect(stored.some((s) => s.id === token)).toBe(false); // M1: the table keeps a hash
    } finally {
      await app.close();
    }
  });
});

describe("dev still works over plain http", () => {
  it("NODE_ENV unset (dev-server.ts, the root compose): no Secure; a real http listener signs up and reads /me with the cookie", async () => {
    // dev-server.ts and the root docker-compose.yml never set NODE_ENV=production.
    expect(read("apps/api/src/dev-server.ts")).not.toMatch(/NODE_ENV\s*=\s*["']production/);
    expect(read("docker-compose.yml")).not.toMatch(/NODE_ENV:\s*"?production/);
    for (const env of [undefined, "development"]) {
      const app = await appWithNodeEnv(db, env);
      try {
        const base = await app.listen({ port: 0, host: "127.0.0.1" }); // an ephemeral port; http, as `npm run dev:local`
        expect(base.startsWith("http://")).toBe(true);
        const up = await fetch(`${base}/api/v1/auth/signup`, { method: "POST", headers: { ...H, "content-type": "application/json" }, body: JSON.stringify(fresh()) });
        expect(up.status).toBe(201);
        const line = up.headers.getSetCookie().find((l) => l.startsWith(`${SESSION_COOKIE}=`))!;
        const attrs = line.split(";").slice(1).map((a) => a.trim().split("=")[0].toLowerCase());
        expect(attrs, `NODE_ENV=${env}`).not.toContain("secure"); // a browser keeps it over http
        expect(attrs).toContain("httponly");
        expect(line).toMatch(/SameSite=Lax/);
        const me = await fetch(`${base}/api/v1/me`, { headers: { cookie: line.split(";")[0] } });
        expect(me.status).toBe(200);
      } finally {
        await app.close();
      }
    }
  });
});

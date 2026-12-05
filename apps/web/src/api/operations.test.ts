// What: the web's OPERATIONS calls (api/operations.ts) and their mock (api/mock-operations.ts): the paths and bodies the
// real half sends; a page load counted once per page per tab load, never throwing; the mock's rules (an admin and an
// operator read the page, anyone else 404; the grant is the admin's alone, by email, with the API's sentences).
// Why: one interface for both halves; mock mode follows the rules.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: a route of apps/api ops/routes.ts changing.
import { afterEach, describe, expect, it } from "vitest";
import { OPERATIONS_SENTENCES as S, type Me } from "@commons/shared";
import { countPageLoadOnce, httpOperations, resetPageLoadCounts } from "./operations";
import { mockOperations } from "./mock-operations";

afterEach(() => resetPageLoadCounts());

describe("httpOperations", () => {
  it("sends the API's paths and bodies", async () => {
    const sent: [string, string, unknown][] = [];
    const api = httpOperations(async (method, path, body) => { sent.push([method, path, body]); return undefined as never; });
    await api.siteOperations();
    await api.listOperators();
    await api.grantOperator("sam@example.com");
    await api.revokeOperator("u/1");
    await api.countPageLoad("signin");
    expect(sent).toEqual([
      ["GET", "/admin/operations", undefined],
      ["GET", "/admin/operators", undefined],
      ["POST", "/admin/operators", { email: "sam@example.com" }],
      ["DELETE", "/admin/operators/u%2F1", undefined],
      ["POST", "/visits", { page: "signin" }],
    ]);
  });

  it("counts a page once per tab load, and a failing or missing call never throws", async () => {
    const pages: string[] = [];
    const api = { countPageLoad: async (p: string) => { pages.push(p); } };
    expect(countPageLoadOnce(api, "signin")).toBe(true);
    expect(countPageLoadOnce(api, "signin")).toBe(false);
    expect(countPageLoadOnce(api, "signup")).toBe(true);
    expect(pages).toEqual(["signin", "signup"]);
    expect(countPageLoadOnce({ countPageLoad: async () => { throw new Error("away"); } }, "reset")).toBe(true);
    expect(countPageLoadOnce({} as never, "connect")).toBe(true);
  });
});

describe("mockOperations", () => {
  const people = () => [{ id: "u_sam", name: "Sam", email: "sam@example.com" }, { id: "u_alex", name: "Alex", email: "alex@example.com" }, { id: "u_me", name: "Jason", email: "jason@example.com" }];
  const make = (me: Partial<Me>) => mockOperations({ me: () => ({ id: "u_me", ...me }) as Me, people, requireSession: () => undefined, wait: async () => undefined });

  it("an admin and an operator read the page; anyone else gets the 404", async () => {
    expect((await make({ isSiteAdmin: true }).siteOperations()).numbers.people.total).toBe(14);
    expect((await make({ isSiteOperator: true }).siteOperations()).visitors.perDay).toHaveLength(7);
    await expect(make({}).siteOperations()).rejects.toMatchObject({ status: 404 });
  });

  it("the grant is the admin's: by email, the API's sentences; an operator meets the 404", async () => {
    const admin = make({ isSiteAdmin: true });
    expect((await admin.listOperators()).map((o) => o.name)).toEqual(["Sam"]);
    expect((await admin.grantOperator(" ALEX@example.com ")).name).toBe("Alex");
    expect((await admin.grantOperator("alex@example.com")).name).toBe("Alex");
    expect((await admin.listOperators()).map((o) => o.name)).toEqual(["Sam", "Alex"]);
    await expect(admin.grantOperator("")).rejects.toMatchObject({ status: 400, message: S.emailEmpty });
    await expect(admin.grantOperator("who@example.com")).rejects.toMatchObject({ status: 404, message: S.noAccount });
    await expect(admin.grantOperator("jason@example.com")).rejects.toMatchObject({ status: 409, message: S.isAdmin });
    await admin.revokeOperator("u_sam");
    expect((await admin.listOperators()).map((o) => o.name)).toEqual(["Alex"]);
    await expect(admin.revokeOperator("u_nobody")).rejects.toMatchObject({ status: 404, message: S.personNotFound });
    const op = make({ isSiteOperator: true });
    await expect(op.listOperators()).rejects.toMatchObject({ status: 404 });
    await expect(op.grantOperator("sam@example.com")).rejects.toMatchObject({ status: 404 });
  });
});

// What: the web's calls for OPERATIONS (ticket d-20261205-082529): GET /admin/operations (site admins and operators), the
// operator grant (GET / POST / DELETE /admin/operators, site admins) and the signed-out page-load count (POST /visits).
// CommonsApi extends OperationsApi; httpOperations is the real half, api/mock-operations.ts the mock's. And
// countPageLoadOnce: a public page's one count per page per tab load, sent only when nobody is signed in.
// Why: one interface for both halves, as every slice does (client.ts).
// How to tell it works: api/operations.test.ts (paths, the once-per-load rule, the mock's rules); e2e/admin-numbers.mjs.
// What makes it stale: a route of apps/api ops/routes.ts changing, a public page added (COUNTED_PAGES).
import type { CountedPage, SiteOperations, SiteOperatorView } from "@commons/shared";

export interface OperationsApi {
  /** GET /admin/operations: the five sections and the site numbers; site admins and operators (anyone else 404). */
  siteOperations(): Promise<SiteOperations>;
  /** GET /admin/operators: every operator (site admins; anyone else 404). */
  listOperators(): Promise<SiteOperatorView[]>;
  /** POST /admin/operators {email}: a new operator, or the one already there. */
  grantOperator(email: string): Promise<SiteOperatorView>;
  /** DELETE /admin/operators/:id: the grant taken back (a person who isn't one: nothing happens). */
  revokeOperator(userId: string): Promise<void>;
  /** POST /visits {page}: one signed-out page load (the API counts it only with no session). */
  countPageLoad(page: CountedPage): Promise<void>;
}

type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpOperations(request: Requester): OperationsApi {
  return {
    siteOperations: () => request("GET", "/admin/operations"),
    listOperators: () => request("GET", "/admin/operators"),
    grantOperator: (email) => request("POST", "/admin/operators", { email }),
    revokeOperator: (id) => request("DELETE", `/admin/operators/${encodeURIComponent(id)}`),
    countPageLoad: (page) => request("POST", "/visits", { page }),
  };
}

const counted = new Set<CountedPage>();

/**
 * A public page was shown with nobody signed in: count it once for this tab load (a second visit to the same page in
 * the same tab isn't another load). Never throws, never waits for an answer: a counter, nothing the page needs.
 */
export function countPageLoadOnce(api: Pick<OperationsApi, "countPageLoad">, page: CountedPage): boolean {
  if (counted.has(page)) return false;
  counted.add(page);
  try {
    void Promise.resolve(api.countPageLoad(page)).catch(() => undefined);
  } catch { /* a stand-in api without it (tests): a counter is never worth an error */ }
  return true;
}

/** Tests: forget what this tab counted. */
export function resetPageLoadCounts(): void {
  counted.clear();
}

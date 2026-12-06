// What: the web's calls for the owner's decision 11 of 2026-12-04 (apps/api accounts/routes.ts, accounts/reset-routes.ts):
// CHANGE PASSWORD, SIGN OUT EVERYWHERE, a site admin's reset code for a person, and the reset with it. CommonsApi extends
// AccountApi; httpAccount is the real half, api/mock-account.ts the mock's. And accountRefusal: the API's sentence with
// the next step in plain words (packages/shared ACCOUNT_NEXT) for the pages to show.
// Why: one interface for both halves, as every slice does (client.ts). Every refusal is the API's sentence
// (packages/shared ACCOUNT_SENTENCES) in an ApiRequestError.
// How to tell it works: api/account.test.ts (paths, the mock's rules, the refusal words); e2e/account-security.mjs.
// The Admin home (2026-12-05, ticket d-20261205-233802): listResetCodes, the codes that still work (never a code).
// Card #20 (2026-12-06): revokeResetCode, POST /admin/password-resets/:id/revoke.
// What makes it stale: a route of the API's changing, or an email service (a reset by mail).
import {
  ACCOUNT_NEXT, ACCOUNT_SENTENCES, type ChangePasswordRequest, type CreatedResetCode, type MakeResetCodeRequest,
  type ResetCodeList, type ResetWithCodeRequest, type RevokedResetCode,
} from "@commons/shared";
import type { Refusal } from "../components/refusal-help";
import { ApiRequestError } from "./errors";

export interface AccountApi {
  /** POST /me/password (204): my OTHER sessions end; this one stays. 400 in words, 429 after ten wrong passwords. */
  changePassword(req: ChangePasswordRequest): Promise<void>;
  /** POST /auth/logout-all (204): every session of mine ends, this one included. */
  logoutEverywhere(): Promise<void>;
  /** POST /admin/password-resets (site admins): a code for the person with this email, shown this once. */
  makeResetCode(req: MakeResetCodeRequest): Promise<CreatedResetCode>;
  /** GET /admin/password-resets (site admins; the Admin home): the codes that still work, newest first; never a code. */
  listResetCodes(): Promise<ResetCodeList>;
  /** POST /admin/password-resets/:id/revoke (site admins; card #20): the code stops working now. 404 none, 409 used. */
  revokeResetCode(id: string): Promise<RevokedResetCode>;
  /** POST /auth/reset (no session needed, 204): the new password set and every session of that person ended. */
  resetWithCode(req: ResetWithCodeRequest): Promise<void>;
}

type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpAccount(request: Requester): AccountApi {
  return {
    changePassword: (req) => request("POST", "/me/password", req),
    logoutEverywhere: () => request("POST", "/auth/logout-all"),
    makeResetCode: (req) => request("POST", "/admin/password-resets", req),
    listResetCodes: () => request("GET", "/admin/password-resets"),
    revokeResetCode: (id) => request("POST", `/admin/password-resets/${encodeURIComponent(id)}/revoke`),
    resetWithCode: (req) => request("POST", "/auth/reset", req),
  };
}

/** A refusal from any of the four, as the pages show it: the API's sentence, then what to do next. */
export function accountRefusal(err: unknown, fallback = "Something went wrong. Try again."): Refusal {
  const said = err instanceof Error ? err.message : fallback;
  const status = err instanceof ApiRequestError ? err.status : undefined;
  if (status === 429) return { text: `${said}.`.replace(/\.\.$/, "."), next: ACCOUNT_NEXT.tooFast };
  switch (said) {
    case ACCOUNT_SENTENCES.currentWrong: return { text: `${said}.`, next: ACCOUNT_NEXT.currentWrong };
    case ACCOUNT_SENTENCES.samePassword: return { text: `${said}.`, next: ACCOUNT_NEXT.samePassword };
    case ACCOUNT_SENTENCES.resetRefused: return { text: `${said}.`, next: ACCOUNT_NEXT.resetRefused };
    case ACCOUNT_SENTENCES.noAccount: return { text: `${said}.`, next: ACCOUNT_NEXT.noAccount };
    case ACCOUNT_SENTENCES.changedMeanwhile: return { text: `${said}.` };
    default: return { text: said };
  }
}

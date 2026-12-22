// What: the web's calls for the owner's decision 11 of 2026-12-04 (apps/api accounts/routes.ts, accounts/reset-routes.ts):
// CHANGE PASSWORD, SIGN OUT EVERYWHERE, a site admin's reset code for a person, and the reset with it. CommonsApi extends
// AccountApi; httpAccount is the real half, api/mock-account.ts the mock's. And accountRefusal: the API's sentence with
// the next step in plain words (packages/shared ACCOUNT_NEXT) for the pages to show.
// Why: one interface for both halves, as every slice does (client.ts). Every refusal is the API's sentence
// (packages/shared ACCOUNT_SENTENCES) in an ApiRequestError.
// How to tell it works: api/account.test.ts (paths, the mock's rules, the refusal words); e2e/account-security.mjs.
// The Admin home (2026-12-05, ticket d-20261205-233802): listResetCodes, the codes that still work (never a code).
// Card #20 (2026-12-06): revokeResetCode, POST /admin/password-resets/:id/revoke.
// DOWNLOAD MY DATA (2026-12-22): exportMyData, POST /me/export {password}: the file comes back as a Blob with its name,
// read by a plain fetch (fetchDownload), since `request` reads JSON and gives up after REQUEST_TIMEOUT_MS.
// What makes it stale: a route of the API's changing, or an email service (a reset by mail).
import {
  ACCOUNT_NEXT, ACCOUNT_SENTENCES, DATA_EXPORT_SENTENCES, dataExportFilename, type ChangePasswordRequest, type CreatedResetCode, type MakeResetCodeRequest,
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
  /**
   * POST /me/export {password} (DOWNLOAD MY DATA): my data as one JSON file. 400 a wrong password (CHANGE PASSWORD's
   * sentence and limit), 429 three files a day or one still being made, 503 the server busy making others.
   */
  exportMyData(password: string): Promise<DataExportFile>;
}

/** A downloaded file: its bytes and the name the API gave it. */
export interface DataExportFile { blob: Blob; filename: string }
/** POSTs a JSON body and reads the answer as a file (the real half's fetchDownload; tests hand in their own). */
export type Downloader = (path: string, body: unknown) => Promise<DataExportFile>;

/** The name in `attachment; filename="..."`, or today's export name when there is none. */
export function filenameOf(disposition: string | null, now = new Date()): string {
  const m = /filename="([^"]+)"/.exec(disposition ?? "");
  return m ? m[1] : dataExportFilename(now);
}

/**
 * The real Downloader: cookies and X-Commons as `request` sends them, no timer (a big file takes as long as it takes),
 * and a refusal read as the API's `{ error, retryAfter }` into an ApiRequestError. A file cut short mid-way (the
 * connection closed on an error) makes blob() throw, so it is never saved.
 */
export function fetchDownload(base: string, fetcher: typeof fetch = (...a) => fetch(...a)): Downloader {
  return async (path, body) => {
    const res = await fetcher(base + path, {
      method: "POST", credentials: "include", headers: { "X-Commons": "1", "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!res.ok) {
      let j: { error?: unknown; retryAfter?: unknown } | undefined;
      try { j = (await res.json()) as typeof j; } catch { j = undefined; }
      const said = typeof j?.error === "string" ? j.error : "Couldn't make your file. Try again.";
      throw new ApiRequestError(res.status, said, said, typeof j?.retryAfter === "number" ? { retryAfter: j.retryAfter } : {});
    }
    return { blob: await res.blob(), filename: filenameOf(res.headers.get("content-disposition")) };
  };
}

type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpAccount(request: Requester, download?: Downloader): AccountApi {
  return {
    changePassword: (req) => request("POST", "/me/password", req),
    logoutEverywhere: () => request("POST", "/auth/logout-all"),
    makeResetCode: (req) => request("POST", "/admin/password-resets", req),
    listResetCodes: () => request("GET", "/admin/password-resets"),
    revokeResetCode: (id) => request("POST", `/admin/password-resets/${encodeURIComponent(id)}/revoke`),
    resetWithCode: (req) => request("POST", "/auth/reset", req),
    exportMyData: async (password) => {
      if (!download) throw new Error("exportMyData needs a downloader");
      return download("/me/export", { password });
    },
  };
}

/** A refusal from any of the four, as the pages show it: the API's sentence, then what to do next. */
export function accountRefusal(err: unknown, fallback = "Something went wrong. Try again."): Refusal {
  const said = err instanceof Error ? err.message : fallback;
  const status = err instanceof ApiRequestError ? err.status : undefined;
  // DOWNLOAD MY DATA's own waits say what to do in the sentence; the guessing line below is for wrong passwords.
  if (said === DATA_EXPORT_SENTENCES.tooMany || said === DATA_EXPORT_SENTENCES.underWay) return { text: `${said}.` };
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

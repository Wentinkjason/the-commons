// What: the mock API's half of the owner's decision 11 of 2026-12-04 (apps/api accounts/service.ts, accounts/reset.ts),
// with the API's rules and sentences (packages/shared ACCOUNT_SENTENCES): CHANGE PASSWORD (the current one asked once a
// password was set; the same one twice, a short one; ten wrong in 15 minutes, then 429), SIGN OUT EVERYWHERE (signs this
// tab out, as the API ends this session too), a site admin's reset code for a person the mock knows (Jason, Sam, Alex:
// <name>@example.com), shown once and good for RESET_CODE_HOURS and once, a newer code replacing the older, and the
// reset with it (the one refusal for every kind of wrong; ten refusals, then 429). Until a password is set the mock signs
// anyone in with any 10+ character password, as it always has; after a change or a reset, Jason's email needs the new one.
// Why: every page works in mock mode (the house rule); the profile's PASSWORD section, the admin's MAKE RESET CODE and
// /reset render against this before and beside the real API.
// How to tell it works: api/account.test.ts ("mockAccount (the API's rules)").
// The Admin home (2026-12-05, ticket d-20261205-233802): listResetCodes, the codes that still work, newest first, for a
// site admin (404 to anyone else), as GET /admin/password-resets: whose, who made it, when; never the code.
// DOWNLOAD MY DATA (2026-12-22): exportMyData with the API's rules (the current password, its wrong tries counted with
// CHANGE PASSWORD's; DATA_EXPORTS_PER_DAY a day, then 429), and a small file of the API's shape about the mock's me.
// What makes it stale: a rule or sentence of the API's changing.
import {
  ACCOUNT_SENTENCES, DATA_EXPORT_FORMAT, DATA_EXPORT_SENTENCES, DATA_EXPORT_VERSION, DATA_EXPORTS_PER_DAY, dataExportFilename, PASSWORD_MAX, PASSWORD_MIN, RESET_CODE_HOURS, RESET_CODES_LIST_MAX, SITE_INVITE_ALPHABET,
  SITE_INVITE_CODE_LENGTH, formatInviteCode, normalizeInviteCode, type CreatedResetCode, type Me, type ResetCodeView,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { AccountApi } from "./account";

export interface MockAccountDeps {
  me: () => Me;
  /** Other people the mock knows by email (lowercase), for an admin's code. */
  others: { id: string; name: string; email: string }[];
  signOut: () => void;
  requireSession: () => void;
  wait: (ms?: number) => Promise<void>;
  now?: () => number;
}

const WINDOW = 15 * 60 * 1000;
const TRIES = 10;
const HOUR = 60 * 60 * 1000;

interface MockCode {
  id: string; userId: string; name: string; email: string; code: string; createdAt: number; expiresAt: number; used: boolean;
  by: { id: string; name: string };
  /** Card #20: a site admin revoked it (the API's revoked_at). */
  revokedAt?: number;
}

const viewOf = (c: MockCode): ResetCodeView => ({
  id: c.id, user: { id: c.userId, name: c.name, email: c.email }, createdBy: c.by,
  createdAt: new Date(c.createdAt).toISOString(), expiresAt: new Date(c.expiresAt).toISOString(),
});

export function mockAccount(deps: MockAccountDeps): { api: AccountApi; loginAllowed: (email: string, password: string) => boolean } {
  const now = deps.now ?? Date.now;
  let password: string | undefined; // unset: any 10+ character password, the mock's sign-in rule
  const changeFails: number[] = [];
  const resetFails: number[] = [];
  const exportsMade: number[] = [];
  let codes: MockCode[] = [];
  let codesMade = 0;
  const recent = (list: number[]) => { while (list.length && list[0] <= now() - WINDOW) list.shift(); return list; };
  const lengthProblem = (p: string) =>
    p.length < PASSWORD_MIN ? `Passwords need at least ${PASSWORD_MIN} characters` : p.length > PASSWORD_MAX ? `Passwords max out at ${PASSWORD_MAX} characters` : undefined;
  const people = () => {
    const me = deps.me();
    return [{ id: me.id, name: me.displayName, email: me.email.toLowerCase() }, ...deps.others];
  };

  const api: AccountApi = {
    async changePassword(req) {
      await deps.wait(); deps.requireSession();
      const short = lengthProblem(req.newPassword);
      if (short) throw new ApiRequestError(400, short);
      if (req.newPassword === req.currentPassword) throw new ApiRequestError(400, ACCOUNT_SENTENCES.samePassword);
      if (recent(changeFails).length >= TRIES) throw new ApiRequestError(429, ACCOUNT_SENTENCES.changeTooFast);
      const right = password === undefined ? req.currentPassword.length >= PASSWORD_MIN : req.currentPassword === password;
      if (!right) { changeFails.push(now()); throw new ApiRequestError(400, ACCOUNT_SENTENCES.currentWrong); }
      password = req.newPassword; // the mock has one tab's session: nothing else to end
    },
    async logoutEverywhere() {
      await deps.wait(40); deps.requireSession();
      deps.signOut();
    },
    async makeResetCode(req) {
      await deps.wait(); deps.requireSession();
      if (!deps.me().isSiteAdmin) throw new ApiRequestError(404, "Not found");
      const email = (req.email ?? "").trim().toLowerCase();
      if (!email) throw new ApiRequestError(400, "Type the email address the person signs in with");
      const who = people().find((p) => p.email === email);
      if (!who) throw new ApiRequestError(404, ACCOUNT_SENTENCES.noAccount);
      const bytes = new Uint8Array(SITE_INVITE_CODE_LENGTH);
      crypto.getRandomValues(bytes);
      const code = [...bytes].map((b) => SITE_INVITE_ALPHABET[b & 31]).join("");
      codes = codes.filter((c) => c.userId !== who.id || c.used); // a newer code replaces the unused one
      const expiresAt = now() + RESET_CODE_HOURS * HOUR;
      const me = deps.me();
      codes.push({
        id: `rc_${++codesMade}`, userId: who.id, name: who.name, email, code, createdAt: now(), expiresAt, used: false,
        by: { id: me.id, name: me.displayName },
      });
      const made: CreatedResetCode = { code: formatInviteCode(code), expiresAt: new Date(expiresAt).toISOString(), user: { id: who.id, name: who.name, email } };
      return made;
    },
    async listResetCodes() {
      await deps.wait(); deps.requireSession();
      if (!deps.me().isSiteAdmin) throw new ApiRequestError(404, "Not found");
      const live = codes.filter((c) => !c.used && c.revokedAt === undefined && c.expiresAt > now()).reverse(); // newest last
      return { codes: live.slice(0, RESET_CODES_LIST_MAX).map(viewOf), more: live.length > RESET_CODES_LIST_MAX };
    },
    async revokeResetCode(id) {
      await deps.wait(); deps.requireSession();
      if (!deps.me().isSiteAdmin) throw new ApiRequestError(404, "Not found");
      const c = codes.find((x) => x.id === id);
      if (!c) throw new ApiRequestError(404, ACCOUNT_SENTENCES.resetCodeNotFound);
      if (c.used && c.revokedAt === undefined) throw new ApiRequestError(409, ACCOUNT_SENTENCES.resetCodeUsed);
      c.revokedAt ??= now();
      return { ...viewOf(c), revokedAt: new Date(c.revokedAt).toISOString() };
    },
    async exportMyData(typed) {
      await deps.wait(); deps.requireSession();
      while (exportsMade.length && exportsMade[0] <= now() - 24 * HOUR) exportsMade.shift();
      if (exportsMade.length >= DATA_EXPORTS_PER_DAY) throw new ApiRequestError(429, DATA_EXPORT_SENTENCES.tooMany, undefined, { retryAfter: 3600 });
      if (recent(changeFails).length >= TRIES) throw new ApiRequestError(429, ACCOUNT_SENTENCES.changeTooFast);
      const right = password === undefined ? typed.length >= PASSWORD_MIN : typed === password;
      if (!right) { changeFails.push(now()); throw new ApiRequestError(400, ACCOUNT_SENTENCES.currentWrong); }
      exportsMade.push(now());
      const me = deps.me();
      const at = new Date(now());
      const file = {
        format: DATA_EXPORT_FORMAT, version: DATA_EXPORT_VERSION, madeAt: at.toISOString(), about: "The mock's small copy of the file's shape.",
        sections: { account: { note: "Your account and profile as the site holds them.", data: { id: me.id, email: me.email, name: me.displayName } } },
        notIncluded: [{ what: "Everything else", why: "The mock keeps no more." }],
        complete: true,
      };
      return { blob: new Blob([JSON.stringify(file)], { type: "application/json" }), filename: dataExportFilename(at) };
    },
    async resetWithCode(req) {
      await deps.wait();
      if (recent(resetFails).length >= TRIES) throw new ApiRequestError(429, ACCOUNT_SENTENCES.resetTooFast);
      const short = lengthProblem(req.newPassword);
      if (short) throw new ApiRequestError(400, short);
      const email = req.email.trim().toLowerCase();
      const typed = normalizeInviteCode(req.code ?? "");
      const hit = codes.find((c) => c.email === email && c.code === typed && !c.used && c.revokedAt === undefined && c.expiresAt > now());
      if (!hit) { resetFails.push(now()); throw new ApiRequestError(400, ACCOUNT_SENTENCES.resetRefused); }
      hit.used = true;
      if (hit.userId === deps.me().id) {
        password = req.newPassword;
        deps.signOut(); // every session of that person ends: in the mock, this tab's
      }
    },
  };
  return {
    api,
    /** The mock's sign-in rule with a password set: Jason's email needs it; any other email, any 10+ characters. */
    loginAllowed: (email, typed) =>
      typed.length >= PASSWORD_MIN && (password === undefined || email.trim().toLowerCase() !== deps.me().email.toLowerCase() || typed === password),
  };
}

// What: the closed beta gate in the in-browser mock (docs/PHASE1-SPEC.md "Closed beta gate"): the sign-up mode (open
// unless built with VITE_SIGNUP_MODE=invite, or set by a test), site invites (mint, list, revoke; a code is shown once
// and only its normalized form is kept here, for matching), the sign-up's code check with the API's one sentence, and
// "Something wrong?" reports (five an hour, listed and closed). The mock's Jason is a site admin, so /admin/* can be
// clicked through on the mock.
// Why: "Mock mode follows the rules": the pages must behave on the mock as they do on the real API.
// How to tell it works: api/mock-beta.test.ts.
// What makes it stale: the API's rules changing (apps/api/src/beta/*.test.ts).
import {
  INVITE_CODE_INVALID, REPORTS_PER_HOUR, SITE_INVITE_ALPHABET, SITE_INVITE_CODE_LENGTH, SITE_INVITE_MAX_DAYS, SITE_INVITE_MAX_USES,
  SITE_INVITE_NOTE_MAX, formatInviteCode, normalizeInviteCode, type CreateSiteInviteRequest, type CreatedSiteInvite, type Me,
  type ReportView, type ReportsPage, type SendReportRequest, type SentReport, type SignupMode, type SiteInviteView,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import { reportTextProblem } from "../admin/beta-state";

let mode: SignupMode = import.meta.env.VITE_SIGNUP_MODE === "invite" ? "invite" : "open";
/** Tests (and nothing else) switch the mock's sign-up mode. */
export function setMockSignupMode(m: SignupMode) { mode = m; }

const DAY = 24 * 60 * 60 * 1000;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
let seq = 0;

interface MockInvite { view: SiteInviteView; code: string; maxUses: number; uses: number; expiresAt?: number; revoked: boolean }
const invites: MockInvite[] = [];
const reports: ReportView[] = [];
const reportTimes: number[] = [];

function stateOf(i: MockInvite, now: number): SiteInviteView["state"] {
  if (i.revoked) return "revoked";
  if (i.uses >= i.maxUses) return "used";
  if (i.expiresAt !== undefined && i.expiresAt <= now) return "expired";
  return "active";
}
function viewOf(i: MockInvite, now = Date.now()): SiteInviteView {
  const state = stateOf(i, now);
  return { ...clone(i.view), uses: i.uses, usesLeft: state === "active" ? i.maxUses - i.uses : 0, state };
}
function whole(v: unknown, field: string, max: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new ApiRequestError(400, `${field} must be a number`);
  if (!Number.isInteger(v)) throw new ApiRequestError(400, `${field} must be a whole number`);
  if (v < 1 || v > max) throw new ApiRequestError(400, `${field} must be between 1 and ${max}`);
  return v;
}
function newCode(): string {
  const bytes = new Uint8Array(SITE_INVITE_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => SITE_INVITE_ALPHABET[b & 31]).join("");
}

export function mockBeta(deps: { me: () => Me; requireSession: () => void; wait: (ms?: number) => Promise<void> }) {
  const admin = () => {
    deps.requireSession();
    if (!deps.me().isSiteAdmin) throw new ApiRequestError(404, "Not found");
  };
  return {
    /**
     * Before the mock's sign-up changes anything: in invite mode the code must be one minted here and still usable, and
     * the email not the mock's taken one (that gets the code's sentence too, as on the API). Returns `commit`, which
     * takes the use once the sign-up went through.
     */
    checkSignup(req: { email: string; displayName?: string; inviteCode?: string }): () => void {
      if (mode !== "invite") return () => {};
      const code = normalizeInviteCode(req.inviteCode ?? "");
      const now = Date.now();
      const inv = invites.find((i) => i.code === code && stateOf(i, now) === "active");
      if (!inv || req.email.trim().toLowerCase() === "taken@example.com") throw new ApiRequestError(400, INVITE_CODE_INVALID);
      return () => {
        inv.uses += 1;
        inv.view.usedBy.push({ id: deps.me().id, name: req.displayName || deps.me().displayName, at: new Date().toISOString() });
      };
    },
    async signupMode() { await deps.wait(30); return { mode }; },
    async listSiteInvites() {
      await deps.wait(); admin();
      return [...invites].reverse().map((i) => viewOf(i));
    },
    async createSiteInvite(req: CreateSiteInviteRequest): Promise<CreatedSiteInvite> {
      await deps.wait(); admin();
      const uses = req.uses === undefined ? 1 : whole(req.uses, "uses", SITE_INVITE_MAX_USES);
      const days = req.expiresInDays === undefined ? undefined : whole(req.expiresInDays, "expiresInDays", SITE_INVITE_MAX_DAYS);
      const note = req.note?.trim() || undefined;
      if (note && note.length > SITE_INVITE_NOTE_MAX) throw new ApiRequestError(400, `Notes max out at ${SITE_INVITE_NOTE_MAX} characters`);
      const now = Date.now();
      const code = newCode();
      const me = deps.me();
      const inv: MockInvite = {
        code, maxUses: uses, uses: 0, revoked: false, ...(days ? { expiresAt: now + days * DAY } : {}),
        view: {
          id: `si_${++seq}`, ...(note ? { note } : {}), maxUses: uses, uses: 0, usesLeft: uses,
          ...(days ? { expiresAt: new Date(now + days * DAY).toISOString() } : {}),
          createdAt: new Date(now).toISOString(), createdBy: { id: me.id, name: me.displayName }, usedBy: [], state: "active",
        },
      };
      invites.push(inv);
      return { invite: viewOf(inv, now), code: formatInviteCode(code) };
    },
    async revokeSiteInvite(id: string) {
      await deps.wait(); admin();
      const inv = invites.find((i) => i.view.id === id);
      if (!inv) throw new ApiRequestError(404, "Invite not found");
      if (!inv.revoked) { inv.revoked = true; inv.view.revokedAt = new Date().toISOString(); }
      return viewOf(inv);
    },
    /**
     * UPLOADS-SPEC F1g: `roomId` is the room of the file a report names (mock.ts checks `fileId` against the files first,
     * as the API does, and passes its room); both are kept on the report as ids. `by` overrides the sender (a seeded one).
     */
    async sendReport(
      req: SendReportRequest, file?: { roomId: string; by?: { id: string; name: string } },
      // SPACES-SPEC F2: REPORT on a forum post (POST /forums/posts/:id/report): the post's ids ride beside the report.
      forum?: { forumPostId: string; forumThreadId: string; forumPostNumber: number },
    ): Promise<SentReport> {
      await deps.wait(); deps.requireSession();
      const problem = reportTextProblem(req.body);
      if (problem) throw new ApiRequestError(400, problem);
      const now = Date.now();
      while (reportTimes.length && reportTimes[0] <= now - 60 * 60 * 1000) reportTimes.shift();
      if (reportTimes.length >= REPORTS_PER_HOUR) throw new ApiRequestError(429, `You've sent ${REPORTS_PER_HOUR} reports this hour; try again later`);
      reportTimes.push(now);
      const me = deps.me();
      const page = req.page?.trim().split(/[?#]/, 1)[0];
      const r: ReportView = {
        id: `rep_${++seq}`, body: req.body.trim(), ...(page ? { page } : {}), ...(req.appVersion ? { appVersion: req.appVersion } : {}),
        createdAt: new Date(now).toISOString(), by: file?.by ?? { id: me.id, name: me.displayName },
        ...(req.fileId && file ? { fileId: req.fileId, roomId: file.roomId } : {}),
        ...(forum ?? {}),
      };
      reports.push(r);
      return { id: r.id, createdAt: r.createdAt };
    },
    /** F1g: a report seeded with the mock's files on (a member's SOMETHING WRONG? on a picture), outside the hourly count. */
    seedReport(r: Omit<ReportView, "id">): void {
      reports.push({ id: `rep_${++seq}`, ...r });
    },
    /** F1g: whether an open report names this file (its bytes are kept; the admin may look). */
    fileReported(fileId: string): boolean {
      return reports.some((r) => r.fileId === fileId && !r.closedAt);
    },
    async listReports(state: "open" | "closed" | "all" = "open"): Promise<ReportsPage> {
      await deps.wait(); admin();
      const pick = reports.filter((r) => state === "all" || (state === "open") === !r.closedAt);
      return { reports: clone([...pick].reverse()), more: false };
    },
    async closeReport(id: string) {
      await deps.wait(); admin();
      const r = reports.find((x) => x.id === id);
      if (!r) throw new ApiRequestError(404, "Report not found");
      if (!r.closedAt) { const me = deps.me(); r.closedAt = new Date().toISOString(); r.closedBy = { id: me.id, name: me.displayName }; }
      return clone(r);
    },
  };
}

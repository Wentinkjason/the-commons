// What: the closed beta gate's setting, SIGNUP_MODE = open | invite (docs/PHASE1-SPEC.md "Closed beta gate"), read
// once by each entry point with that entry point's own default, and the words the sign-up limiter answers with.
// Where each default lives (one line each, so nobody has to guess):
//   - buildApp (app.ts BuildAppOptions.signupMode): "open" when not passed, so tests keep S1's sign-up; a test that
//     wants the gate passes signupMode: "invite". buildApp never reads the environment for it.
//   - server.ts (production): signupModeFromEnv(process.env.SIGNUP_MODE, "invite"): unset means invite-only.
//   - dev-server.ts (dev:local): signupModeFromEnv(process.env.SIGNUP_MODE, "open").
//   - infra/.env.example and infra/docker-compose.prod.yml: SIGNUP_MODE=invite.
// Why: a beta of five to ten invited friends must not be open to whoever finds the page, while local development and
// the test suite keep the plain sign-up. A value that is neither word stops the server (like TRUST_PROXY=1): a typo must
// not quietly open sign-up.
// How to tell it works: beta/beta-gate.test.ts ("SIGNUP_MODE: ...").
// What makes it stale: a third mode (a waitlist), or the setting moving into the database.
import type { SignupMode } from "@commons/shared";

export const SIGNUP_TOO_FAST = "Too many sign-up attempts, try again later";

/** SIGNUP_MODE read case-blind and trimmed; unset or empty is `fallback`; anything else throws. */
export function signupModeFromEnv(raw: string | undefined, fallback: SignupMode): SignupMode {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v) return fallback;
  if (v === "open" || v === "invite") return v;
  throw new Error(`SIGNUP_MODE must be "open" or "invite" (got ${JSON.stringify(raw)})`);
}

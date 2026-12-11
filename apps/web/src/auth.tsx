// Session state for the whole app: who am I (GET /me), plus sign-in / sign-up / sign-out.
// RequireAuth bounces to /signin?next=<where you were>, so invite links survive the detour.
// When the server ends the websocket's session (close 4001), watchSessionEnd re-checks /me: a 401 signs out, a network
// error or 5xx retries with backoff until /me answers (api/session.ts). Signing out or in by hand ends a re-check in
// flight (sessionChanged), so its late answer about the old cookie can't sign out whoever signs in next in this tab.
// UPLOADS-SPEC F1f part 2 (2026-12-03): sign-out also cancels the person's picture uploads and forgets their drafts.
// Outside review 2026-12-02, M26 (2026-12-04): the first GET /me signs out only on a 401; no answer (offline, a timeout,
// a 5xx) is the error page with TRY AGAIN (bootError, retryBoot).
// The first-time tour (2026-12-05): setTours keeps the tours a PATCH or DELETE /me/tours answered (tour/TourHost.tsx,
// SHOW ME AROUND AGAIN on the profile).
import type { LoginRequest, Me, MePatch, SignupRequest, ToursSeen } from "@commons/shared";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { api } from "./api/client";
import { firstMe, recheckSession, signIn, signOut, watchSessionEnd, type SessionWatch } from "./api/session";
import { ErrorPage } from "./home/ErrorPage"; // outside review 2026-12-02, M26: a boot with no answer
import { currentAppFiles, endAppFiles } from "./attach/app-files";
import { TermsGate } from "./legal/TermsGate"; // the terms gate (2026-12-06): the existing member's one-time box
import { termsGateShown } from "./legal/terms-state";

interface AuthState {
  me?: Me;
  ready: boolean;
  login: (req: LoginRequest) => Promise<void>;
  signup: (req: SignupRequest) => Promise<void>;
  logout: () => Promise<void>;
  /**
   * Decision 11 (2026-12-04): SIGN OUT EVERYWHERE. Every session of mine ends on the server (this one too), then this tab
   * signs out exactly as logout does (uploads, drafts and remembered state forgotten).
   */
  logoutEverywhere: () => Promise<void>;
  updateMe: (patch: MePatch) => Promise<void>;
  /** S7: re-read GET /me (my profile changed elsewhere, seen via member.updated). Never throws. */
  refreshMe: () => Promise<void>;
  /** Re-check the session once (a page without a live socket saw a 401 or came back into view): a 401 signs out. */
  recheckMe: () => Promise<void>;
  /**
   * Outside review 2026-12-02, M26: the first GET /me got no answer about the session (offline, a timeout, a 5xx), in
   * words. RequireAuth then shows the error page with TRY AGAIN (retryBoot) instead of the sign-in page.
   */
  bootError?: string;
  retryBoot?: () => void;
  /**
   * The first-time tour (2026-12-05): my tours as the API answered a PATCH or DELETE /me/tours, kept in `me` if I am
   * still the person `forId` names (a late answer after a sign-out changes nothing).
   */
  setTours: (forId: string, tours: ToursSeen) => void;
  /** The terms gate (2026-12-06): the one-time box agreed (POST /me/terms); `me` becomes the answer (no termsNeeded). */
  acceptTerms: (version: string) => Promise<void>;
  /**
   * DELETE MY ACCOUNT (2026-12-06): POST /me/delete, then this tab signs out exactly as logout does (uploads, drafts and
   * remembered state forgotten). Throws the API's refusal and changes nothing then.
   */
  deleteAccount: (confirm: string) => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMeState] = useState<Me>();
  const [ready, setReady] = useState(false);
  // Who I am as of the last change, readable at once (not after the next render): recheckSession compares it.
  const meRef = useRef<Me>();
  const setMe = useCallback((m: Me | undefined) => { meRef.current = m; setMeState(m); }, []);
  // Outside review 2026-12-02, M26: only a 401 signs out at boot (api/session.ts firstMe). A 502 while the API restarts,
  // a timeout or being offline used to send everyone to the sign-in page; now it is the error page with TRY AGAIN.
  const [bootError, setBootError] = useState<string>();
  const [bootTry, setBootTry] = useState(0);
  useEffect(() => {
    let gone = false;
    void firstMe(api).then((r) => {
      if (gone) return;
      if (r.me) setMe(r.me);
      else if (!r.error) setMe(undefined);
      setBootError(r.error);
      setReady(true);
    });
    return () => { gone = true; };
  }, [bootTry]); // eslint-disable-line react-hooks/exhaustive-deps
  const retryBoot = useCallback(() => { setBootError(undefined); setReady(false); setBootTry((t) => t + 1); }, []);
  // The server ended the websocket's session (4001): re-check /me until it answers; still in -> resume the socket, a
  // 401 -> sign out (RequireAuth then shows the sign-in page). See api/session.ts.
  const sessionWatch = useRef<SessionWatch>();
  useEffect(() => {
    const w = watchSessionEnd(api, setMe);
    sessionWatch.current = w;
    return () => { w.stop(); sessionWatch.current = undefined; };
  }, []);
  // Signing in or out by hand changes the cookie: a re-check still in flight is about the old one (round 3 race).
  // signIn / signOut live in api/session.ts (tested there). signOut ends the re-check only AFTER the server answered:
  // if the logout request fails on the network, the /me re-check must keep running, or a session the server already
  // ended would sit here shown as signed in (verifier, round 4).
  const watch = useCallback(() => sessionWatch.current, []);
  const login = useCallback((req: LoginRequest) => signIn(() => api.login(req), watch, setMe), [watch]);
  const signup = useCallback((req: SignupRequest) => signIn(() => api.signup(req), watch, setMe), [watch]);
  // UPLOADS-SPEC F1f part 2: sign-out cancels this person's uploads and forgets their drafts (attach/app-files.ts),
  // waiting briefly so the DELETEs go out while the cookie still works.
  const logout = useCallback(async () => { await endAppFiles(); await signOut(api, watch, setMe); }, [watch]);
  const logoutEverywhere = useCallback(async () => {
    await endAppFiles();
    await signOut({ logout: () => api.logoutEverywhere() }, watch, setMe);
  }, [watch]);
  // The server ended the session (the re-check's 401): the same, after the fact (only if this load had a person's
  // pictures open: a failed /me at start must not wipe a draft).
  useEffect(() => { if (ready && !me && currentAppFiles()) void endAppFiles(0); }, [me, ready]);
  const updateMe = useCallback(async (patch: MePatch) => setMe(await api.updateMe(patch)), []);
  const refreshMe = useCallback(async () => { try { setMe(await api.me()); } catch { /* keep what we have */ } }, []);
  // Repair 2026-12-02: /agents has no socket, so it asks for this itself (api/session.ts recheckSession).
  const recheckMe = useCallback(() => recheckSession(api, () => meRef.current, setMe), []);
  const setTours = useCallback((forId: string, tours: ToursSeen) => {
    if (meRef.current?.id === forId) setMe({ ...meRef.current, tours });
  }, [setMe]);
  const acceptTerms = useCallback(async (version: string) => setMe(await api.acceptTerms(version)), [setMe]);
  const deleteAccount = useCallback(async (confirm: string) => {
    await signOut({ logout: () => api.deleteAccount(confirm) }, watch, setMe);
    await endAppFiles(0);
  }, [watch, setMe]);
  return <Ctx.Provider value={{ me, ready, login, signup, logout, logoutEverywhere, updateMe, refreshMe, recheckMe, bootError, retryBoot, setTours, acceptTerms, deleteAccount }}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}

/** Home page (2026-12-02): exported for routes.test.tsx only, which renders the real RequireAuth under a given session. */
export { Ctx as AuthContext };

/**
 * `signedOut` (the front page, 2026-12-10): what a visitor the API says is signed out sees here instead of the bounce to
 * /signin ("/" passes pages/FrontPage.tsx). It is a prop, not a wrapper around RequireAuth, so "/" keeps the same element
 * tree as /r/:roomId and the rest (RequireAuth > HomePage): moving between them never remounts HomePage, which would open
 * a second socket (e2e/home.mjs "home -> room -> home").
 */
export function RequireAuth({ children, signedOut }: { children: ReactNode; signedOut?: ReactNode }) {
  const { me, ready, bootError, retryBoot } = useAuth();
  const loc = useLocation();
  if (!ready) return <div className="splash pix">LOADING…</div>;
  // M26: the server didn't say whether I'm signed in: say so and offer to try again, never the sign-in page.
  if (!me && bootError) return <ErrorPage kind="load" detail={bootError} onRetry={retryBoot} />;
  if (!me && signedOut) return <>{signedOut}</>;
  if (!me) return <Navigate to={`/signin?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  // The terms gate (2026-12-06): a member who hasn't agreed to the current terms meets the one-time box on every
  // signed-in page until they do (the three pages it links to are public routes, outside RequireAuth).
  if (termsGateShown(me)) return <TermsGate />;
  return <>{children}</>;
}

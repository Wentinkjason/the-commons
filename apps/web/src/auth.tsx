// Session state for the whole app: who am I (GET /me), plus sign-in / sign-up / sign-out.
// RequireAuth bounces to /signin?next=<where you were>, so invite links survive the detour.
// When the server ends the websocket's session (close 4001), watchSessionEnd re-checks /me: a 401 signs out, a network
// error or 5xx retries with backoff until /me answers (api/session.ts). Signing out or in by hand ends a re-check in
// flight (sessionChanged), so its late answer about the old cookie can't sign out whoever signs in next in this tab.
import type { LoginRequest, Me, MePatch, SignupRequest } from "@commons/shared";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { api } from "./api/client";
import { watchSessionEnd, type SessionWatch } from "./api/session";

interface AuthState {
  me?: Me;
  ready: boolean;
  login: (req: LoginRequest) => Promise<void>;
  signup: (req: SignupRequest) => Promise<void>;
  logout: () => Promise<void>;
  updateMe: (patch: MePatch) => Promise<void>;
  /** S7: re-read GET /me (my profile changed elsewhere, seen via member.updated). Never throws. */
  refreshMe: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me>();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    api.me().then(setMe).catch(() => setMe(undefined)).finally(() => setReady(true));
  }, []);
  // The server ended the websocket's session (4001): re-check /me until it answers; still in -> resume the socket, a
  // 401 -> sign out (RequireAuth then shows the sign-in page). See api/session.ts.
  const sessionWatch = useRef<SessionWatch>();
  useEffect(() => {
    const w = watchSessionEnd(api, setMe);
    sessionWatch.current = w;
    return () => { w.stop(); sessionWatch.current = undefined; };
  }, []);
  // Signing in or out by hand changes the cookie: a re-check still in flight is about the old one (round 3 race).
  const login = useCallback(async (req: LoginRequest) => {
    const m = await api.login(req);
    sessionWatch.current?.sessionChanged();
    setMe(m);
  }, []);
  const signup = useCallback(async (req: SignupRequest) => {
    const m = await api.signup(req);
    sessionWatch.current?.sessionChanged();
    setMe(m);
  }, []);
  const logout = useCallback(async () => {
    // sessionChanged only AFTER the server answered: if the logout request fails on the network, the /me re-check
    // must keep running, or a session the server already ended would sit here shown as signed in (verifier, round 4).
    await api.logout();
    sessionWatch.current?.sessionChanged();
    setMe(undefined);
  }, []);
  const updateMe = useCallback(async (patch: MePatch) => setMe(await api.updateMe(patch)), []);
  const refreshMe = useCallback(async () => { try { setMe(await api.me()); } catch { /* keep what we have */ } }, []);
  return <Ctx.Provider value={{ me, ready, login, signup, logout, updateMe, refreshMe }}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { me, ready } = useAuth();
  const loc = useLocation();
  if (!ready) return <div className="splash pix">LOADING…</div>;
  if (!me) return <Navigate to={`/signin?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <>{children}</>;
}

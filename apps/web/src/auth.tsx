// Session state for the whole app: who am I (GET /me), plus sign-in / sign-up / sign-out.
// RequireAuth bounces to /signin?next=<where you were>, so invite links survive the detour.
import type { LoginRequest, Me, MePatch, SignupRequest } from "@commons/shared";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { api } from "./api/client";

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
  const login = useCallback(async (req: LoginRequest) => setMe(await api.login(req)), []);
  const signup = useCallback(async (req: SignupRequest) => setMe(await api.signup(req)), []);
  const logout = useCallback(async () => { await api.logout(); setMe(undefined); }, []);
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

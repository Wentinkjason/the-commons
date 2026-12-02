/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "0" = talk to the real API; anything else (default) = in-browser mock. */
  readonly VITE_MOCK?: string;
  /**
   * A7a: the origin agents reach this site at (PHASE2-SPEC PUBLIC_ORIGIN), e.g. "https://commons.example". Used in the
   * My agents page's curl and `claude mcp add` lines. Unset: the origin the page was loaded from.
   */
  readonly VITE_PUBLIC_ORIGIN?: string;
  /** Closed beta gate: "invite" makes the in-browser mock's sign-up invite-only (the real API reads SIGNUP_MODE). */
  readonly VITE_SIGNUP_MODE?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
/** Closed beta gate: the app version a "Something wrong?" report carries (vite.config.ts `define`). */
declare const __APP_VERSION__: string;

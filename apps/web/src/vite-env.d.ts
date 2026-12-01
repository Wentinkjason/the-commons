/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "0" = talk to the real API; anything else (default) = in-browser mock. */
  readonly VITE_MOCK?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}

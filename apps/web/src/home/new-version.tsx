// What: Grok walk fix 4 (2026-12-06), the stale tab. The build writes its version to /version.json (vite.config.ts
// versionFilePlugin: COMMONS_VERSION, the deploy's commit, else this checkout's); an open tab reads it when it opens,
// whenever it comes back into view, and every 5 minutes, and when the site serves another version than the bundle it
// is running, a small bar says "A new version of The Commons is live." with RELOAD and LATER.
// Why: Jason's tab, open since before the 06:47 deploy, kept the old My agents (no HOW IT RINGS row), and he asked
// whether he had to delete his agent and start over to find the option; a hard refresh fixed it. The API's own
// version (/api/v1/health) is the route version "v1", not a build, and the web image is what goes stale in a tab, so
// the web image's own file is compared, not the API's.
// Never reloads by itself: a tab may hold unsaved input (a draft, a webhook token). RELOAD is the person's, and the
// pages that guard unsaved work still ask on leaving (AgentsPage's secret box). LATER hides it for that version.
// How to tell it works: new-version.test.tsx; e2e/webhook.mjs (a served newer version brings the bar up in a real tab).
// What makes it stale: the deploy no longer setting COMMONS_VERSION per build (two builds of "unknown" look the same),
// or a service worker caching version.json.
import { useEffect, useRef, useState } from "react";
import { APP_VERSION } from "../admin/beta-state";

export const VERSION_PATH = "/version.json";
export const NEW_VERSION_LINE = "A new version of The Commons is live.";
export const CHECK_EVERY_MS = 5 * 60_000;

/** Whether the served version file names a real build other than the one this tab loaded ("dev" never counts). */
export function servedIsNewer(served: unknown, loaded: string): boolean {
  const v = served && typeof served === "object" ? (served as { version?: unknown }).version : undefined;
  if (typeof v !== "string" || !v || v === "dev" || !loaded || loaded === "dev") return false;
  return v !== loaded;
}

/** The served version file, never from a cache; null when it can't be read (offline, an HTML fallback, a 404). */
export async function fetchServedVersion(): Promise<unknown> {
  try {
    const r = await fetch(`${VERSION_PATH}?t=${Date.now()}`, { cache: "no-store", credentials: "omit" });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

export function NewVersionBar({ loaded = APP_VERSION, fetchVersion = fetchServedVersion, reload = () => location.reload() }: {
  loaded?: string;
  fetchVersion?: () => Promise<unknown>;
  reload?: () => void;
}) {
  const [served, setServed] = useState<string | null>(null);
  const later = useRef<string | null>(null);
  useEffect(() => {
    let live = true;
    const check = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      fetchVersion().then((v) => {
        if (!live || !servedIsNewer(v, loaded)) return;
        const name = (v as { version: string }).version;
        if (later.current !== name) setServed(name);
      }, () => undefined);
    };
    check();
    const t = setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      live = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [fetchVersion, loaded]);
  if (!served) return null;
  return (
    <div className="new-version-bar" role="status">
      <span className="new-version-line">{NEW_VERSION_LINE}</span>
      <button type="button" className="btn pix new-version-reload" onClick={reload}>RELOAD</button>
      <button type="button" className="btn btn-ghost pix new-version-later" onClick={() => { later.current = served; setServed(null); }}>LATER</button>
    </div>
  );
}

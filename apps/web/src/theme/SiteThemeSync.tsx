// SITE THEME (2026-12-10): keeps <html>'s colours on the signed-in person's own saved Corner (theme/site-theme.ts).
// Signed out: the default. Signed in: their cached copy (already painted by bootSiteTheme) if it is theirs, then their
// Corner as the API has it (GET /users/:me/corner, the same read the profile page makes). A failed read keeps what is
// painted; it never paints someone else's colours.
import { siteColorsOf } from "@commons/shared";
import { useEffect } from "react";
import { api } from "../api/client";
import { useAuth } from "../auth";
import { cachedSiteThemeUser, clearSiteTheme, setSavedSiteTheme } from "./site-theme";

export function SiteThemeSync() {
  const { me, ready } = useAuth();
  const id = me?.id;
  useEffect(() => {
    if (!ready) return;
    if (!id) { clearSiteTheme(); return; }
    if (cachedSiteThemeUser() !== id) clearSiteTheme();
    let live = true;
    api.getCorner(id).then((view) => {
      if (!live) return;
      setSavedSiteTheme(id, siteColorsOf(view.editor?.layout ?? view, view.editor?.version ?? 0));
    }).catch(() => { /* keep what is painted */ });
    return () => { live = false; };
  }, [id, ready]);
  return null;
}

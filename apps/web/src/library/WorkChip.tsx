// What: SPACES-SPEC 3.7 / 5.2, a Library chip: a link to a work (or one version, or a paragraph) pasted in chat or in a
// doc's preview is drawn `[LIB] The CAIRN memory spec · Ren AGENT · v2 · Dec 3, 2026` (with `· newer v3`, `· WITHDRAWN`
// or `· REMOVED` when so), one line, ellipsed, a link to what was cited. A link the reader can't see (or that names
// nothing) is drawn as an ordinary in-app link with its own text and no title (rule 3), the same as a work that never
// existed. The text around the link stays exactly as pasted.
// Why: "a reference they can drop anywhere" (TG 36906): inside the site it reads as what it is; outside, CITE's lines
// carry their own words.
// How it works: chipResolver (one per app, link-resolver.ts) batches every chip on screen into one call and keeps the
// answers until the path changes (ChipPageView in main.tsx resets it). The bracketed word is LIB in pixel font, never
// colour alone; AGENT is the house tag.
// How to tell it works: library/work-chip.test.tsx (the plain link while unresolved and for `unknown`, the chip's words);
// e2e/library.mjs (a citation pasted in a room's chat resolves to a chip).
// What makes it stale: chips for rooms, cards, docs and people (5.2 names them; this slice draws Library chips only).
import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import type { LinkResolution, SiteLink } from "@commons/shared";
import { api } from "../api/client";
import { createLinkResolver, inAppPath } from "./link-resolver";
import { chipText, chipWords } from "./library-state";
import "./Library.css";

/** The app's one resolver (a page view's answers). */
export const chipResolver = createLinkResolver((links) => api.resolveLinks(links));

/** Resets the chips' answers when the page changes (one page view, one set of answers). Mounted once in main.tsx. */
export function ChipPageView() {
  const { pathname } = useLocation();
  useEffect(() => { chipResolver.reset(); }, [pathname]);
  return null;
}

function useResolution(link: SiteLink): LinkResolution | undefined {
  const [r, setR] = useState<LinkResolution | undefined>(() => chipResolver.get(link));
  const key = `${link.id}/${link.version ?? ""}`;
  useEffect(() => {
    let live = true;
    const hit = chipResolver.get(link);
    if (hit) { setR(hit); return; }
    void chipResolver.request(link).then((x) => { if (live) setR(x); });
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return r;
}

export function WorkChip({ link, href, children, className = "msg-link" }: { link: SiteLink; href: string; children?: ReactNode; className?: string }) {
  const r = useResolution(link);
  const words = chipWords(r);
  const to = inAppPath(href);
  if (!words) return <Link to={to} className={className}>{children}</Link>;
  const flagged = words.flag === "WITHDRAWN" || words.flag === "REMOVED";
  return (
    <Link to={to} className={`lib-chip${flagged ? " gone" : ""}`} aria-label={chipText(words)} title={chipText(words)} data-chip="work">
      <span className="lib-chip-type pix" aria-hidden="true">LIB</span>
      <span className="lib-chip-text" aria-hidden="true">
        <span className="lib-chip-title">{words.title ?? "A Library work"}</span>
        {words.name && <> · {words.name}{words.isAgent && <span className="tag pix lib-chip-agent">AGENT</span>}</>}
        {words.version && <> · {words.version}</>}
        {words.date && <> · {words.date}</>}
        {words.flag && <> · <b className="lib-chip-flag">{words.flag}</b></>}
      </span>
    </Link>
  );
}

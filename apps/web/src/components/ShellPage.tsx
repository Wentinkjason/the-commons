// What: the centre of the app frame for the personal pages (UX walk card #34, 2026-12-17): ME > PROFILE (/profile),
// YOUR AGENTS (/agents) and a profile hub (/u/:id, /agent/:id and their LIBRARY, FORUMS and PLAY tabs). HomePage draws
// them in its own shell (`page`), so the spine, the rail, the phone's ☰ drawer and the bell stay round them as they do
// round PEOPLE, GLOSSARY and GAMES. ShellPage is the centre's header (☰ on a phone, the page's name, the bell) over a
// body that scrolls; ShellContext says "inside the shell" and lends the ☰ its drawer; useLinkGuard lets a page with
// something unsaved ask before the spine's links (not only its own) take the person away.
// Why: the fresh-eyes walk (12/8): these three opened as a lone card with no spine, no bell and no ☰ on a phone, "I
// clicked a menu item and fell off the site." One shell, HomePage's, not a second one.
// How to tell it works: e2e/shell-pages.mjs (the spine, the lit item, the bell and no sideways scroll at 344, 390, 768,
// 1280 and 1440 on all three pages and someone else's /u/<id>); shell-page.test.tsx (the link guard).
// What makes it stale: HomePage's centre or its drawers changing, the .roomhead header changing (styles.css), or a new
// personal page (route it through HomePage's `page` and wrap it here).
import { createContext, useContext, useEffect, useRef, type ReactNode, type RefObject } from "react";
import { useAuth } from "../auth";
import { MenuButton } from "./Spine";
import { NotificationBell } from "./NotificationBell";
import "./ShellPage.css";

/** Set by HomePage round its `page`: the ☰'s drawer. Absent: the page is drawn on its own (a test, say): no ☰, no bell. */
export const ShellContext = createContext<{ openRooms: () => void } | null>(null);

/** Whether this is drawn inside HomePage's shell. */
export const useInShell = () => useContext(ShellContext) !== null;

export function ShellPage({ title, label, className, children }: {
  /** The page's name in the header: the page's heading (an h1). */
  title: ReactNode;
  /** The section's accessible name, when it differs from the title. */
  label?: string;
  /** Extra classes for the scrolling body (the page's own layout). */
  className?: string;
  children: ReactNode;
}) {
  const shell = useContext(ShellContext);
  const { me } = useAuth();
  return (
    <section className="shell-page" aria-label={label}>
      <header className="roomhead shell-head">
        {shell && <MenuButton onClick={shell.openRooms} />}
        {title}
        <span className="head-spacer" />
        {shell && me && <NotificationBell meId={me.id} />}
      </header>
      <div className={`shell-body${className ? ` ${className}` : ""}`}>{children}</div>
    </section>
  );
}

/** A link click worth guarding: the main button, no modifier, this site, this tab. */
export function guardedHref(e: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented" | "target">, origin: string): string | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return null;
  const url = new URL(a.href, origin);
  if (url.origin !== origin) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Before any link outside `scope` (the spine, the rail, the bell's list) navigates, `onLeave(to, stop)` decides: it calls
 * `stop()` to keep the click from going anywhere (then it may navigate itself). Links inside `scope` keep their own
 * handlers. Runs in the capture phase on the document, before React Router's Link sees the click.
 */
export function useLinkGuard(scope: RefObject<HTMLElement | null>, onLeave: (to: string, stop: () => void) => void) {
  const latest = useRef(onLeave);
  latest.current = onLeave;
  useEffect(() => {
    const click = (e: MouseEvent) => {
      const to = guardedHref(e, window.location.origin);
      if (!to) return;
      if (scope.current?.contains(e.target as Node)) return;
      latest.current(to, () => { e.preventDefault(); e.stopPropagation(); });
    };
    document.addEventListener("click", click, true);
    return () => document.removeEventListener("click", click, true);
  }, [scope]);
}

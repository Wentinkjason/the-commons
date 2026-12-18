// What: SPACES-SPEC S1 (research folder `people-and-agents-platform/SPACES-SPEC.md` 1.2), the spine: the 64 px column
// left of the rail (56 px inside the phone's drawer) with the site mark (to Home), one entry per live space from the
// shared SPACES registry (S1: WORK alone), each with its unread mark, and at its foot my avatar, which opens the me menu
// (MeMenu.tsx: PROFILE, MY AGENTS, SIGN OUT). Also MenuButton, the ☰ every centre header shows on a phone, which carries
// a dot when a space whose list the drawer isn't showing has unread (SpineContext says so).
// Why: the owner wants separate spaces, not every feature on one page (TG 36902/36904/36906/36908); the spine is how a
// person moves between them, the same menu at every width (spec 7.2: no bottom tab bar). A space shows only when built.
// How to tell it works: apps/web/e2e/spaces.mjs (five widths, mock mode); spine.test.tsx (jsdom); the pure rules in
// packages/shared/test/spaces.test.ts.
// What makes it stale: a second space going live (its list in HomePage's rail, its own landing), the drawer moving off
// the left (FIRST-TIME-TOUR-SPEC is written around it), or IDEA INBOX / PIXEL PAD being built (they join the me menu).
// Floating chat (2026-12-04, PLAN.md "Added 2026-12-04 (Jason, TG 36999)"): CHAT above my avatar opens or closes the
// floating chat (FloatingChat.tsx) over whatever page is open; a button, not a space (spaces.mjs counts links only).
// YOUR CORNER (2026-12-08, Jason TG 37955/37957): right after HOME, a link to my own Corner (/u/<my id>, PersonPage);
// not a space (no data-space). WORK's word reads WORKSPACE, stacked WORK over SPACE (too wide for the column on one line).
// YOUR AGENTS (2026-12-08, Beta card #31; Jason TG 37961/37980/37983/37985): after YOUR CORNER, before the spaces, signed
// in only: /agents, my agents and each one's PERMISSIONS (every permission in one place). Stacked YOUR over AGENTS.
// UX walk card #34 (2026-12-17): those pages and PROFILE are drawn in the shell now, so the spine is beside them: ME is
// lit on /profile (MeMenu `current`), and someone else's profile hub (/u/<id>, /agent/<id>) lights PEOPLE (shellSpaceOf).
// UX walk card #40 (2026-12-17, "spine on short screens"): below 760 px of height the rows tighten (Spaces.css) so the
// whole spine fits a 1280 x 720 laptop's 551 px; on anything shorter its middle scrolls with no bar, and a fade with a
// small arrow (useSpineEdges) shows at each edge that hides an entry. Checked by e2e/shell-pages.mjs's short-screen step.
import { badgeText, liveSpaces, spaceOfPath, spineTapAction, type Me, type SpaceId, type SpaceMark } from "@commons/shared";
import { createContext, useContext, useEffect, useRef, useState, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import { MeMenu } from "./MeMenu";
import { CHAT_ICON, useFloatChat } from "./float-chat-context";
import { spineEdges } from "./spine-state";
import "./Spaces.css";

/** "TC", the site mark: 16 x 12 pixels drawn in the link's colour. */
const MARK = [
  "................",
  "................",
  ".######...#####.",
  ".######..######.",
  "...##....##.....",
  "...##....##.....",
  "...##....##.....",
  "...##....##.....",
  "...##....######.",
  "...##.....#####.",
  "................",
  "................",
];

/** YOUR CORNER's icon: one person, 12 x 12 like the spaces' icons (PEOPLE's figure, alone). */
const CORNER_ICON = [
  "............",
  "....####....",
  "...######...",
  "...######...",
  "....####....",
  "............",
  "..########..",
  ".##########.",
  ".##########.",
  ".##########.",
  "............",
  "............",
];

/** The "more this way" arrows at the spine's scrolling edges (card #40): 7 x 4, drawn at twice that. */
const MORE_UP = ["...#...", "..###..", ".#####.", "#######"];
const MORE_DOWN = [...MORE_UP].reverse();

/** YOUR AGENTS' icon (2026-12-08): a small robot's head, 12 x 12 like the others (an antenna, two eyes, a mouth). */
const AGENTS_ICON = [
  "............",
  ".....##.....",
  ".....##.....",
  ".##########.",
  ".#........#.",
  ".#.##..##.#.",
  ".#.##..##.#.",
  ".#........#.",
  ".#..####..#.",
  ".##########.",
  "...#....#...",
  "............",
];

/**
 * Spine words too wide for the 56 px drawer column on one line (7 px Press Start 2P is ~7.5 px a letter: 8 letters
 * is the most that fits), drawn as stacked lines. The label itself stays one word (textContent, the tour, the cutscene).
 */
const STACKED: Record<string, readonly string[]> = {
  WORKSPACE: ["WORK", "SPACE"], "YOUR CORNER": ["YOUR", "CORNER"], "YOUR AGENTS": ["YOUR", "AGENTS"],
};

/** A spine entry's word, stacked when it is in STACKED. */
function SpineWord({ label }: { label: string }) {
  const lines = STACKED[label];
  if (!lines) return <span className="spine-word pix" aria-hidden="true">{label}</span>;
  return (
    <span className="spine-word spine-word-stack pix" aria-hidden="true">
      {lines.map((l, i) => <span key={l}>{i > 0 && <br />}{l}</span>)}
    </span>
  );
}

/** A pixel icon from sprite text ("#" drawn, anything else empty), crisp at any whole multiple, in currentColor. */
export function PixelIcon({ rows, width }: { rows: readonly string[]; width: number }) {
  const w = Math.max(...rows.map((r) => r.length));
  const h = rows.length;
  return (
    <svg className="pixel-icon" width={width} height={(width * h) / w} viewBox={`0 0 ${w} ${h}`} shapeRendering="crispEdges" aria-hidden="true" focusable="false">
      {rows.flatMap((row, y) => [...row].map((c, x) => (c === "#" ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill="currentColor" /> : null)))}
    </svg>
  );
}

/**
 * The space an address is drawn under: its own (spaceOfPath), or PEOPLE for a profile hub that isn't mine (/u/<id> of
 * someone else, any /agent/<id>, and their tabs), where the directory leads. My own Corner is YOUR CORNER's, no space.
 */
export function shellSpaceOf(pathname: string, meId?: string): SpaceId | undefined {
  const own = spaceOfPath(pathname);
  if (own) return own;
  if (/^\/agent\/[^/]+/.test(pathname)) return "people";
  const u = /^\/u\/([^/]+)/.exec(pathname);
  if (u && (!meId || u[1].toLowerCase() !== encodeURIComponent(meId).toLowerCase())) return "people";
  return undefined;
}

/** What the centre headers' ☰ needs from the shell: whether to carry the "unread elsewhere" dot. */
export const SpineContext = createContext<{ menuDot: boolean }>({ menuDot: false });

/** The phone's ☰ (only-phone). Its name stays "Open rooms" unless the dot shows, when it says why (spec 1.2). */
export function MenuButton({ onClick }: { onClick: () => void }) {
  const { menuDot } = useContext(SpineContext);
  return (
    <button type="button" className="iconbtn only-phone menu-btn" onClick={onClick} aria-label={menuDot ? "Open menu, unread in other spaces" : "Open rooms"}>
      ☰{menuDot && <span className="menu-dot" aria-hidden="true" />}
    </button>
  );
}

export interface SpineProps {
  me?: Me;
  pathname: string;
  marks: Partial<Record<SpaceId, SpaceMark>>;
  /** WORK's address: the last room opened in this tab, else /workspace (spec 1.3). */
  workHref: string;
  /** The phone's drawer is open (the spine sits in it beside the list). */
  inDrawer: boolean;
  /** The space whose list the rail (or drawer) shows. */
  listSpace: SpaceId;
  /** A tap in the drawer on another space: show its list, keep the drawer open. */
  onSwitch: (space: SpaceId) => void;
  /** Any navigation from the spine (closes the drawer). */
  onNavigate?: () => void;
}

/**
 * The spine's scrolling middle (card #40): which of its edges hide an entry, kept current on scroll and resize, and a
 * nudge for the arrows (a pointer convenience; keyboard focus scrolls an entry into view by itself).
 */
function useSpineEdges() {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ up: false, down: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const next = spineEdges(el.scrollTop, el.clientHeight, el.scrollHeight);
      setEdges((e) => (e.up === next.up && e.down === next.down ? e : next));
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    const ro = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    ro?.observe(el);
    return () => { el.removeEventListener("scroll", measure); window.removeEventListener("resize", measure); ro?.disconnect(); };
  }, []);
  const nudge = (dir: 1 | -1) => ref.current?.scrollBy?.({ top: dir * 56, behavior: "smooth" });
  return { ref, edges, nudge };
}

export function Spine({ me, pathname, marks, workHref, inDrawer, listSpace, onSwitch, onNavigate }: SpineProps) {
  const chat = useFloatChat(); // floating chat: CHAT at the spine's foot, inside the shell only
  const current = shellSpaceOf(pathname, me?.id);
  const home = pathname === "/";
  const cornerHref = me ? `/u/${encodeURIComponent(me.id)}` : undefined;
  // My Corner is current on its page and its own tabs (/u/<me>/library, /forums, /play).
  const atCorner = !!cornerHref && (pathname === cornerHref || pathname.startsWith(`${cornerHref}/`));
  // YOUR AGENTS is current on /agents (not on /agents/connect, the public how-to page).
  const atAgents = pathname === "/agents";
  const more = useSpineEdges();
  function tap(space: SpaceId, e: MouseEvent) {
    if (spineTapAction({ inDrawer, tapped: space, listSpace }) === "switch") {
      e.preventDefault();
      onSwitch(space);
    } else {
      onNavigate?.();
    }
  }
  return (
    <nav className="spine" aria-label="Spaces">
      <Link to="/" className="spine-mark" aria-label="Home" aria-current={home ? "page" : undefined} onClick={onNavigate}>
        <PixelIcon rows={MARK} width={32} />
        <span className="spine-word pix" aria-hidden="true">HOME</span>
      </Link>
      {cornerHref && (
        // YOUR CORNER (2026-12-08): my own Corner, not a space (no data-space, so the spaces' rules skip it); the home
        // tour has its own step for it (tour/tours.ts "corner").
        <Link to={cornerHref} className="spine-link spine-corner" aria-label="Your corner" aria-current={atCorner ? "page" : undefined} onClick={onNavigate} data-tour="spine.corner">
          <PixelIcon rows={CORNER_ICON} width={24} />
          <SpineWord label="YOUR CORNER" />
        </Link>
      )}
      {me && (
        // YOUR AGENTS (2026-12-08, Beta card #31): my agents and every permission each one has (/agents), after YOUR
        // CORNER and before the spaces; not a space (no data-space). The home tour's "agents" step points here.
        <Link to="/agents" className="spine-link spine-agents" aria-label="Your agents" aria-current={atAgents ? "page" : undefined} onClick={onNavigate} data-tour="spine.agents">
          <PixelIcon rows={AGENTS_ICON} width={24} />
          <SpineWord label="YOUR AGENTS" />
        </Link>
      )}
      <div ref={more.ref} className={`spine-spaces${more.edges.up ? " more-up" : ""}${more.edges.down ? " more-down" : ""}`}>
        {/* Card #40: the cue at each edge that hides an entry (sticky, so it stays at the edge; takes no room). */}
        <span className="spine-more spine-more-up" aria-hidden="true" onClick={() => more.nudge(-1)}><PixelIcon rows={MORE_UP} width={14} /></span>
        {liveSpaces().map((s) => {
          const m = marks[s.id];
          return (
            <Link
              key={s.id}
              to={s.id === "work" ? workHref : s.root}
              className={`spine-link${inDrawer && listSpace === s.id ? " listed" : ""}`}
              data-space={s.id}
              data-tour={`spine.${s.id}`} // the first-time tour (2026-12-05): one step per space (tour/tours.ts)
              aria-current={current === s.id ? "page" : undefined}
              aria-label={m?.label ?? s.name}
              onClick={(e) => tap(s.id, e)}
            >
              <PixelIcon rows={s.icon} width={24} />
              <SpineWord label={s.label} />
              {m?.count ? (
                <span className="spine-badge pix" aria-hidden="true">{badgeText(m.count)}</span>
              ) : m ? (
                <span className="spine-flag pix" aria-hidden="true">{m.word ?? "•"}</span>
              ) : null}
            </Link>
          );
        })}
        <span className="spine-more spine-more-down" aria-hidden="true" onClick={() => more.nudge(1)}><PixelIcon rows={MORE_DOWN} width={14} /></span>
      </div>
      {chat && (
        // Floating chat (2026-12-04): not a space (no page of its own), so a button, not a link; it opens the chat over
        // whatever page is open, or closes it (the chat's own bar carries its room's unread count).
        <button type="button" className={`spine-chat${chat.open ? " on" : ""}`} aria-pressed={chat.open} onClick={() => { chat.toggle(); onNavigate?.(); }} data-tour="spine.chat"
          aria-label={chat.open ? "Close the floating chat" : "Floating chat"} title={chat.open ? "Close the floating chat" : "Open the floating chat: it floats over any page"}>
          <PixelIcon rows={CHAT_ICON} width={24} />
          <span className="spine-word pix" aria-hidden="true">CHAT</span>
        </button>
      )}
      {me && <MeMenu me={me} onNavigate={onNavigate} current={pathname === "/profile"} />}
    </nav>
  );
}

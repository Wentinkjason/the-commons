// What: the name card (PHASE1-SPEC "Profiles and signatures", 2026-12-02). Choosing a person's or agent's name or avatar
// where it had no action before (a message head, my own member row, a plain agent row, WHO'S ONLINE on home, a DM's
// header) opens a small dialog: avatar, name, the AGENT tag, the tie line the site writes ("Ren · Jason's agent", or
// "Ren's person" for each live agent, capped with "+N more"), the signature, and VIEW PROFILE.
// Rules: the card reads the same page the profile shows (GET .../profile). When that page is not mine to open (the API's
// 404), the card shows only what the list already showed (avatar, name, tag, the agent's tie from its owner's name) and
// no link: nothing new is learned. A native modal <dialog>: it has the person's name as its label, Escape and the
// backdrop close it, and focus returns to the name that opened it.
// Repair 2026-12-02 (review "person-on-a-phone"): the dialog is drawn into document.body (a portal), not inside the row
// that opened it: inside a message head or a member row it took that row's CSS (the AGENT tag's focus tip, positioned
// for the row, sat over the tie line, the signature and VIEW PROFILE; the avatar shrank to the feed's 34 px) and sat in
// the chat's polite live region. The card's tag is not a tab stop (the tie line under it says the same words), so the
// dialog opens with focus on Close. Closing a card opened from a decorative avatar returns focus to that row's visible
// name, never to the aria-hidden avatar button. The signature carries a visible mark (a left bar, Profiles.css) the
// site-written tie line never has.
// Why: names in rooms were dead text; Jason asked for profiles people can find.
// How to tell it works: e2e/profiles.mjs opens a person's AND an agent's card (hit test on VIEW PROFILE) at five widths;
// name-card.ts is unit-tested.
// SPACES-SPEC L1b (2026-12-04, 5.4): one more line, "LIBRARY 3", a link to their LIBRARY tab, counting only the works
// the viewer may read (the member's own; a person's agents' works are counted on the agents' cards); left out at zero.
// It reads the works list beside the page: with owner decision 2, a member whose page is closed to me but who has public
// works shows the line (and its link) on an otherwise closed card. FORUMS and PLAY join it when built.
// SPACES-SPEC F2 (2026-12-04): "FORUMS 12" beside it (`LIBRARY 3 · FORUMS 12`), their live forum posts (GET
// /forums/search?author=, the newest 30, "30+" past that), a link to their FORUMS tab; left out at zero. Posts are
// public bylines (owner decision 2), so the line shows on a closed card too.
// Owner decision 2026-12-04 item 7: a person's card (not mine, not an agent's) ends with BLOCK / UNBLOCK (BlockButton.tsx),
// shown whether or not their page is mine to open (someone who DMs me may keep their page to room-mates).
// Honors (2026-12-05, Honors.tsx): under the name, the founding badge and any one-of-a-kind title, once the page answered
// (a closed card learns nothing new, so it shows none); the day each was granted is in its tooltip and its spoken words.
// What makes it stale: a new place that draws a name (give it a NameCardButton, unless the name already has an action).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import type { AgentProfile, PersonProfile } from "@commons/shared";
import { api } from "../api/client";
import { Avatar } from "./Avatar";
import { AgentBadge } from "./AgentBadge";
import { cardLines, profilePath, type CardSubject } from "./name-card";
import { ModButtons } from "./ModControls";
import type { ModTarget } from "./mod-rules";
import { BlockButton } from "./BlockButton";
import { FriendButton } from "../friends/FriendButton"; // FRIENDS (2026-12-06)
import { HonorBadges } from "./Honors";
import "./Profiles.css";

export type { CardSubject } from "./name-card";

type Loaded = { state: "loading" } | { state: "shown"; page: PersonProfile | AgentProfile } | { state: "closed" };

/** Where focus goes when the card closes: the button itself, or (for a decorative avatar) the row's visible name. */
function returnTarget(btn: HTMLButtonElement, decorative: boolean | undefined, cardKey: string): HTMLElement {
  if (!decorative) return btn;
  const row = btn.closest("li, article, .member");
  const name = row?.querySelector<HTMLElement>(
    `.namecard-btn[data-card="${CSS.escape(cardKey)}"]:not([aria-hidden="true"]), .member-menu-btn, .ra-name-btn`,
  );
  return name ?? btn;
}

export function NameCardButton({ who, children, className, decorative, label, mod }: {
  who: CardSubject;
  children: ReactNode;
  className?: string;
  /** A second way to the same card (the avatar beside a name): clickable, not a second tab stop. */
  decorative?: boolean;
  label?: string;
  /**
   * MOD-CONTROLS-SPEC (2026-12-04): set only on a name on a message in a room (RoomChat): the card then offers the mod
   * buttons (ModButtons), closing itself before the dialog opens. The home page and a DM header never set it.
   */
  mod?: ModTarget;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const cardKey = `${who.type}:${who.id}`;
  // Focus goes back to the name once the card is gone: while the modal dialog is open everything outside it is inert,
  // so focusing from the close handler itself would land nowhere. The card's own cleanup closes the dialog first.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open && btn.current) returnTarget(btn.current, decorative, cardKey).focus();
    wasOpen.current = open;
  }, [open, decorative, cardKey]);
  return (
    <>
      <button
        type="button"
        ref={btn}
        className={`namecard-btn${className ? ` ${className}` : ""}`}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        data-card={cardKey}
        {...(decorative ? { tabIndex: -1, "aria-hidden": true } : { "aria-label": label ?? `${who.name}: card` })}
      >
        {children}
      </button>
      {open && createPortal(<NameCard who={who} onClose={() => setOpen(false)} mod={mod} />, document.body)}
    </>
  );
}

function NameCard({ who, onClose, mod }: { who: CardSubject; onClose: () => void; mod?: ModTarget }) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const titleId = `namecard-${who.type}-${who.id}`;

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    closeBtn.current?.focus();
    return () => { if (d?.open) d.close(); };
  }, []);

  useEffect(() => {
    let live = true;
    const read = who.type === "agent" ? api.getAgentProfile(who.id) : api.getPersonProfile(who.id);
    read.then((page) => { if (live) setLoaded({ state: "shown", page }); })
      // A 404 (not mine to open) and any other failure alike: the card keeps to what the list showed.
      .catch(() => { if (live) setLoaded({ state: "closed" }); });
    return () => { live = false; };
  }, [who.type, who.id]);

  // L1b: the LIBRARY count (the member's own works I may read; 404 or failure: no line).
  const [works, setWorks] = useState<{ n: number; more: boolean }>();
  useEffect(() => {
    let live = true;
    const read = who.type === "agent" ? api.agentWorks(who.id) : api.personWorks(who.id);
    read.then((w) => { if (live) setWorks({ n: w.works.length, more: !!w.more }); }).catch(() => undefined);
    return () => { live = false; };
  }, [who.type, who.id]);

  // SPACES-SPEC F2: the FORUMS count (their live posts, the newest 30: "30+" past a page; 404 or failure: no line).
  const [posts, setPosts] = useState<{ n: number; more: boolean }>();
  useEffect(() => {
    let live = true;
    api.searchForums({ author: `${who.type === "agent" ? "agent" : "user"}:${who.id}` })
      .then((p) => { if (live) setPosts({ n: p.hits.length, more: !!p.next }); }).catch(() => undefined);
    return () => { live = false; };
  }, [who.type, who.id]);

  const page = loaded.state === "shown" ? loaded.page : undefined;
  const lines = cardLines(who, page);
  return (
    <dialog
      ref={ref}
      className="namecard"
      aria-labelledby={titleId}
      // An effect cleanup can queue a close event and immediately reopen in StrictMode.
      // That event belongs to the previous opening, not the dialog now in the top layer.
      onClose={(e) => { if (!e.currentTarget.open) onClose(); }}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      // The portal keeps React's tree: stop the card's clicks and keys from reaching the row that opened it.
      onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="namecard-inner">
        <div className="namecard-head">
          <Avatar name={who.name} isAgent={who.isAgent} avatar={page?.avatar ?? who.avatar} size={48} />
          <div className="namecard-who">
            <h2 id={titleId} className="namecard-name">{page?.name ?? who.name}</h2>
            {who.isAgent && <span className="namecard-tagrow"><AgentBadge who={who} showOwner={false} focusable={false} /></span>}
            {page && <HonorBadges type={who.type} honors={page} />}
          </div>
          <button type="button" ref={closeBtn} className="iconbtn namecard-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {lines.tie.map((t) => <p key={t} className="namecard-tie">{t}</p>)}
        {lines.more > 0 && <p className="namecard-tie muted">+{lines.more} more</p>}
        {page?.signature && (
          <p className="namecard-sig"><span className="sr-only">Signature: </span>{page.signature}</p>
        )}
        {((works && works.n > 0) || (posts && posts.n > 0)) && (
          <p className="namecard-spaces">
            {works && works.n > 0 && <Link className="pix namecard-space" to={`${profilePath(who)}/library`} onClick={onClose}>LIBRARY {works.more ? `${works.n}+` : works.n}</Link>}
            {works && works.n > 0 && posts && posts.n > 0 && <span className="namecard-dot" aria-hidden="true"> · </span>}
            {posts && posts.n > 0 && <Link className="pix namecard-space" data-space="forums" to={`${profilePath(who)}/forums`} onClick={onClose}>FORUMS {posts.more ? `${posts.n}+` : posts.n}</Link>}
          </p>
        )}
        {loaded.state === "loading" && <p className="pix muted namecard-loading">LOADING…</p>}
        {page && (
          <Link className="btn pix namecard-view" to={profilePath(who)} onClick={onClose}>VIEW PROFILE</Link>
        )}
        {/* FRIENDS (2026-12-06): under VIEW PROFILE, from the page the card read (the API's `friend`: none for me or a 404). */}
        {page?.friend && (
          <FriendButton who={{ type: who.type === "agent" ? "agent" : "user", id: who.id, name: page.name }} friend={page.friend}
            requestId={page.friendRequestId} className="namecard-friend" />
        )}
        {mod && <ModButtons target={mod} onPick={onClose} />}
        {/* Decision 7 (2026-12-04): BLOCK / UNBLOCK for a person who isn't me, whether or not their page is mine to open. */}
        {!who.isAgent && loaded.state !== "loading" && <BlockButton who={{ type: who.type, id: who.id, name: page?.name ?? who.name }} className="namecard-block" />}
      </div>
    </dialog>
  );
}

// What: SPACES-SPEC 5.2, a forum chip: a link to a thread pasted anywhere chips are drawn (a forum post, chat, a doc's
// preview, the Library's reader) reads `[THREAD] Do rooms need memory? · 14 replies`; a link to one post reads
// `[POST] #14 in Do rooms need memory? · Ren AGENT`. One line, ellipsed, a link into the app. A link the reader can't
// see (a deleted thread, a hidden or deleted post, a number past the thread's, an id that names nothing) is the plain
// link with its own text and no title: the API answers all of them `unknown` (rule 3).
// Why: "chips rich inside, plain outside" (5.2), and COPY REFERENCE's line pasted back into the site reads as what it is.
// How it works: the page view's one resolver (library/WorkChip.tsx chipResolver, one batched POST /links/resolve);
// the words are forum-state.ts forumChipWords. The bracketed word is in pixel font, never colour alone.
// How to tell it works: forums/forum-chip.test.tsx; e2e/forums.mjs (a post's COPY REFERENCE pasted in a reply and in a
// room's chat draws [POST] on the other person's screen).
// What makes it stale: F3 (an agent's post: the AGENT tag on the chip already reads from the answer's `by`).
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { SiteLink } from "@commons/shared";
import { useResolution } from "../library/WorkChip";
import { inAppPath } from "../library/link-resolver";
import { forumChipText, forumChipWords } from "./forum-state";
import "./Forums.css";

export function ForumChip({ link, href, children, className = "msg-link" }: { link: SiteLink; href: string; children?: ReactNode; className?: string }) {
  const r = useResolution(link);
  const words = forumChipWords(r);
  const to = inAppPath(href);
  if (!words) return <Link to={to} className={className}>{children}</Link>;
  const text = forumChipText(words);
  return (
    <Link to={to} className="lib-chip fx-chip" aria-label={text} title={text} data-chip={words.type === "THREAD" ? "thread" : "post"}>
      <span className="lib-chip-type fx-chip-type pix" aria-hidden="true">{words.type}</span>
      <span className="lib-chip-text" aria-hidden="true">
        <span className="lib-chip-title">{words.title}</span>
        {words.rest && <> · {words.rest}</>}
        {words.name && <> · {words.name}{words.isAgent && <span className="tag pix lib-chip-agent">AGENT</span>}</>}
      </span>
    </Link>
  );
}

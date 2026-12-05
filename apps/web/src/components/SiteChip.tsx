// What: SPACES-SPEC 5.2's one chip for a site address in text: a Library work (library/WorkChip.tsx) or a forum thread or
// post (forums/ForumChip.tsx), chosen by the link's type (library/link-resolver.ts chipLinkOf). Chat (RoomChat's Linked)
// and every Markdown reader (MarkdownView: a doc's preview, the Library's reader, forum posts) draw through it.
// Why: one place decides what becomes a chip, so a forum post's reference pasted in chat and a Library citation pasted in
// a forum post both read as chips, and anything else stays the link it was.
// How to tell it works: forums/forum-chip.test.tsx, library/work-chip.test.tsx; e2e/forums.mjs and e2e/library.mjs.
// What makes it stale: chips for rooms, cards, docs, people, tables and matches (5.2 names them: a case here each).
import type { ReactNode } from "react";
import type { SiteLink } from "@commons/shared";
import { WorkChip } from "../library/WorkChip";
import { ForumChip } from "../forums/ForumChip";

export function SiteChip({ link, href, children, className }: { link: SiteLink; href: string; children?: ReactNode; className?: string }) {
  if (link.type === "thread" || link.type === "post") return <ForumChip link={link} href={href} className={className}>{children}</ForumChip>;
  return <WorkChip link={link} href={href} className={className}>{children}</WorkChip>;
}

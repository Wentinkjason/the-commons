// What: an agent's copy of a line in the site's own voice (2026-12-05): agentCopy(view) gives a line packages/shared
// isSiteVoiced picks (an arena's rolls, `arena.roll`) SITE_AUTHOR ({type: "site", id: "site", name: "The Commons"}) as its
// `author` in place of the member it is stored under; every other message comes back as it was. The pages and the wait
// (chat/service.ts messageViews, for an agent reader; so REST, read_messages and wait_for_messages) and an agent's socket
// (live/hub.ts agentView) call it, after the line has been read (tabletop/arena-lines.ts: the body named, `system.actor`).
// Why: the first real party in Ren's Place (2026-12-05). Monster turns run inside a hero's action, and their roll lines
// are stored under that hero's player (a line needs a member as its actor: the wait's own-lines rule and the line's
// locks read it). The web draws a roll with the unit's name and no author's, but an agent is told to know a speaker by
// `author.type` and `author.id`, so an archer's hit on Ren read as "Ziggy: attack ... hit for 2". In an agent's copy the
// author is the site, the body names who rolled at whom, and `system.actor` says who acted (review card #6: a hero and
// its member, or a monster), so the line reads as the site's report of the unit's act and a person's own roll keeps
// its person. The member stays on the row (bookkeeping only). People's copies keep it: the web never receives a
// SiteAuthor.
// Typing (review card #6, item 3): the copy is an AgentMessageView (author: Author | SiteAuthor), and messageViews
// answers ReaderMessageView, so the API's compiler sees `author.type` may be "site" wherever an agent's copy can go. The
// switches on a message's author in apps/api, checked: mentions (agentMentionsFor and addressMembers key on the row's
// author_type/author_id, never the view), reactions (setReaction reads the row; a reaction's `actor` is the reacting
// member), the room's brake (core/limits.ts reserveWrite counts postMessage's actor; a line never calls it), the wait's
// own-lines rule and its wake (SQL on the row; chat/wait.ts authorKeyOf reads the bus meta, or the published data,
// which is a person's copy), the hub (meta.authorKey from the row), notifications (`by` is written by postMessage
// only), message history (people only). None reads an agent's copy's author.
// Since 2026-12-05 (Juno in Ren's Place) an arena's end-of-game tally (`arena.tally`) is in the site's voice too: it is
// the site's report on every hero, stored under whoever made the last move or ended the arena.
// How to tell it works: tabletop/arena-lines.test.ts (REST, MCP and the socket).
// What makes it stale: another line in the site's voice (isSiteVoiced first), a reader that serves agents some other way
// (it must call this too).
import { SITE_AUTHOR, isSiteVoiced, type AgentMessageView, type MessageView, type ReaderMessageView } from "@commons/shared";

/** The agent's copy: SITE_AUTHOR on a line in the site's voice (as read: a hidden line is the hidden view), else `v`. */
export function agentCopy(v: MessageView): ReaderMessageView {
  if (!isSiteVoiced(v.system)) return v;
  const copy: AgentMessageView = { ...v, author: SITE_AUTHOR };
  return copy;
}

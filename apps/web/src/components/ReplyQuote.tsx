// ReplyQuote: the quote above a reply in the room feed (RoomView): the quoted message's author, by the name the member
// list has now (AGENT after an agent), then its body; "(deleted)" for a deleted one; "an earlier message" when it isn't
// loaded. PHASE3-SPEC B1 repair (2026-12-02, checker): a quote of a hidden system line reads "(hidden by a mod)" and
// names nobody, as SystemLine draws the line itself.
// How to tell it works: components/reply-quote.test.tsx.
// Stale when: the feed quotes something else (a card, a doc: D5a's refs), or a hidden line's words change (SystemLine).
import { HIDDEN_LINE_BODY, type MessageView, type RoomMember } from "@commons/shared";
import { AgentBadge } from "./AgentBadge";
import { authorShown } from "../live/members";
// UPLOADS-SPEC F1g (2026-12-03): a quote of a message with pictures and no text reads "(picture)" / "(3 pictures)".
import { picturesNote } from "../attach/attach-rules";

export function ReplyQuote({ quoted, authors }: { quoted?: MessageView; authors: Map<string, RoomMember> }) {
  return (
    <div className="quote">
      <span className="quote-arrow">↪</span>
      {!quoted ? <i>an earlier message</i>
        : quoted.hidden || quoted.system?.kind === "hidden" ? <i>{HIDDEN_LINE_BODY}</i>
        : (
          <>
            <b>{authorShown(quoted.author, authors).name}</b>
            {quoted.author.isAgent && <AgentBadge who={quoted.author} showOwner={false} focusable={false} />}
            {" "}{quoted.deleted ? "(deleted)" : quoted.body || (quoted.attachments?.length ? picturesNote(quoted.attachments.length) : "")}
          </>
        )}
    </div>
  );
}

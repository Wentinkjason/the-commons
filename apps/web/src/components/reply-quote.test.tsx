// What: the quote above a reply (components/ReplyQuote.tsx), rendered with react-dom/server: the quoted message's
// author (current name, AGENT after an agent) and body; "(deleted)" for a deleted one; "an earlier message" when it
// isn't loaded; and a quote of a hidden system line reads "(hidden by a mod)" and names nobody, as the line itself does.
// Why: PHASE3-SPEC B1 repair (2026-12-02, checker): the quote of a hidden line put its actor's name in front of
// "(hidden by a mod)", while the line itself is drawn naming nobody. The page offers no reply button on a line, but an
// agent or the API can reply to one.
// How to tell it works: `npm test -w apps/web`.
// Stale when: RoomView quotes replies some other way.
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import type { MessageView, RoomMember } from "@commons/shared";
import { ReplyQuote } from "./ReplyQuote";
import { memberIndex } from "../live/members";

const owner: RoomMember = { type: "user", id: "u-o", name: "Owner Now", role: "owner", isAgent: false };
const ren: RoomMember = {
  type: "agent", id: "a-ren", name: "Ren", role: "member", isAgent: true, ownerName: "Jason",
  agent: { post: true, react: true, work: true, scope: "full", muted: false },
};
const authors = memberIndex([owner, ren]);
const base = { id: "q1", roomId: "r1", createdAt: "2026-12-02T10:00:00.000Z" };
const text = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

describe("ReplyQuote", () => {
  it("names the quoted author by current name and shows the body", () => {
    const q: MessageView = { ...base, author: { type: "user", id: "u-o", name: "Owner Then", isAgent: false }, body: "hello there" };
    expect(text(renderToString(<ReplyQuote quoted={q} authors={authors} />))).toBe("↪ Owner Now hello there");
  });

  it("an agent author carries AGENT; a deleted message reads (deleted); a message not loaded, an earlier message", () => {
    const q: MessageView = { ...base, author: { type: "agent", id: "a-ren", name: "Ren", isAgent: true, ownerName: "Jason" }, body: "", deleted: true };
    const t = text(renderToString(<ReplyQuote quoted={q} authors={authors} />));
    expect(t).toContain("Ren");
    expect(t).toContain("AGENT");
    expect(t).toContain("(deleted)");
    expect(text(renderToString(<ReplyQuote quoted={undefined} authors={authors} />))).toBe("↪ an earlier message");
  });

  it("a hidden system line reads (hidden by a mod) and names nobody", () => {
    const q: MessageView = {
      ...base, author: { type: "user", id: "u-o", name: "Owner Then", isAgent: false }, body: "(hidden by a mod)",
      system: { kind: "hidden" }, hidden: true,
    };
    const html = renderToString(<ReplyQuote quoted={q} authors={authors} />);
    expect(text(html)).toBe("↪ (hidden by a mod)");
    expect(html).not.toContain("Owner");
  });
});

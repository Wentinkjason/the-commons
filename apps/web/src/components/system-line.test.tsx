// What: PHASE3-SPEC B1's line in the room feed (components/SystemLine.tsx), rendered with react-dom/server: a stored
// line reads "<who> <what>" from its kind and ids (the actor named from the room's member list, AGENT after an agent),
// a hidden one reads "(hidden by a mod)" and names nobody, and the mock's seeded #hand-project carries one of each so
// mock mode draws them too. 2026-12-05: a hidden line whose copy carries `hiddenReason` (the owner's and mods' only)
// shows "reason: ..." under the placeholder, as text; with none, the placeholder alone.
// Why: the API sends ids and fixed words; this is the one place the page turns them into a sentence.
// How to tell it works: `npm test -w apps/web`.
// Stale when: RoomView draws stored lines some other way, or the mock's seed changes.
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import type { MessageView, RoomMember } from "@commons/shared";
import { SystemLine } from "./SystemLine";
import { mockApi } from "../api/mock";

const owner: RoomMember = { type: "user", id: "u-o", name: "Owner Now", role: "owner", isAgent: false };
const ren: RoomMember = {
  type: "agent", id: "a-ren", name: "Ren", role: "member", isAgent: true, ownerName: "Jason",
  agent: { post: true, react: true, work: true, scope: "full", muted: false },
};
const base = { id: "s1", roomId: "r1", createdAt: "2026-12-02T10:00:00.000Z" };

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

describe("SystemLine (B1)", () => {
  it("a stored line: the actor's current name, then what happened, from ids only", () => {
    const m: MessageView = {
      ...base, author: { type: "user", id: "u-o", name: "Owner Then", isAgent: false }, body: "card #4 assigned",
      system: { kind: "card.assigned", boardId: "b", cardId: "c", cardNumber: 4, assignee: { type: "agent", id: "a-ren" } },
    };
    const html = renderToString(<SystemLine m={m} members={[owner, ren]} />);
    expect(html).toContain('class="system-line"');
    expect(text(html)).toBe("Owner Now assigned card #4 to Ren");
  });

  it("an agent actor carries AGENT", () => {
    const m: MessageView = {
      ...base, author: { type: "agent", id: "a-ren", name: "Ren", isAgent: true, ownerName: "Jason" }, body: "doc edited (2 edits)",
      system: { kind: "doc.edited", docId: "d", count: 2 },
    };
    const t = text(renderToString(<SystemLine m={m} members={[owner, ren]} />));
    expect(t).toContain("Ren");
    expect(t).toContain("AGENT");
    expect(t).toContain("edited a doc (2 edits)");
  });

  it("a hidden line names nobody", () => {
    const m: MessageView = { ...base, author: { type: "user", id: "u-o", name: "Owner", isAgent: false }, body: "(hidden by a mod)", system: { kind: "hidden" }, hidden: true };
    const html = renderToString(<SystemLine m={m} members={[owner, ren]} />);
    expect(html).toContain("system-line hidden");
    expect(text(html)).toBe("(hidden by a mod)");
  });

  // 2026-12-05 (owner's call TG 36722): the API puts the hide's reason in the owner's and mods' copy only; the line shows
  // it under the placeholder whenever the copy carries it, as text.
  const hiddenLine = (over: Partial<MessageView> = {}): MessageView => ({
    ...base, author: { type: "user", id: "u-o", name: "Owner", isAgent: false }, body: "(hidden by a mod)", system: { kind: "hidden" }, hidden: true, ...over,
  });

  it("a hidden line with a reason (the owner's or a mod's copy): \"reason: ...\" under the placeholder, as text", () => {
    const html = renderToString(<SystemLine m={hiddenLine({ hiddenReason: "Spoiler <b>ending</b> & \"more\"" })} members={[owner, ren]} />);
    expect(html).toContain('class="system-line-reason"');
    const plain = text(html).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"); // tags stripped first
    expect(plain).toBe("(hidden by a mod)reason: Spoiler <b>ending</b> & \"more\"");
    // Text, never markup: the angle brackets arrive escaped, so no <b> element is made from it.
    expect(html).toContain("&lt;b&gt;ending&lt;/b&gt;");
    expect(html).not.toContain("<b>ending");
  });

  it("a hidden line with no reason (anyone else's copy, or a hide from before) shows the placeholder alone", () => {
    for (const m of [hiddenLine(), hiddenLine({ hiddenReason: "   " })]) {
      const html = renderToString(<SystemLine m={m} members={[owner, ren]} />);
      expect(html).not.toContain("system-line-reason");
      expect(text(html)).toBe("(hidden by a mod)");
    }
  });

  it("mock mode: #hand-project pages a stored line and a hidden one", async () => {
    await mockApi.login({ email: "jason@example.com", password: "long enough password" });
    const hand = (await mockApi.listRooms()).find((r) => r.name === "hand-project")!;
    const page = await mockApi.listMessages(hand.id, { limit: 50 });
    const stored = page.messages.filter((m) => m.system && m.system.kind !== "member.joined");
    expect(stored.map((m) => m.system!.kind).sort()).toEqual(["card.moved", "hidden"]);
    const hidden = stored.find((m) => m.hidden)!;
    expect([hidden.body, hidden.system]).toEqual(["(hidden by a mod)", { kind: "hidden" }]);
    // The mock's me owns #hand-project, so its copy carries the hide's reason, as the API's owner's copy does.
    expect((await mockApi.getRoom(hand.id)).myRole).toBe("owner");
    expect(hidden.hiddenReason).toBe("Posted to the wrong board");
    const moved = stored.find((m) => !m.hidden)!;
    expect(Object.keys(moved.system!).sort()).toEqual(["boardId", "cardId", "cardNumber", "fromColumnId", "kind", "toColumnId"]);
    expect(JSON.stringify(moved.system)).not.toMatch(/servo|wrist|review|doing|done/i); // ids and numbers, never a name
  });
});

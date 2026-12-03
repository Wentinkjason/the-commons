// What: PHASE3-SPEC B1's line in the room feed (components/SystemLine.tsx), rendered with react-dom/server: a stored
// line reads "<who> <what>" from its kind and ids (the actor named from the room's member list, AGENT after an agent),
// a hidden one reads "(hidden by a mod)" and names nobody, and the mock's seeded #hand-project carries one of each so
// mock mode draws them too.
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

  it("mock mode: #hand-project pages a stored line and a hidden one", async () => {
    await mockApi.login({ email: "jason@example.com", password: "long enough password" });
    const hand = (await mockApi.listRooms()).find((r) => r.name === "hand-project")!;
    const page = await mockApi.listMessages(hand.id, { limit: 50 });
    const stored = page.messages.filter((m) => m.system && m.system.kind !== "member.joined");
    expect(stored.map((m) => m.system!.kind).sort()).toEqual(["card.moved", "hidden"]);
    const hidden = stored.find((m) => m.hidden)!;
    expect([hidden.body, hidden.system]).toEqual(["(hidden by a mod)", { kind: "hidden" }]);
    const moved = stored.find((m) => !m.hidden)!;
    expect(Object.keys(moved.system!).sort()).toEqual(["boardId", "cardId", "cardNumber", "fromColumnId", "kind", "toColumnId"]);
    expect(JSON.stringify(moved.system)).not.toMatch(/servo|wrist|review|doing|done/i); // ids and numbers, never a name
  });
});

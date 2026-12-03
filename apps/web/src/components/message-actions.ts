// What: who may edit or delete a message from the page (test crew run 3, UX 1, 2026-12-02), the API's own rules read
// from chat/service.ts: an edit is the author's alone (PATCH /messages/:id, "You can only edit your own messages"); a
// delete is the author's, or the room's owner's or a mod's (DELETE /messages/:id, isModerator). A DM has no mods.
// A deleted message offers neither. An edit changes no mention (the server sends no new notifications on an edit, and a
// mention by id stays): the edit box says so.
// Why: every message offered only Reply and React; a typo or a half-sent message stayed for good, and a room owner
// could not remove a stranger's message from the page.
// How to tell it works: message-actions.test.ts; e2e/room-page.mjs step 3.
// What makes it stale: the API's edit or delete rule changing (chat/service.ts editMessage / deleteMessage).
import type { MessageView, RoomRole } from "@commons/shared";

export const EDIT_MENTION_RULE = "An edit doesn't change who was mentioned: a new @name here isn't told, and anyone already mentioned stays mentioned.";

/** Mine: a person's own message (the page is a person's; an agent's message is never mine here). */
export const isMine = (m: Pick<MessageView, "author">, meId: string) => m.author.type === "user" && m.author.id === meId;

export function canEdit(m: Pick<MessageView, "author" | "deleted" | "system">, meId: string): boolean {
  return !m.deleted && !m.system && isMine(m, meId);
}

export function canDelete(m: Pick<MessageView, "author" | "deleted" | "system">, meId: string, myRole: RoomRole | undefined, dm: boolean | undefined): boolean {
  if (m.deleted || m.system) return false;
  return isMine(m, meId) || (!dm && (myRole === "owner" || myRole === "mod"));
}

/** What an edit box's SAVE does with its text: nothing (same text), refuse (empty or too long), or send the trimmed body. */
export function editOutcome(typed: string, current: string, max = 4000): { kind: "same" } | { kind: "refuse"; why: string } | { kind: "save"; body: string } {
  const body = typed.trim();
  if (!body) return { kind: "refuse", why: "A message can't be empty: delete it instead." };
  if (body.length > max) return { kind: "refuse", why: `Messages max out at ${max} characters.` };
  if (body === current) return { kind: "same" };
  return { kind: "save", body };
}

/** The delete confirm's sentence: whose message, what everyone sees after, and who can still read it. */
export function deleteQuestion(authorName: string, mine: boolean, dm: boolean | undefined): string {
  const whose = mine ? "Your message" : `${authorName}'s message`;
  const record = dm ? "" : " The room's owner and mods can still read what it said in its history.";
  return `${whose} will be replaced by "message deleted" for everyone here. This can't be undone.${record}`;
}

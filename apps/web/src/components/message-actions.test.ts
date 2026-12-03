// What: unit tests for who may edit or delete a message from the page (message-actions.ts), against the API's rules.
// Why: test crew run 3, UX 1: no edit and no delete anywhere on the page; build nothing the API refuses.
// How to tell it works: `npm test -w apps/web` passes; the browser half is e2e/room-page.mjs step 3.
// What makes it stale: message-actions.ts changes, or the API's edit/delete rule (chat/service.ts) does.
import { describe, expect, it } from "vitest";
import type { MessageView } from "@commons/shared";
import { canDelete, canEdit, deleteQuestion, editOutcome } from "./message-actions";

const msg = (authorType: "user" | "agent", authorId: string, extra: Partial<MessageView> = {}): MessageView => ({
  id: "m1", roomId: "r1", body: "hi", createdAt: "2026-12-02T10:00:00.000Z",
  author: { type: authorType, id: authorId, name: authorId === "me" ? "Me" : "Blake", isAgent: authorType === "agent" }, ...extra,
});

describe("canEdit: the author alone (PATCH /messages/:id)", () => {
  it("my own message, not deleted", () => {
    expect(canEdit(msg("user", "me"), "me")).toBe(true);
    expect(canEdit(msg("user", "me", { deleted: true }), "me")).toBe(false);
    expect(canEdit(msg("user", "blake"), "me")).toBe(false);
  });
  it("never an agent's message, even one with my id string", () => {
    expect(canEdit(msg("agent", "me"), "me")).toBe(false);
  });
});

describe("canDelete: the author, or the room's owner or a mod (DELETE /messages/:id)", () => {
  it("mine at any role; someone else's only as owner or mod, never in a DM", () => {
    expect(canDelete(msg("user", "me"), "me", "guest", false)).toBe(true);
    expect(canDelete(msg("user", "blake"), "me", "member", false)).toBe(false);
    expect(canDelete(msg("user", "blake"), "me", "guest", false)).toBe(false);
    expect(canDelete(msg("user", "blake"), "me", "mod", false)).toBe(true);
    expect(canDelete(msg("agent", "bot"), "me", "owner", false)).toBe(true);
    expect(canDelete(msg("user", "blake"), "me", "owner", true)).toBe(false);
    expect(canDelete(msg("user", "me"), "me", "member", true)).toBe(true);
  });
  it("a deleted message offers nothing", () => {
    expect(canDelete(msg("user", "me", { deleted: true }), "me", "owner", false)).toBe(false);
  });
});

describe("editOutcome", () => {
  it("same text (re-padded) is no request; empty and too long are refused with a reason; else the trimmed body", () => {
    expect(editOutcome("  hi  ", "hi")).toEqual({ kind: "same" });
    expect(editOutcome("   ", "hi").kind).toBe("refuse");
    expect(editOutcome("x".repeat(4001), "hi").kind).toBe("refuse");
    expect(editOutcome(" hello ", "hi")).toEqual({ kind: "save", body: "hello" });
  });
});

describe("deleteQuestion", () => {
  it("names whose message, and says the room's record keeps it except in a DM", () => {
    expect(deleteQuestion("Blake", false, false)).toMatch(/^Blake's message .* owner and mods can still read/);
    expect(deleteQuestion("Me", true, true)).toBe('Your message will be replaced by "message deleted" for everyone here. This can\'t be undone.');
  });
});

// A room's document list under its live events (live/doc-list.ts).
import { describe, expect, it } from "vitest";
import type { DocSummary } from "@commons/shared";
import { applyDocEvent, applyDocEvents, touchesDocList } from "./doc-list";

const by = (id: string, name: string) => ({ type: "user" as const, id, name, isAgent: false });
const row = (id: string, title: string, version: number, at: string): DocSummary => ({
  id, roomId: "r1", kind: "markdown", title, version, createdBy: by("u1", "Avery"), updatedBy: by("u1", "Avery"), updatedAt: at, metaRev: 0,
});
const ev = (event: string, data: object, roomId = "r1") => ({ event, roomId, data, at: "" }) as never;

describe("doc list events", () => {
  const list = [row("d2", "Two", 3, "2026-12-03T10:00:00Z"), row("d1", "One", 1, "2026-12-03T09:00:00Z")];

  it("a text change moves the doc to the top with who and when; a rename changes the title only", () => {
    const step = applyDocEvent(list, "r1", ev("doc.updated", { id: "d1", kind: "markdown", title: "One", version: 2, updatedBy: by("u2", "Blake"), updatedAt: "2026-12-03T11:00:00Z" }));
    expect(step.list!.map((d) => [d.id, d.version, d.updatedBy.name])).toEqual([["d1", 2, "Blake"], ["d2", 3, "Avery"]]);
    const renamed = applyDocEvent(step.list, "r1", ev("doc.updated", { id: "d2", kind: "markdown", title: "Renamed", version: 3, updatedBy: by("u1", "Avery"), updatedAt: "2026-12-03T10:00:00Z" }));
    expect(renamed.list!.find((d) => d.id === "d2")!.title).toBe("Renamed");
  });

  it("an event from an older version changes nothing, not even the title (a rename since then would be taken back)", () => {
    // The list was read at version 3 with the title "Two"; an event announced at version 2, with the title it had then,
    // arrives late (a reconnect's re-read, two announces of typing publishing out of order).
    const step = applyDocEvent(list, "r1", ev("doc.updated", { id: "d2", kind: "markdown", title: "Late title", version: 2, updatedBy: by("u2", "Blake"), updatedAt: "2026-12-03T08:00:00Z" }));
    expect(step).toEqual({ list, reread: false });
    expect(step.list!.find((d) => d.id === "d2")).toMatchObject({ version: 3, title: "Two", updatedAt: "2026-12-03T10:00:00Z" });
  });

  it("a delete removes it; a created doc the list lacks asks for a re-read; other rooms and events change nothing", () => {
    expect(applyDocEvent(list, "r1", ev("doc.deleted", { id: "d1" })).list!.map((d) => d.id)).toEqual(["d2"]);
    expect(applyDocEvent(list, "r1", ev("doc.created", { id: "d9", title: "New", version: 1 })).reread).toBe(true);
    expect(applyDocEvent(list, "r1", ev("doc.created", { id: "d9" }, "r2"))).toEqual({ list, reread: false });
    expect(applyDocEvent(list, "r1", ev("card.created", { id: "d1" }))).toEqual({ list, reread: false });
  });

  it("a late doc.deleted from before a restore leaves the restored doc (the metadata revision orders them)", () => {
    // Archived at revision 4, restored at 5; the list was read after the restore. Neither changes the version or the
    // time, so only metaRev can tell the archive's late event is older than the row.
    const restored = [{ ...row("d1", "Budget", 3, "2026-12-03T09:00:00Z"), metaRev: 5 }];
    const late = { id: "d1", kind: "markdown", title: "Budget", version: 3, updatedBy: by("u1", "Avery"), updatedAt: "2026-12-03T09:00:00Z", metaRev: 4 };
    expect(applyDocEvent(restored, "r1", ev("doc.deleted", late))).toEqual({ list: restored, reread: false });
    // The archive itself, after the read: it removes the row.
    expect(applyDocEvent(restored, "r1", ev("doc.deleted", { ...late, metaRev: 6 })).list).toEqual([]);
    // A rename from before the restore, arriving late, doesn't take the title back either; a newer one applies.
    expect(applyDocEvent(restored, "r1", ev("doc.updated", { ...late, title: "Old", metaRev: 3 })).list).toBe(restored);
    expect(applyDocEvent(restored, "r1", ev("doc.updated", { ...late, title: "New", metaRev: 6 })).list![0]).toMatchObject({ title: "New", metaRev: 6 });
  });

  it("the events that came while a read was in flight go onto its answer in order; one naming a doc it lacks asks again", () => {
    const answer = [row("d1", "One", 1, "2026-12-03T09:00:00Z")];
    const renamed = ev("doc.updated", { id: "d1", kind: "markdown", title: "One, renamed", version: 1, updatedBy: by("u1", "Avery"), updatedAt: "2026-12-03T09:00:00Z" });
    const made = ev("doc.created", { id: "d9", kind: "markdown", title: "New", version: 1, updatedBy: by("u1", "Avery"), updatedAt: "2026-12-03T12:00:00Z" });
    const chat = ev("message.created", { id: "m1" });
    expect(applyDocEvents(answer, "r1", [chat, renamed])).toEqual({ list: [{ ...answer[0], title: "One, renamed" }], reread: false });
    expect(applyDocEvents(answer, "r1", [renamed, made]).reread).toBe(true);
    expect(touchesDocList("r1", renamed)).toBe(true);
    expect(touchesDocList("r1", chat)).toBe(false);
    expect(touchesDocList("r2", renamed)).toBe(false);
  });

  // MODEL-DOCS-SPEC CAD1d: `MODEL · build 14 · 2 min ago` follows model.build with no request.
  it("a ready model.build moves a model row's latest build on; never backwards, never a row without a summary (models off)", () => {
    const models: DocSummary[] = [{ ...row("m1", "Bracket", 3, "2026-12-03T10:00:00Z"), kind: "model", model: { lang: "cadquery", latestNumber: 4, latestAt: "x" } }, { ...row("m2", "Off", 1, "2026-12-03T09:00:00Z"), kind: "model" }];
    const b = (n: number, state = "ready", docId = "m1") => ({ docId, build: { id: `b${n}`, docId, number: n, state, readyAt: `at${n}` } });
    const step = applyDocEvent(models, "r1", ev("model.build", b(5)));
    expect(step.list![0].model).toEqual({ lang: "cadquery", latestNumber: 5, latestAt: "at5" });
    expect(applyDocEvent(step.list, "r1", ev("model.build", b(3))).list).toBe(step.list);
    expect(applyDocEvent(step.list, "r1", ev("model.build", b(6, "failed"))).list).toBe(step.list);
    expect(applyDocEvent(step.list, "r1", ev("model.build", b(9, "ready", "m2"))).list).toBe(step.list);
    expect(applyDocEvent(step.list, "r1", ev("model.build", b(9), "r2")).list).toBe(step.list);
  });
});

// A room's document list under its live events (live/doc-list.ts).
import { describe, expect, it } from "vitest";
import type { DocSummary } from "@commons/shared";
import { applyDocEvent } from "./doc-list";

const by = (id: string, name: string) => ({ type: "user" as const, id, name, isAgent: false });
const row = (id: string, title: string, version: number, at: string): DocSummary => ({
  id, roomId: "r1", kind: "markdown", title, version, createdBy: by("u1", "Avery"), updatedBy: by("u1", "Avery"), updatedAt: at,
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

  it("an older version never takes back a newer one (the title still follows)", () => {
    const step = applyDocEvent(list, "r1", ev("doc.updated", { id: "d2", kind: "markdown", title: "Late title", version: 2, updatedBy: by("u2", "Blake"), updatedAt: "2026-12-03T08:00:00Z" }));
    expect(step.list!.find((d) => d.id === "d2")).toMatchObject({ version: 3, title: "Late title", updatedAt: "2026-12-03T10:00:00Z" });
  });

  it("a delete removes it; a created doc the list lacks asks for a re-read; other rooms and events change nothing", () => {
    expect(applyDocEvent(list, "r1", ev("doc.deleted", { id: "d1" })).list!.map((d) => d.id)).toEqual(["d2"]);
    expect(applyDocEvent(list, "r1", ev("doc.created", { id: "d9", title: "New", version: 1 })).reread).toBe(true);
    expect(applyDocEvent(list, "r1", ev("doc.created", { id: "d9" }, "r2"))).toEqual({ list, reread: false });
    expect(applyDocEvent(list, "r1", ev("card.created", { id: "d1" }))).toEqual({ list, reread: false });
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

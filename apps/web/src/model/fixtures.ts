// What: small builders of model views for the model page's unit tests (a ready, failed or removed build, a step, a
// timeline item), so each test says only what it is about.
// Why: the shared types are wide; a test that spells out every field hides what it checks.
// How to tell it works: the model/*.test.ts files that use it pass. What makes it stale: the shared BuildSummary or
// StepView gaining a required field (add it here once).
import type { Author, BuildSummary, LiveBuildSummary, RemovedBuildSummary, StepView, TimelineItem } from "@commons/shared";

export const ren: Author = { type: "agent", id: "a_ren", name: "Ren", isAgent: true, ownerName: "Jason" };
export const jason: Author = { type: "user", id: "u_jason", name: "Jason", isAgent: false };

export function ready(n: number, extra: Partial<LiveBuildSummary> = {}, docId = "d1"): LiveBuildSummary {
  return {
    id: `b${n}`, docId, number: n, seq: n * 10, state: "ready", by: ren, createdAt: "2026-12-03T12:00:00.000Z", readyAt: "2026-12-03T12:00:00.000Z",
    sourceState: "current", sourceVersion: 1, sourceSha256: "a".repeat(64), sourceInDoc: true, triangles: 3841,
    size: { x: 60, y: 40, z: 32 }, files: [{ format: "stl", view: true, size: 192_084, state: "ready" }], ...extra,
  };
}
export function failed(n: number, error = "ValueError: boom", docId = "d1"): LiveBuildSummary {
  return { ...ready(n, {}, docId), state: "failed", error, readyAt: undefined, triangles: undefined, size: undefined, files: [] };
}
export function removed(n: number, by: "maker" | "mod" = "mod", docId = "d1"): RemovedBuildSummary {
  return { id: `b${n}`, docId, number: n, seq: n * 10, state: "removed", by: ren, createdAt: "2026-12-03T12:00:00.000Z", removed: { by, at: "2026-12-03T12:05:00.000Z" } };
}
export function step(id: string, seq: number, text = "added the mounting holes", docId = "d1"): StepView {
  return { id, docId, seq, by: ren, text, createdAt: "2026-12-03T12:00:00.000Z" };
}
export const item = (b: BuildSummary): TimelineItem => ({ type: "build", build: b });
export const stepItem = (s: StepView): TimelineItem => ({ type: "step", step: s });

// What: the model page's timeline as a reducer (MODEL-DOCS-SPEC CAD1d "Live" and "Timeline"): the model's builds
// (oldest to newest by number) and step notes (by seq), which build is on screen, whether LIVE is on, and the build that
// "just arrived" while it was off (the `Build 15 by Ren just arrived. SHOW` bar). Pages read from GET
// /docs/:id/timeline and the room's model.build, model.build.updated, model.step and model.step.removed events go
// through the same function; selectors give the final, the latest, and the STEPS list in timeline order.
// Why: events arrive late, twice and out of order; one pure function decides, so a fast maker never moves a person's
// screen backwards or queues redraws, and scrubbing (LIVE off) is never interrupted, only told.
// Rules: a build is immutable once ready or failed, so a second model.build for a known id changes nothing (only
// model.build.updated changes keep, label or removal); a removed build never comes back; an `uploading` build is never
// shown; with LIVE on the newest build by number is on screen (a late older build doesn't take it); with LIVE off the
// screen stays and the newest arrival is named in the bar; SHOW (LIVE on) jumps to the newest.
// How to tell it works: model/timeline.test.ts. What makes it stale: CAD2 (model.claim), CAD5 (pins), paging past
// MODEL_TIMELINE_PAGES (the page reads at most that many pages; a model with more builds shows the newest ones).
import type { BuildSummary, LiveBuildSummary, ModelBuildEvent, ModelStepEvent, ModelStepRemovedEvent, StepView, TimelineItem } from "@commons/shared";

export interface TimelineState {
  docId: string;
  /** Oldest to newest by number; never `uploading`. */
  builds: BuildSummary[];
  /** Oldest to newest by seq. */
  steps: StepView[];
  /** The build on screen (absent while there are no builds). */
  shownId?: string;
  live: boolean;
  /** The newest build that arrived while LIVE was off (the bar), if any. */
  arrivedId?: string;
}

export type TimelineAction =
  | { type: "loaded"; items: TimelineItem[] }
  | { type: "event"; event: string; data: unknown }
  /** Scrubbing: a build is put on screen by the person, which turns LIVE off. */
  | { type: "show"; id: string }
  /** LIVE on (SHOW, or the LIVE button): the newest on screen; LIVE off keeps the screen. */
  | { type: "live"; on: boolean };

export const emptyTimeline = (docId: string): TimelineState => ({ docId, builds: [], steps: [], live: true });

const byNumber = (a: BuildSummary, b: BuildSummary) => a.number - b.number;
const bySeq = (a: StepView, b: StepView) => a.seq - b.seq;

export const newestBuild = (s: TimelineState): BuildSummary | undefined => s.builds[s.builds.length - 1];
export const shownBuild = (s: TimelineState): BuildSummary | undefined => s.builds.find((b) => b.id === s.shownId);
export const shownIndex = (s: TimelineState): number => s.builds.findIndex((b) => b.id === s.shownId);
/** The newest kept build that isn't removed: the final. */
export const finalBuild = (s: TimelineState): LiveBuildSummary | undefined =>
  [...s.builds].reverse().find((b): b is LiveBuildSummary => b.state !== "removed" && !!b.kept);
/** The newest ready build. */
export const latestReady = (s: TimelineState): LiveBuildSummary | undefined =>
  [...s.builds].reverse().find((b): b is LiveBuildSummary => b.state === "ready");

export type TimelineEntry = { type: "build"; seq: number; build: BuildSummary } | { type: "step"; seq: number; step: StepView };
/** Builds and steps together in timeline order (oldest first). */
export function entries(s: TimelineState): TimelineEntry[] {
  const all: TimelineEntry[] = [
    ...s.builds.map((build) => ({ type: "build" as const, seq: build.seq, build })),
    ...s.steps.map((step) => ({ type: "step" as const, seq: step.seq, step })),
  ];
  return all.sort((a, b) => a.seq - b.seq);
}

function followLive(s: TimelineState): TimelineState {
  const newest = newestBuild(s);
  return newest && s.shownId !== newest.id ? { ...s, shownId: newest.id } : s;
}

function putBuild(s: TimelineState, b: BuildSummary): TimelineState {
  const at = s.builds.findIndex((x) => x.id === b.id);
  const builds = at < 0 ? [...s.builds, b].sort(byNumber) : s.builds.map((x, i) => (i === at ? b : x));
  return { ...s, builds };
}

function arrive(s: TimelineState, id: string): TimelineState {
  if (s.live) return followLive(s);
  const newest = newestBuild(s);
  if (!s.shownId) return { ...s, shownId: id };
  return newest?.id === id && s.shownId !== id ? { ...s, arrivedId: id } : s;
}

export function timelineReducer(s: TimelineState, a: TimelineAction): TimelineState {
  switch (a.type) {
    case "loaded": {
      let next = s;
      for (const it of a.items) {
        if (it.type === "build") {
          if (it.build.docId !== s.docId || it.build.state === "uploading") continue;
          const had = next.builds.find((x) => x.id === it.build.id);
          if (had?.state === "removed" && it.build.state !== "removed") continue; // a removal seen live stays
          next = putBuild(next, it.build);
        } else if (it.step.docId === s.docId && !next.steps.some((x) => x.id === it.step.id)) {
          next = { ...next, steps: [...next.steps, it.step].sort(bySeq) };
        }
      }
      if (next.live || !next.shownId || !next.builds.some((b) => b.id === next.shownId)) next = followLive(next);
      return next;
    }
    case "event": {
      if (a.event === "model.build" || a.event === "model.build.updated") {
        const d = a.data as ModelBuildEvent | undefined;
        const b = d?.build;
        if (!d || d.docId !== s.docId || !b || b.docId !== s.docId || b.state === "uploading") return s;
        const had = s.builds.find((x) => x.id === b.id);
        if (had?.state === "removed") return s; // removal is final
        if (a.event === "model.build") {
          if (had) return s; // a ready or failed build never changes: a repeat (or a late copy) is nothing new
          return arrive(putBuild(s, b), b.id);
        }
        if (had && JSON.stringify(had) === JSON.stringify(b)) return s;
        const next = putBuild(s, b);
        if (b.state === "removed" && next.arrivedId === b.id) return { ...next, arrivedId: undefined };
        return had ? next : arrive(next, b.id);
      }
      if (a.event === "model.step") {
        const d = a.data as ModelStepEvent | undefined;
        if (!d || d.docId !== s.docId || !d.step || s.steps.some((x) => x.id === d.step.id)) return s;
        return { ...s, steps: [...s.steps, d.step].sort(bySeq) };
      }
      if (a.event === "model.step.removed") {
        const d = a.data as ModelStepRemovedEvent | undefined;
        if (!d || d.docId !== s.docId || !s.steps.some((x) => x.id === d.stepId)) return s;
        return { ...s, steps: s.steps.filter((x) => x.id !== d.stepId) };
      }
      return s;
    }
    case "show": {
      if (!s.builds.some((b) => b.id === a.id)) return s;
      const arrivedId = s.arrivedId === a.id ? undefined : s.arrivedId;
      if (s.shownId === a.id && !s.live && arrivedId === s.arrivedId) return s;
      return { ...s, shownId: a.id, live: false, arrivedId };
    }
    case "live": {
      if (!a.on) return s.live ? { ...s, live: false } : s;
      return followLive({ ...s, live: true, arrivedId: undefined });
    }
  }
}

/** The build ids whose files a removal event takes away (the page drops them from its byte cache at once). */
export function removedBy(event: string, data: unknown): string | undefined {
  if (event !== "model.build.updated") return undefined;
  const b = (data as ModelBuildEvent | undefined)?.build;
  return b && b.state === "removed" ? b.id : undefined;
}

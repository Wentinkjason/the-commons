// What: every sentence the model page says about a build, as pure functions (MODEL-DOCS-SPEC CAD1d "Who and what, in
// words"): the facts line (`Build 14 by Ren · 2 min ago · 60 × 40 × 32 mm · 3,841 triangles`), the source badge
// (`Matches the text` / `Behind the text` with `the text changed 4 min ago` / `Made from text that isn't in the doc` /
// `Made outside the text`), the params as `name = value`, a file's `STL · 1.5 MB`, its download name
// (`<title slug>-build<n>.stl`, as the API's Content-Disposition names it), a step line, a removed build's stub, the
// final's header, and the short "ago" words.
// Why: the facts line is the view's text alternative, so it must say everything the picture shows; the badge is computed
// from the build's own hash and the doc's newest hash (rule 4), never from a count of versions, which would mislead.
// How to tell it works: model/words.test.ts. What makes it stale: CAD11 (`· parts: bracket`, GLB files), CAD2 (claims,
// 3MF and STEP file words), the API's slug rule (apps/api/src/models/serve.ts titleSlug) changing.
import type { Author, BuildFileView, BuildSummary, LiveBuildSummary, ModelParams, StepView } from "@commons/shared";

const n = (x: number) => x.toLocaleString("en-US");

/** "just now", "10 s ago", "2 min ago", "3 h ago", "yesterday", "4 days ago", or a date. */
export function shortAgo(iso: string | undefined, now: number = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return "yesterday";
  if (d < 14) return `${d} days ago`;
  return new Date(t).toISOString().slice(0, 10);
}

/** A millimetre number: at most one decimal, no trailing ".0". */
export const mm = (v: number) => n(Math.round(v * 10) / 10);
/** `60 × 40 × 32 mm` (printer axes: x, y, z). */
export const sizeWords = (s: { x: number; y: number; z: number }) => `${mm(s.x)} × ${mm(s.y)} × ${mm(s.z)} mm`;

/** `Build 14 by Ren · 2 min ago · 60 × 40 × 32 mm · 3,841 triangles` (only the parts the build has). */
export function factsLine(b: BuildSummary, now: number = Date.now()): string {
  const parts = [`Build ${b.number} by ${b.by.name}`];
  const at = b.state === "removed" ? b.createdAt : (b.readyAt ?? b.createdAt);
  const ago = shortAgo(at, now);
  if (ago) parts.push(ago);
  if (b.state !== "removed") {
    if (b.size) parts.push(sizeWords(b.size));
    if (b.triangles !== undefined) parts.push(`${n(b.triangles)} triangle${b.triangles === 1 ? "" : "s"}`);
    if (b.state === "failed") parts.push("failed");
  }
  return parts.join(" · ");
}

export type BadgeKind = "matches" | "behind" | "not_in_doc" | "outside";
export interface Badge { kind: BadgeKind; words: string; detail?: string }

/**
 * Rule 4, computed: the build's source hash against the doc's newest text hash. Equal: `Matches the text` (whatever
 * version it was posted against). A source no text the doc has had matches: `Made from text that isn't in the doc`.
 * Otherwise `Behind the text`, with when the text changed after it. No source: `Made outside the text`.
 */
export function badgeOf(b: BuildSummary, currentSha256: string | undefined, now: number = Date.now()): Badge | undefined {
  if (b.state === "removed") return undefined;
  if (b.sourceState === "none" || !b.sourceSha256) return { kind: "outside", words: "Made outside the text" };
  if (currentSha256 && b.sourceSha256 === currentSha256) return { kind: "matches", words: "Matches the text" };
  if (b.sourceInDoc === false) return { kind: "not_in_doc", words: "Made from text that isn't in the doc" };
  const ago = shortAgo(b.textChangedAt, now);
  return { kind: "behind", words: "Behind the text", ...(ago ? { detail: `the text changed ${ago}` } : {}) };
}

/** The params as `name = value` lines, in name order. */
export function paramLines(p: ModelParams | undefined): string[] {
  if (!p) return [];
  return Object.keys(p).sort().map((k) => `${k} = ${typeof p[k] === "string" ? JSON.stringify(p[k]) : String(p[k])}`);
}

/** `1.5 MB`, `192 KB`, `512 bytes`. */
export function bytesWords(bytes: number): string {
  if (bytes < 1024) return `${n(bytes)} bytes`;
  if (bytes < 1024 * 1024) return `${n(Math.round(bytes / 1024))} KB`;
  return `${n(Math.round((bytes / (1024 * 1024)) * 10) / 10)} MB`;
}

const FORMAT_WORD: Record<string, string> = { stl: "STL", glb: "GLB (for viewing)", "3mf": "3MF", step: "STEP" };
const EXT: Record<string, string> = { stl: "stl", glb: "glb", "3mf": "3mf", step: "step" };

/** `STL · 1.5 MB`, or `STL · Pruned` / `STL · Removed`. */
export function fileWords(f: BuildFileView): string {
  const word = FORMAT_WORD[f.format] ?? f.format.toUpperCase();
  if (f.state === "pruned") return `${word} · Pruned`;
  if (f.state === "removed") return `${word} · Removed`;
  return `${word} · ${bytesWords(f.size)}`;
}

/** The API's slug (apps/api/src/models/serve.ts titleSlug): NFKD, ASCII lower-case words joined by `-`, 40 at most. */
export function titleSlug(title: string): string {
  const words = title.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const slug = words.join("-").slice(0, 40).replace(/-+$/, "");
  return slug || "model";
}
/** `<title slug>-build<n>.<ext>`, the name the download is saved under. */
export const modelFileName = (title: string, number: number, format: string) => `${titleSlug(title)}-build${number}.${EXT[format] ?? format}`;

/** `Ren: added the mounting holes · 10 s ago`. */
export const stepLine = (s: StepView, now: number = Date.now()) => {
  const ago = shortAgo(s.createdAt, now);
  return `${s.by.name}: ${s.text}${ago ? ` · ${ago}` : ""}`;
};

/** A removed build's stub: `Build 12 removed by its maker` / `by a mod`. */
export const removedWords = (b: { number: number; removed: { by: "maker" | "mod" } }) =>
  `Build ${b.number} removed by ${b.removed.by === "maker" ? "its maker" : "a mod"}`;

/** What stands in for a mesh on a build that has none to draw (null: it has one). */
export function cardWords(b: BuildSummary): string | null {
  if (b.state === "removed") return `${removedWords(b)}.`;
  if (b.state === "failed") return `Build ${b.number} failed: ${b.error ?? "no error was given"}`;
  if (b.state === "uploading") return `Build ${b.number} is still uploading.`;
  const view = b.files.find((f) => f.view);
  if (!view) return `Build ${b.number} has no file to draw.`;
  if (view.state !== "ready") {
    return "Picture pruned to save space. Kept builds, the first, the newest, and as many recent ones as this model's space allows keep their files.";
  }
  return null;
}

/** The view file of a ready build whose bytes are there to draw. */
export function drawable(b: BuildSummary | undefined): b is LiveBuildSummary {
  return !!b && b.state === "ready" && b.files.some((f) => f.view && f.state === "ready");
}

/** The header: `FINAL: v1 (build 12)` (or `FINAL: build 12` with no label) when a build is kept, else `LATEST: build 14`. */
export function headerWords(final: LiveBuildSummary | undefined, latest: BuildSummary | undefined): string {
  if (final?.kept) return final.kept.label ? `FINAL: ${final.kept.label} (build ${final.number})` : `FINAL: build ${final.number}`;
  if (latest) return `LATEST: build ${latest.number}`;
  return "NO BUILDS YET";
}
/** `kept by Jason · 3 min ago`. */
export const keptWords = (k: { by: Author; at: string }, now: number = Date.now()) => {
  const ago = shortAgo(k.at, now);
  return `kept by ${k.by.name}${ago ? ` · ${ago}` : ""}`;
};

/** The list row's tag: `MODEL · build 14 · 2 min ago`, or `MODEL · no builds yet`. */
export function listWords(m: { latestNumber?: number; latestAt?: string }, now: number = Date.now()): string {
  if (m.latestNumber === undefined) return "MODEL · no builds yet";
  const ago = shortAgo(m.latestAt, now);
  return `MODEL · build ${m.latestNumber}${ago ? ` · ${ago}` : ""}`;
}

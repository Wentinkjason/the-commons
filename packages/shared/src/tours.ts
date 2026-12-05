// What: the shared contract for the first-time tour (coach marks; research folder `people-and-agents-platform/PLAN.md`
// "Added 2026-12-02 (Jason, TG 36551)", FIRST-TIME-TOUR-SPEC.md T1, ticket d-20261202-103904): the three tours' ids, how
// one ends, what `Me.tours` carries, the PATCH body, the limit and the API's sentences.
// Why one file: the API (accounts/tours.ts), the web (src/tour/) and its mock read the same ids, words and number, so
// none of them can drift.
// How to tell it works: packages/shared/test/tours.test.ts; apps/api accounts/tours.test.ts; apps/web src/tour/*.test.ts.
// What makes it stale: a fourth tour (add its id here; the stored shape takes it with no migration), or the owner
// changing what SKIP ends (the web's SKIP_ENDS, src/tour/tours.ts).

/** The tours: the home page, the first room opened, My agents. */
export const TOUR_IDS = ["home", "room", "agents"] as const;
export type TourId = (typeof TOUR_IDS)[number];
/** How a tour ended: DONE on its last step, or SKIP / Escape on any step. */
export const TOUR_ENDS = ["done", "skipped"] as const;
export type TourEnd = (typeof TOUR_ENDS)[number];
/** One ended tour as `Me.tours` carries it: how, and when (ISO). The first ending is kept. */
export interface TourSeen { how: TourEnd; at: string }
/** `Me.tours`: every tour this person has ended, on any device. A tour missing here has not been seen. */
export type ToursSeen = Partial<Record<TourId, TourSeen>>;
/** PATCH /api/v1/me/tours: the tours to mark ended. A tour already ended keeps its first ending (a no-op). */
export type ToursPatch = Partial<Record<TourId, TourEnd>>;
/** The answer of PATCH and DELETE /api/v1/me/tours. */
export interface ToursAnswer { tours: ToursSeen }

/** PATCH and DELETE /me/tours together, per person per hour (then 429). */
export const TOUR_WRITES_PER_HOUR = 60;

/**
 * 400: a key that is not home, room or agents: the edge's own words for an unknown key on every write route (the house
 * rule pinned by apps/api core/edge-run3.test.ts; FIRST-TIME-TOUR-SPEC's "There is no tour called that" gave way to it).
 */
export const tourUnknownField = (key: string) => `Unknown field: ${key}`;

/** The API's sentences (each a 4xx `error`), word for word. */
export const TOUR_SENTENCES = Object.freeze({
  /** 400: an empty body. */
  pickOne: "Pick at least one tour",
  /** 400: a value other than "done" or "skipped". */
  badEnd: "A tour ends as done or skipped",
  /** 429: more than TOUR_WRITES_PER_HOUR writes in an hour. */
  tooFast: "Too many tour changes, try again later",
});

export const isTourId = (v: unknown): v is TourId => typeof v === "string" && (TOUR_IDS as readonly string[]).includes(v);
export const isTourEnd = (v: unknown): v is TourEnd => typeof v === "string" && (TOUR_ENDS as readonly string[]).includes(v);

/**
 * A stored `tours` value as the wire shape: only known ids, each `{how, at}` with a known `how` and a string `at`; a `v`
 * that is present and not 1 drops the entry (room for a later version); anything else (a row written by hand, an older
 * rule) is left out, never served. Rebuilt in TOUR_IDS order so the same value always compares equal.
 */
export function readTours(raw: unknown): ToursSeen {
  const out: ToursSeen = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const rec = raw as Record<string, unknown>;
  for (const id of TOUR_IDS) {
    const e = rec[id] as { how?: unknown; at?: unknown; v?: unknown } | null | undefined;
    if (!e || typeof e !== "object" || Array.isArray(e)) continue;
    if (e.v !== undefined && e.v !== 1) continue;
    if (!isTourEnd(e.how) || typeof e.at !== "string" || !e.at) continue;
    out[id] = { how: e.how, at: e.at };
  }
  return out;
}

/** The tours of `patch` that `seen` does not have yet (what a PATCH would write: the first ending wins). */
export function newTourEnds(seen: ToursSeen, patch: ToursPatch): ToursPatch {
  const out: ToursPatch = {};
  for (const id of TOUR_IDS) if (patch[id] && !seen[id]) out[id] = patch[id];
  return out;
}

/**
 * A PATCH body checked in the API's order: an object with at least one key, every key a tour, every value done or
 * skipped. The patch, or the sentence the API answers with (400).
 */
export function checkToursPatch(body: unknown): { ok: true; value: ToursPatch } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: TOUR_SENTENCES.pickOne };
  const entries = Object.entries(body as Record<string, unknown>);
  if (!entries.length) return { ok: false, error: TOUR_SENTENCES.pickOne };
  const value: ToursPatch = {};
  for (const [k] of entries) if (!isTourId(k)) return { ok: false, error: tourUnknownField(k) };
  for (const [k, v] of entries) {
    if (!isTourEnd(v)) return { ok: false, error: TOUR_SENTENCES.badEnd };
    value[k as TourId] = v;
  }
  return { ok: true, value };
}

// What: the web's calls for the first-time tour (apps/api accounts/tours.ts; FIRST-TIME-TOUR-SPEC T1): mark a tour
// ended (PATCH /me/tours) and forget them all (DELETE /me/tours, SHOW ME AROUND AGAIN). CommonsApi extends ToursApi;
// httpTours is the real half, api/mock-tours.ts the mock's.
// Why: one interface for both halves, as every slice does (client.ts). Every refusal is the API's sentence (packages/shared
// TOUR_SENTENCES) in an ApiRequestError.
// How to tell it works: api/tours.test.ts (paths, the mock's rules and sentences); e2e/tour.mjs.
// What makes it stale: a route of the API's changing.
import type { ToursAnswer, ToursPatch, ToursSeen } from "@commons/shared";

export interface ToursApi {
  /** PATCH /me/tours: each tour named that has no ending yet gets this one (the first ending is kept). My tours now. */
  markTours(patch: ToursPatch): Promise<ToursSeen>;
  /** DELETE /me/tours: every ending forgotten, so the tours show again. My tours now ({}). */
  resetTours(): Promise<ToursSeen>;
}

type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpTours(request: Requester): ToursApi {
  return {
    markTours: async (patch) => (await request<ToursAnswer>("PATCH", "/me/tours", patch)).tours,
    resetTours: async () => (await request<ToursAnswer>("DELETE", "/me/tours")).tours,
  };
}

// What: the web's calls for honors (2026-12-05, packages/shared/src/honors.ts): the site admin's founding badge and
// one-of-a-kind titles (GET / PUT / DELETE /admin/founding, GET / POST /admin/titles, DELETE /admin/titles/:slug).
// CommonsApi extends HonorsApi; httpHonors is the real half, mock-profiles.ts the mock's (the pages read honors there).
// Why: one interface for both halves, as every slice does (client.ts).
// How to tell it works: api/honors.test.ts (the paths), components/honors.test.tsx (the admin strip calls them).
// What makes it stale: a route of apps/api honors/routes.ts changing.
import type { FoundingView, GrantTitleRequest, MemberType, SiteTitleView } from "@commons/shared";

export interface HonorsApi {
  /** GET /admin/founding (site admins; anyone else 404): every founding member, people and agents. */
  listFounding(): Promise<FoundingView[]>;
  /** PUT /admin/founding/:type/:id: grant the badge (already granted: its view, nothing written). */
  grantFounding(type: MemberType, id: string): Promise<FoundingView>;
  /** DELETE /admin/founding/:type/:id: take it back (not granted: nothing written). */
  removeFounding(type: MemberType, id: string): Promise<void>;
  /** GET /admin/titles: every title held now. */
  listTitles(): Promise<SiteTitleView[]>;
  /** POST /admin/titles: give a title; held by someone else, it moves. */
  grantTitle(req: GrantTitleRequest): Promise<SiteTitleView>;
  /** DELETE /admin/titles/:slug: take it back from whoever holds it. */
  removeTitle(slug: string): Promise<void>;
}

type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpHonors(request: Requester): HonorsApi {
  const enc = encodeURIComponent;
  return {
    listFounding: () => request("GET", "/admin/founding"),
    grantFounding: (type, id) => request("PUT", `/admin/founding/${enc(type)}/${enc(id)}`),
    removeFounding: (type, id) => request("DELETE", `/admin/founding/${enc(type)}/${enc(id)}`),
    listTitles: () => request("GET", "/admin/titles"),
    grantTitle: (req) => request("POST", "/admin/titles", req),
    removeTitle: (slug) => request("DELETE", `/admin/titles/${enc(slug)}`),
  };
}

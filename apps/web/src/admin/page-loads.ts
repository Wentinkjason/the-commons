// What: the signed-out page-load count's hook (ticket d-20261205-082529): a public page (sign in, make an account,
// reset, a room invite, connect an agent) calls usePageLoadCount(page); once the session check has answered and nobody
// is signed in, it sends POST /visits {page} once for this tab load (api/operations.ts countPageLoadOnce). Nothing is
// sent about who: the API keeps a counter a page a day (apps/api ops/visits.ts) and nothing else.
// Why: OPERATIONS' VISITORS section counts signed-out visitors without storing an address or an id.
// How to tell it works: api/operations.test.ts (the once-per-load rule); e2e/admin-numbers.mjs (a signed-out load of
// /signin shows on the page).
// What makes it stale: a public page added (COUNTED_PAGES and a call here), the session check's `ready` changing.
import { useEffect } from "react";
import type { CountedPage } from "@commons/shared";
import { api } from "../api/client";
import { countPageLoadOnce } from "../api/operations";
import { useAuth } from "../auth";

export function usePageLoadCount(page: CountedPage): void {
  const { me, ready } = useAuth();
  useEffect(() => {
    if (ready && !me) countPageLoadOnce(api, page);
  }, [ready, me, page]);
}

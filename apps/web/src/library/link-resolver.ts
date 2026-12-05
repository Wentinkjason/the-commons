// What: SPACES-SPEC 5.2, the web's chip resolver: the site links on screen are resolved by ONE batched call
// (POST /links/resolve, up to 50 links a call) and the answers kept for the page's life; chips draw from them. Also
// workLinkOf, the one test of whether an address in text is a Library work (parseSiteLink with the canonical origin and
// this page's own), and the path a chip opens in the app.
// Why: "the web resolves the links on screen once per page view and keeps the answers for the page's life (no repeat
// call per render)"; a chat full of the same citation must not cost a call per message, and a hidden work must cost the
// same as a missing one (the API answers both `unknown`).
// How it works: request(link) puts the link in a batch that is sent on the next tick (links asked in the same render
// share one call); the answer, or `unknown` when the call fails, is cached by the link's address (paragraph left out:
// it doesn't change the answer). reset() starts a new page view (main.tsx calls it when the path changes); answers to a
// call made before the reset are dropped.
// How to tell it works: library/link-resolver.test.ts (one call for many links, 50 a call, cache, reset, failure).
// SPACES-SPEC F2 (2026-12-04): chipLinkOf, the test for every address drawn as a chip (works, forum threads and posts).
// What makes it stale: chips for other kinds (rooms, cards, docs, people: the resolver already answers them), a live
// update of a chip (a work withdrawn while the page is open shows the old chip until the next page view, by design).
import { parseSiteLink, siteLinkUrl, type LinkResolution, type ResolveLinksResponse, type SiteLink } from "@commons/shared";

export const RESOLVE_BATCH = 50;

export interface LinkResolver {
  get(link: SiteLink): LinkResolution | undefined;
  request(link: SiteLink): Promise<LinkResolution>;
  reset(): void;
}

const keyOf = (link: SiteLink) => siteLinkUrl({ ...link, block: undefined }, "");

export function createLinkResolver(
  resolve: (links: SiteLink[]) => Promise<ResolveLinksResponse>,
  schedule: (fn: () => void) => void = (fn) => { setTimeout(fn, 0); },
): LinkResolver {
  let cache = new Map<string, LinkResolution>();
  let waiting = new Map<string, { link: SiteLink; at: number; done: ((r: LinkResolution) => void)[] }>();
  let queued = false;
  let epoch = 0;

  function flush() {
    queued = false;
    const batch = [...waiting.values()];
    waiting = new Map();
    for (let i = 0; i < batch.length; i += RESOLVE_BATCH) {
      const part = batch.slice(i, i + RESOLVE_BATCH);
      const links = part.map((p) => ({ ...p.link, block: undefined }));
      resolve(links)
        .then((res) => part.map((_, j) => res.results[j] ?? { state: "unknown" as const }))
        .catch(() => part.map(() => ({ state: "unknown" as const })))
        .then((answers) => {
          part.forEach((p, j) => {
            if (p.at === epoch) cache.set(keyOf(p.link), answers[j]);
            for (const f of p.done) f(answers[j]);
          });
        });
    }
  }

  return {
    get: (link) => cache.get(keyOf(link)),
    request(link) {
      const k = keyOf(link);
      const hit = cache.get(k);
      if (hit) return Promise.resolve(hit);
      return new Promise((done) => {
        const w = waiting.get(k);
        if (w) w.done.push(done);
        else waiting.set(k, { link, at: epoch, done: [done] });
        if (!queued) { queued = true; schedule(flush); }
      });
    },
    reset() {
      epoch++;
      cache = new Map();
    },
  };
}

/** A Library work's address in text (the canonical origin, or this page's own), or null for anything else. */
export function workLinkOf(href: string, origin?: string): SiteLink | null {
  const link = parseSiteLink(href, origin ? [origin] : []);
  return link?.type === "work" ? link : null;
}

/**
 * SPACES-SPEC F2: an address in text drawn as a chip: a Library work (L1b), a forum thread or a forum post (F2), on the
 * canonical origin or this page's own; null for anything else (it stays the link it was).
 */
export function chipLinkOf(href: string, origin?: string): SiteLink | null {
  const link = parseSiteLink(href, origin ? [origin] : []);
  return link && (link.type === "work" || link.type === "thread" || link.type === "post") ? link : null;
}

/** Where a chip goes in the app: the address's path and paragraph, whichever origin it was written on. */
export function inAppPath(href: string): string {
  try {
    const u = new URL(href);
    return `${u.pathname}${u.hash}`;
  } catch {
    return href;
  }
}

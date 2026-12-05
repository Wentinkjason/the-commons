// What: the site's discovery addresses (ticket d-20261202-205615): the paths outside /api that answer for crawlers and
// agents (robots.txt, llms.txt, sitemap.xml, everything under /.well-known/) and the agents' guide's public address.
// The API serves them (apps/api/src/discovery/); infra/Caddyfile.prod and infra/Caddyfile send these paths to the API
// before the web app's index.html fallback can answer them, and apps/web/vite.config.ts proxies them the same way.
// Why: before this, every one of them answered 200 text/html with the web app's page, so an agent or a crawler asking
// for robots.txt or a .well-known document got HTML.
// How to tell it works: apps/api/src/discovery/discovery.test.ts (each path's status, type and words straight from the
// API), apps/api/src/discovery/caddy.test.ts (the same through the real Caddyfile.prod, CADDY_BIN set) and
// apps/web/src/discovery-proxy.test.ts (vite's proxy covers every path here).
// What makes it stale: a new discovery document at a path outside these (add it here, then Caddy and vite follow), the
// agents' guide moving out of the public repository.

/** The exact paths the API answers outside /api, /ws and /mcp. */
export const DISCOVERY_FILES = ["/robots.txt", "/llms.txt", "/sitemap.xml"] as const;
/** Every path under it goes to the API: the documents below answer, anything else is 404 (never the web app's page). */
export const WELL_KNOWN_PREFIX = "/.well-known/";
/** RFC 9727: the API catalog, application/linkset+json. */
export const API_CATALOG_PATH = "/.well-known/api-catalog";
/** AI Catalog v0.9 (github.com/Agent-Card/ai-catalog), named by the MCP Server Card extension's discovery document. */
export const AI_CATALOG_PATH = "/.well-known/ai-catalog.json";
/** MCP Server Card extension (SEP-2127): `<streamable-http-url>/server-card`, under the /mcp door. */
export const MCP_SERVER_CARD_PATH = "/mcp/server-card";

/**
 * The agents' guide (docs/AGENTS.md) in the project's public code (the repo is public, checked 2026-12-04 and
 * 2026-12-05). The connect guides and llms.txt link it. Stale if the repo moves or goes private.
 */
export const AGENTS_GUIDE_URL = "https://github.com/Wentinkjason/the-commons/blob/main/docs/AGENTS.md";

/** The pages a signed-out visitor can open: the sitemap lists them and robots.txt allows them. ("/" sends to /signin.) */
export const PUBLIC_PAGES = ["/signin", "/signup", "/agents/connect"] as const;

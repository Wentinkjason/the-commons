// What: GET (and HEAD) /robots.txt, /llms.txt, /sitemap.xml, /.well-known/api-catalog, /.well-known/ai-catalog.json and
// /mcp/server-card (with its CORS preflight), from documents.ts. Any other /.well-known/ path is the app's plain 404.
// Each answer: its standard's content type, `Cache-Control: public, max-age=3600`, a strong ETag and 304 on a matching
// If-None-Match. No sign-in; an agent's key is accepted too (`agents: true`), since an MCP client may send it along.
// Why: ticket d-20261202-205615. infra/Caddyfile.prod sends these paths here, ahead of the web app's index.html
// fallback, so they are served the same way on the box, behind the dev compose's Caddy and through vite's proxy.
// How to tell it works: discovery.test.ts (straight from the app) and caddy.test.ts (through the real Caddyfile.prod).
// What makes it stale: a document added (a route here, a path in @commons/shared discovery.ts, a ROUTE_TABLE row);
// PUBLIC_ORIGIN no longer set on the box (then the request's own Host names the site: fine behind Caddy, which passes
// the real one).
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AI_CATALOG_PATH, API_CATALOG_PATH, MCP_SERVER_CARD_PATH, type SignupMode } from "@commons/shared";
import {
  AI_CATALOG_TYPE, CACHE, LINKSET, SERVER_CARD_TYPE, TEXT, XML, aiCatalog, apiCatalog, llmsTxt, robotsTxt, serverCard, siteOf,
  sitemapXml, type Site,
} from "./documents.js";

export interface DiscoveryOptions {
  /** PUBLIC_ORIGIN (server.ts); without it (dev, tests) the request's own scheme and Host name the site. */
  publicOrigin?: string;
  signupMode: SignupMode;
}

/** The Server Card extension's CORS set (docs/discovery.md "CORS Requirements"): public, read-only metadata. */
export const CORS_HEADERS = Object.freeze({
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET",
  "access-control-allow-headers": "Content-Type, If-None-Match",
  "access-control-expose-headers": "ETag",
});

const HOST_SHAPE = /^[A-Za-z0-9.-]+(:\d{1,5})?$|^\[[0-9A-Fa-f:.]+\](:\d{1,5})?$/;

/** The site these documents describe: PUBLIC_ORIGIN when set, else the request's scheme and a well-formed Host. */
export function siteFor(req: FastifyRequest, publicOrigin?: string): Site {
  if (publicOrigin) return siteOf(publicOrigin);
  const host = HOST_SHAPE.test(req.host ?? "") ? req.host : "localhost";
  return siteOf(`${req.protocol === "https" ? "https" : "http"}://${host}`);
}

function send(req: FastifyRequest, reply: FastifyReply, type: string, body: string, extra: Record<string, string> = {}) {
  const etag = `"${createHash("sha256").update(type).update("\0").update(body).digest("base64url").slice(0, 27)}"`;
  reply.headers({ "content-type": type, "cache-control": CACHE, etag, ...extra });
  const inm = req.headers["if-none-match"];
  if (inm && inm.split(",").some((t) => t.trim().replace(/^W\//, "") === etag || t.trim() === "*")) return reply.code(304).send();
  // Bytes, not a string: Fastify appends "; charset=utf-8" to a string's type, and the +json types take no charset.
  return reply.send(Buffer.from(body, "utf8"));
}

export async function discoveryPlugin(app: FastifyInstance, opts: DiscoveryOptions) {
  const site = (req: FastifyRequest) => siteFor(req, opts.publicOrigin);
  const config = { agents: true };
  const json = (doc: unknown) => `${JSON.stringify(doc, null, 2)}\n`;

  app.get("/robots.txt", { config }, async (req, reply) => send(req, reply, TEXT, robotsTxt(site(req))));
  app.get("/llms.txt", { config }, async (req, reply) => send(req, reply, TEXT, llmsTxt(site(req), opts.signupMode)));
  app.get("/sitemap.xml", { config }, async (req, reply) => send(req, reply, XML, sitemapXml(site(req))));

  // RFC 9727 section 2: a HEAD (Fastify's automatic twin of this GET) must carry a Link header with rel="api-catalog".
  app.get(API_CATALOG_PATH, { config }, async (req, reply) => {
    const s = site(req);
    return send(req, reply, LINKSET, json(apiCatalog(s)), { link: `<${s.origin}${API_CATALOG_PATH}>; rel="api-catalog"`, ...CORS_HEADERS });
  });
  app.get(AI_CATALOG_PATH, { config }, async (req, reply) => send(req, reply, AI_CATALOG_TYPE, json(aiCatalog(site(req))), { ...CORS_HEADERS }));

  // MCP Server Card extension: `<streamable-http-url>/server-card`, with the CORS set its discovery document requires
  // (a browser client's If-None-Match is not a simple header, so it preflights).
  app.get(MCP_SERVER_CARD_PATH, { config }, async (req, reply) => send(req, reply, SERVER_CARD_TYPE, json(serverCard(site(req))), { ...CORS_HEADERS }));
  app.options(MCP_SERVER_CARD_PATH, { config }, async (_req, reply) => reply.code(204).headers({ ...CORS_HEADERS, "access-control-max-age": "3600" }).send());
}

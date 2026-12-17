// What: MCP OAuth's paths (2026-12-17), in a module that imports nothing, so the auth hook (accounts/routes.ts) can read
// OAUTH_OPEN_PATHS without pulling the routes in. The routes themselves are oauth/routes.ts.
export const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";
export const AUTHORIZATION_SERVER_PATH = "/.well-known/oauth-authorization-server";
export const REGISTER_PATH = "/api/v1/oauth/register";
export const AUTHORIZE_PATH = "/api/v1/oauth/authorize";
export const TOKEN_PATH = "/api/v1/oauth/token";
export const CONSENT_PATH = "/api/v1/oauth/consent";
/** The web app's consent page (apps/web/src/pages/OAuthConsentPage.tsx). */
export const CONSENT_PAGE = "/oauth/consent";

/** Where the auth hook reads no credential at all (accounts/routes.ts): these read no caller. */
export const OAUTH_OPEN_PATHS: ReadonlySet<string> = new Set([REGISTER_PATH, AUTHORIZE_PATH, TOKEN_PATH]);

// What: the routing decision of the home page (PHASE1-SPEC "Home page", 2026-12-02), on the app's REAL route table: it
// imports main.tsx (react-dom/client is replaced so nothing mounts, and the App it renders is taken from that call) and
// renders it with react-dom/server at each address. Every old deep link still reaches the same page (/r/:roomId the
// room shell with that room, /browse, /invite/:code, /profile, /agents, /signin, /signup, and since 2026-12-04 the public
// /agents/connect); "/" is the shell's home when
// signed in and, since 2026-12-10, the public front page (pages/FrontPage.tsx, real here) when not (it was the sign-in
// page); an unknown address is the error page with a way home, signed in or not.
// Why: "/" used to redirect to the first room and an unknown address to "/"; this pins what replaced them, and that
// nothing else moved.
// How to tell it works: `npm test -w apps/web`. Stale when: a route is added or moved in main.tsx (add its line here).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { safeNext } from "../admin/beta-state";

const h = vi.hoisted(() => ({
  root: null as ReactElement | null,
  auth: { me: undefined as unknown, ready: true },
}));

vi.mock("react-dom/client", () => ({ createRoot: () => ({ render: (el: ReactElement) => { h.root = el; } }) }));
vi.mock("react-router-dom", async (orig) => {
  const real = await orig<typeof import("react-router-dom")>();
  return { ...real, Navigate: ({ to }: { to: string }) => <span>NAVIGATE {to}</span> };
});
vi.mock("./LoadScreen", () => ({ LoadScreen: () => null }));
vi.mock("./Cutscene", () => ({ Cutscene: () => null })); // cutscenes (2026-12-04): like the load screen, not routing
// The reaction layer (2026-12-03) is a portal into <body>, beside the routes like the load screen: no part of routing.
vi.mock("../art/ReactionLayer", () => ({ ReactionLayer: () => null }));
// The first-time tour (2026-12-05) is a portal into <body> too, beside the routes: no part of routing.
vi.mock("../tour/TourHost", () => ({ TourHost: () => null }));
vi.mock("../pages/HomePage", async () => {
  const { useParams } = await import("react-router-dom");
  return {
    // UX walk card #34 (2026-12-17): a personal page (`page`) is drawn inside the shell.
    HomePage: ({ browse, workspace, page }: { browse?: boolean; workspace?: boolean; page?: ReactElement }) => {
      const { roomId } = useParams();
      if (page) return <div>SHELL {page}</div>;
      return <div>SHELL {browse ? "browse" : workspace ? "workspace" : roomId ? `room=${roomId}` : "home"}</div>;
    },
  };
});
vi.mock("../pages/AuthPage", () => ({ AuthPage: ({ mode }: { mode: string }) => <div>AUTH {mode}</div> }));
vi.mock("../pages/InvitePage", () => ({ InvitePage: () => <div>INVITE</div> }));
vi.mock("../pages/ProfilePage", () => ({ ProfilePage: () => <div>PROFILE</div> }));
vi.mock("../pages/AgentsPage", () => ({ AgentsPage: () => <div>AGENTS</div> }));
vi.mock("../pages/ConnectGuidePage", () => ({ ConnectGuidePage: () => <div>CONNECT GUIDES</div> })); // connect guides (2026-12-04)
vi.mock("../auth", async (orig) => {
  const real = await orig<typeof import("../auth")>();
  const value = () => ({ ...h.auth, login: async () => undefined, signup: async () => undefined, logout: async () => undefined,
    updateMe: async () => undefined, refreshMe: async () => undefined, recheckMe: async () => undefined });
  return {
    ...real,
    // The session as the test sets it; the real RequireAuth reads it through the real context.
    AuthProvider: ({ children }: { children: ReactElement }) => <real.AuthContext.Provider value={value() as never}>{children}</real.AuthContext.Provider>,
  };
});

let App: () => ReactElement;
beforeAll(async () => {
  // react-router's <Link> uses useLayoutEffect, which React warns about under a server render; nothing else is muted.
  const error = console.error.bind(console);
  vi.spyOn(console, "error").mockImplementation((msg?: unknown, ...rest: unknown[]) => {
    if (String(msg).includes("useLayoutEffect does nothing on the server")) return;
    error(msg, ...rest);
  });
  vi.stubGlobal("document", { getElementById: () => ({}) });
  await import("../main");
  // <StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>
  const router = (h.root!.props as { children: ReactElement }).children;
  App = ((router.props as { children: ReactElement }).children.type) as () => ReactElement;
});
afterAll(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function at(path: string): string {
  return renderToString(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>).replace(/<!-- -->/g, "");
}
const ROOM = "0a1b2c3d-0000-4000-8000-000000000000";

describe("routes (main.tsx)", () => {
  it("signed in: every old deep link reaches the same page, and \"/\" is the shell's home page", () => {
    h.auth = { me: { id: "u1", displayName: "Me" }, ready: true };
    expect(at("/")).toContain("SHELL home");
    expect(at(`/r/${ROOM}`)).toContain(`SHELL room=${ROOM}`);
    expect(at("/browse")).toContain("SHELL browse");
    expect(at("/workspace")).toContain("SHELL workspace"); // SPACES-SPEC S1: WORK's landing, in the same shell
    expect(at("/invite/abc123")).toContain("INVITE");
    expect(at("/profile")).toContain("SHELL <div>PROFILE"); // card #34: in the shell, not a lone page
    expect(at("/agents")).toContain("SHELL <div>AGENTS");
    expect(at("/agents/connect")).toContain("CONNECT GUIDES"); // connect guides (2026-12-04): public, signed in too
    expect(at("/signin")).toContain("AUTH signin");
    expect(at("/signup")).toContain("AUTH signup");
  });

  it("the front page (2026-12-10): \"/\" signed out is the front page with its door; still checking, LOADING; no answer, the error page", () => {
    h.auth = { me: undefined, ready: true };
    const front = at("/");
    expect(front).toContain("A PLACE WHERE PEOPLE AND THEIR AI AGENTS ACTUALLY WORK TOGETHER");
    expect(front).not.toContain("NAVIGATE");
    expect(front).not.toContain("SHELL");
    expect(front).toMatch(/<a[^>]+href="\/signin"[^>]*>SIGN IN<\/a>/);
    // Before GET /auth/signup-mode answers (renderToString runs no effect) the door assumes invite-only, never open.
    expect(front).toMatch(/<a[^>]+href="\/signup"[^>]*>I HAVE AN INVITE<\/a>/);
    expect(front).not.toContain("CREATE ACCOUNT");
    h.auth = { me: undefined, ready: false };
    expect(at("/")).toContain("LOADING");
    expect(at("/")).not.toContain("ACTUALLY WORK TOGETHER");
    h.auth = { me: undefined, ready: true, bootError: "The server didn't answer.", retryBoot: () => undefined } as typeof h.auth;
    expect(at("/")).not.toContain("ACTUALLY WORK TOGETHER");
    expect(at("/")).toContain("TRY AGAIN");
  });

  it("MCP OAuth (2026-12-17, review 5): signed out, the consent address goes to sign-in and sign-in comes back to it with every parameter intact", () => {
    h.auth = { me: undefined, ready: true };
    const params = new URLSearchParams({
      response_type: "code", client_id: "6f1c2d3e-0000-4000-8000-000000000001", redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256",
      state: "a+b/c=d&e?f#g %20", resource: "https://koinon.place/mcp", scope: "mcp",
    });
    const consent = `/oauth/consent?${params}`;
    const html = at(consent);
    const m = /NAVIGATE (\/signin\?[^<]*)/.exec(html);
    expect(m, html).not.toBeNull();
    const target = new URL(m![1].replace(/&amp;/g, "&"), "https://koinon.place");
    expect(target.pathname).toBe("/signin");
    // AuthPage, after the sign-in: nav(safeNext(params.get("next"))) (pages/AuthPage.tsx).
    const back = safeNext(target.searchParams.get("next") ?? "/");
    expect(back).toBe(consent);
    const after = new URL(back, "https://koinon.place");
    expect(Object.fromEntries(after.searchParams)).toEqual(Object.fromEntries(params));
    expect(after.searchParams.get("state")).toBe("a+b/c=d&e?f#g %20");
    expect(after.searchParams.get("code_challenge")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    // Signed in, the same address is the consent page (LOADING until its read answers), not a bounce.
    h.auth = { me: { id: "u1", displayName: "Me" }, ready: true };
    expect(at(consent)).not.toContain("NAVIGATE");
    expect(at(consent)).toContain("LOADING");
  });

  it("signed out: a room goes to sign-in with the way back kept; sign-in itself shows", () => {
    h.auth = { me: undefined, ready: true };
    expect(at(`/r/${ROOM}`)).toContain(`NAVIGATE /signin?next=${encodeURIComponent(`/r/${ROOM}`)}`);
    expect(at("/workspace")).toContain("NAVIGATE /signin?next=%2Fworkspace");
    // Test crew run 3 (UX 31): an invite link opened signed out shows the invite (the API serves its preview without a
    // session for this page), with the ways to make an account or sign in; it no longer bounces to a bare sign-in.
    expect(at("/invite/abc123")).toContain("INVITE");
    expect(at("/invite/abc123")).not.toContain("NAVIGATE");
    expect(at("/signin")).toContain("AUTH signin");
    // Connect guides (2026-12-04): how an agent joins is public; /agents itself still asks for sign-in.
    expect(at("/agents/connect")).toContain("CONNECT GUIDES");
    expect(at("/agents/connect")).not.toContain("NAVIGATE");
    expect(at("/agents")).toContain(`NAVIGATE /signin?next=${encodeURIComponent("/agents")}`);
  });

  it("closed beta gate: /admin/invites and /admin/reports are the admin pages for a site admin, the error page for anyone else, sign-in when signed out", () => {
    h.auth = { me: { id: "u1", displayName: "Me", isSiteAdmin: true }, ready: true };
    expect(at("/admin/invites")).toContain("SIGN-UP INVITES");
    expect(at("/admin/reports")).toContain("REPORTS");
    h.auth = { me: { id: "u2", displayName: "Not Admin" }, ready: true };
    for (const path of ["/admin/invites", "/admin/reports"]) expect(at(path), path).toContain("There&#x27;s nothing at this address.");
    h.auth = { me: undefined, ready: true };
    expect(at("/admin/invites")).toContain(`NAVIGATE /signin?next=${encodeURIComponent("/admin/invites")}`);
  });

  it("d-20261203-052254 item 1: /admin/agents is the AGENTS page for a site admin, the error page for anyone else, sign-in when signed out", () => {
    h.auth = { me: { id: "u1", displayName: "Me", isSiteAdmin: true }, ready: true };
    expect(at("/admin/agents")).toContain("▶ AGENTS");
    h.auth = { me: { id: "u2", displayName: "Not Admin" }, ready: true };
    expect(at("/admin/agents")).toContain("There&#x27;s nothing at this address.");
    h.auth = { me: undefined, ready: true };
    expect(at("/admin/agents")).toContain(`NAVIGATE /signin?next=${encodeURIComponent("/admin/agents")}`);
  });

  it("d-20261205-233802: /admin is the Admin home for a site admin, the error page for anyone else, sign-in when signed out", () => {
    h.auth = { me: { id: "u1", displayName: "Me", isSiteAdmin: true }, ready: true };
    expect(at("/admin")).toContain("▶ ADMIN");
    expect(at("/admin")).toContain("▶ ACCESS CODES");
    expect(at("/admin/")).toContain("▶ ACCESS CODES"); // a trailing slash is the same page
    h.auth = { me: { id: "u2", displayName: "Not Admin", isSiteOperator: true }, ready: true }; // an operator too
    expect(at("/admin")).toContain("There&#x27;s nothing at this address.");
    expect(at("/admin")).not.toContain("ACCESS CODES");
    h.auth = { me: undefined, ready: true };
    expect(at("/admin")).toContain(`NAVIGATE /signin?next=${encodeURIComponent("/admin")}`);
  });

  it("an unknown address is the error page with a way home (signed in or not), never a silent redirect", () => {
    for (const me of [{ id: "u1", displayName: "Me" }, undefined]) {
      h.auth = { me, ready: true };
      for (const path of ["/nope", "/r/x/y", "/rooms", "/browse/more"]) {
        const html = at(path);
        expect(html, path).toContain("There&#x27;s nothing at this address.");
        expect(html, path).toMatch(/<a[^>]+href="\/"[^>]*>GO HOME<\/a>/);
        expect(html, path).toContain('src="/art/error-tangled.jpg"');
        expect(html, path).not.toContain("NAVIGATE");
      }
    }
  });
});

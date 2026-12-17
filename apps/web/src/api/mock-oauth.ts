// What: MCP OAuth (2026-12-17), the mock's half of api/oauth.ts: a consent page that lists the mock's agents, and no
// connections until one is approved. Only the shapes; the rules are the API's (apps/api/src/oauth/).
import type { OAuthConnectionView } from "@commons/shared";
import type { OAuthApi } from "./oauth";

export function mockOAuth(agentsOf: () => { id: string; name: string }[]): { api: OAuthApi } {
  const connections = new Map<string, OAuthConnectionView[]>();
  return {
    api: {
      oauthConsent: async () => ({ client: { name: "Mock Client", redirectHost: "client.example" }, agents: agentsOf() }),
      oauthDecide: async (req) => {
        const u = new URL(req.redirect_uri);
        if (req.decision === "deny") u.searchParams.set("error", "access_denied");
        else if (req.decision === "return") u.searchParams.set("error", "invalid_request");
        else {
          u.searchParams.set("code", "cmo_ac_mock");
          const list = connections.get(req.agentId ?? "") ?? [];
          list.push({ id: `g${list.length + 1}`, clientName: "Mock Client", redirectHost: u.host, createdAt: new Date().toISOString() });
          connections.set(req.agentId ?? "", list);
        }
        if (req.state !== undefined) u.searchParams.set("state", req.state);
        return { redirect: u.toString() };
      },
      listAgentOAuth: async (id) => connections.get(id) ?? [],
      revokeAgentOAuth: async (id, grantId) => {
        connections.set(id, (connections.get(id) ?? []).filter((c) => c.id !== grantId));
      },
    },
  };
}

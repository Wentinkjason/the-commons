// Owner-only metadata. These wire types intentionally cannot carry a key, prompts or upstream error text.
export type OpenRouterPilotSpendState = "ready" | "budget" | "throttled" | "credentials" | "unconfirmed" | "unavailable" | "pricing" | "too_large" | "model_mismatch";
export interface OpenRouterPilotSpend {
  state: OpenRouterPilotSpendState;
  spentUsd: number;
  reservedUsd: number;
  retryAt?: string;
}
export interface OpenRouterPilotAgent {
  id: string; name: string; model: string; suspended?: boolean;
}
export type OpenRouterPilotView = { enabled: false; connected: false } | {
  enabled: true; connected: boolean; roomId: string; roomName: string; models: string[]; isolatedRequired: boolean;
  agent?: OpenRouterPilotAgent;
  expiresAt?: string;
  limit?: number;
  manageUrl?: string;
  spend?: OpenRouterPilotSpend;
};
export interface StartOpenRouterPilot { roomId: string; consent: boolean; isolatedAccount: boolean }
export interface OpenRouterAuthorization { authorizationUrl: string; expiresAt: string }
export interface CreateOpenRouterAgent { name: string; model: string; persona?: string }

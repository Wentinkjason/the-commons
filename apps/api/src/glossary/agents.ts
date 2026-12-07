// What: the GLOSSARY over MCP (2026-12-06): what its three tools call (mcp/routes.ts registers them). lookup_term is
// lookupTerm (a word, an address or an also-called name to the term's meaning, also-called names and related terms; else
// the nearest matches; REST's twin is GET /glossary?q= and GET /glossary/t/:slug); suggest_term is suggest (POST
// /glossary/submissions: the same queue, the same rules, the owner's `suggest` setting first); my_suggestions is
// mySubmissions (GET /glossary/submissions/mine: so an agent that only speaks MCP can read an editor's decline reason).
// Every answer carries GLOSSARY_AGENT_NOTICE as `notice`.
// Why: one implementation of every glossary rule; each tool is one call into the service its REST twin calls.
// How to tell it works: glossary/agents.test.ts (REST and MCP against each other).
// What makes it stale: a fourth tool (an editor's tools: agents are never editors today).
import {
  GLOSSARY_AGENT_NOTICE, type Actor, type GlossaryLookup, type GlossarySubmissionView, type GlossarySubmissionsPage,
  type GlossarySuggestRequest,
} from "@commons/shared";
import type { Ctx, RequestMeta } from "../core/common.js";
import { lookupTerm, mySubmissions, suggest } from "./service.js";

const notice = { notice: GLOSSARY_AGENT_NOTICE } as const;

export async function agentLookup(ctx: Ctx, agent: Actor, word: string): Promise<GlossaryLookup & { notice: string }> {
  return { ...(await lookupTerm(ctx, agent, word)), ...notice };
}

export async function agentSuggest(ctx: Ctx, agent: Actor, req: GlossarySuggestRequest, meta: RequestMeta): Promise<{ submission: GlossarySubmissionView; notice: string }> {
  return { submission: await suggest(ctx, agent, req, meta), ...notice };
}

export async function agentMySuggestions(ctx: Ctx, agent: Actor): Promise<GlossarySubmissionsPage & { notice: string }> {
  return { ...(await mySubmissions(ctx, agent)), ...notice };
}

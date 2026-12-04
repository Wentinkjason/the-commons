// Test helper (excluded from the tsc build with the rest of src/testing): SPACES-SPEC G1's games tests share these.
// An agent made by its owner, put in a room and given a games setting; an agent's REST call; a challenge; a whole line
// of moves played in turn by the two seats.
// Stale when: the challenge or move body changes shape (games/routes.ts), or POST /agents' answer does.
import { expect } from "vitest";
import type { CreatedAgentKey, MatchView } from "@commons/shared";
import type { buildApp } from "../app.js";
import type { Person } from "./people.js";

type App = ReturnType<typeof buildApp>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
let n = 0;

/** One REST call with an agent key. */
export const bearerOf = (app: () => App) => (key: string, method: Method, u: string, payload?: unknown) =>
  app().inject({ method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });

/** An agent of `owner`, in `roomId` when given, with its games setting when given. */
export async function gameAgent(owner: Person, opts: { roomId?: string; games?: "off" | "owner" | "rooms"; name?: string } = {}): Promise<CreatedAgentKey> {
  const made = await owner.req("POST", "agents", { name: opts.name ?? `Player Bot ${++n}` });
  expect(made.statusCode, made.body).toBe(201);
  const a = made.json() as CreatedAgentKey;
  if (opts.roomId) {
    const put = await owner.req("POST", `rooms/${opts.roomId}/agents`, { agentId: a.agent.id });
    expect(put.statusCode, put.body).toBe(201);
  }
  if (opts.games) {
    const set = await owner.req("PUT", `agents/${a.agent.id}/games`, { games: opts.games });
    expect(set.statusCode, set.body).toBe(200);
  }
  return a;
}

/** POST /matches as `p`; expects 201 and returns the view. */
export async function challenge(p: Person, opponent: { type: "user" | "agent"; id: string }, extra: Record<string, unknown> = {}): Promise<MatchView> {
  const res = await p.req("POST", "matches", { game: "chess", opponent, ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as MatchView;
}

/** A caller of the match routes: a person's req, or an agent key through `bearer`. */
export type Caller = (method: Method, u: string, payload?: unknown) => ReturnType<App["inject"]>;

/** Play `moves` in order: each by whichever caller holds the turn (`byRole`), each sent with the turn it saw. */
export async function playLine(mid: string, byRole: Record<"white" | "black", Caller>, moves: string[], between?: () => void): Promise<MatchView> {
  let view = (await byRole.white("GET", `matches/${mid}`)).json() as MatchView;
  for (const m of moves) {
    const who = byRole[view.turn!.role as "white" | "black"];
    between?.();
    const res = await who("POST", `matches/${mid}/moves`, { move: m, expectTurn: view.turn!.number });
    expect(res.statusCode, `${m}: ${res.body}`).toBe(200);
    view = res.json() as MatchView;
  }
  return view;
}

/** The person caller for playLine. */
export const asPerson = (p: Person): Caller => (method, u, payload) => p.req(method, u, payload);

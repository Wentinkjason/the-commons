// What: the mock API's blocks and DM request inbox (owner decisions 2026-12-04 items 7 and 8), with the API's rules and
// sentences (apps/api blocks/service.ts, dms/requests.ts; packages/shared BLOCK_SENTENCES, DM_REQUEST_SENTENCES): block
// (400 myself, 404 someone the mock doesn't know, 409 past MAX_BLOCKS; again changes nothing), unblock (again changes
// nothing), my list newest first; a block declines that person's open request to me. The inbox lists open requests;
// ACCEPT makes the DM (through mock.ts's openDm), DECLINE is quiet (again: nothing). Seeded: Quinn (whom I share no
// private room with) asked to message me (mock.ts adds its bell row, read, so the mock's unread counts stay as they were).
// Why: every page works in mock mode (the house rule); the request inbox, the block button and BLOCKED PEOPLE render
// against this before and beside the real API.
// How to tell it works: api/blocks.test.ts ("mockBlocks (the API's rules)").
// What makes it stale: a rule or sentence of the API's changing.
import {
  BLOCK_SENTENCES, DM_REQUEST_SENTENCES, MAX_BLOCKS, type BlockedPerson, type DmRequestView, type PersonRef, type Room,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { BlocksApi } from "./blocks";

export interface MockBlocksDeps {
  meId: string;
  /** A person the mock knows (a room member, Quinn), or undefined. */
  person: (id: string) => PersonRef | undefined;
  /** Open (or find) my DM with this person: mock.ts's openDm. */
  openDmWith: (id: string) => Promise<Room>;
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  /** Seed one open request from this person (Quinn in the app's mock). */
  seedFrom?: PersonRef;
  now?: () => number;
}

interface MockRequest { id: string; from: PersonRef; createdAt: string; state: "open" | "accepted" | "declined" }

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

export function mockBlocks(deps: MockBlocksDeps): { api: BlocksApi; requests: MockRequest[]; blockedIds: () => string[] } {
  const now = deps.now ?? Date.now;
  const blocked: BlockedPerson[] = [];
  const requests: MockRequest[] = [];
  let n = 0;
  if (deps.seedFrom) {
    requests.push({ id: `dmr_${++n}`, from: deps.seedFrom, createdAt: new Date(now() - 20 * 60_000).toISOString(), state: "open" });
  }
  const notFound = () => new ApiRequestError(404, DM_REQUEST_SENTENCES.notFound);
  const mine = (id: string) => {
    const r = requests.find((x) => x.id === id);
    if (!r) throw notFound();
    return r;
  };

  const api: BlocksApi = {
    async listBlocks() {
      await deps.wait(30); deps.requireSession();
      return { blocks: clone(blocked) };
    },
    async blockPerson(id) {
      await deps.wait(); deps.requireSession();
      if (id === deps.meId) throw new ApiRequestError(400, BLOCK_SENTENCES.self);
      const who = deps.person(id);
      if (!who) throw new ApiRequestError(404, BLOCK_SENTENCES.nobody);
      if (blocked.some((b) => b.user.id === id)) return;
      if (blocked.length >= MAX_BLOCKS) throw new ApiRequestError(409, BLOCK_SENTENCES.full);
      blocked.unshift({ user: clone(who), at: new Date(now()).toISOString() });
      for (const r of requests) if (r.from.id === id && r.state === "open") r.state = "declined";
    },
    async unblockPerson(id) {
      await deps.wait(); deps.requireSession();
      const i = blocked.findIndex((b) => b.user.id === id);
      if (i >= 0) blocked.splice(i, 1);
    },
    async listDmRequests() {
      await deps.wait(30); deps.requireSession();
      const open = requests.filter((r) => r.state === "open").sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { requests: open.map((r): DmRequestView => clone({ id: r.id, from: r.from, createdAt: r.createdAt })) };
    },
    async acceptDmRequest(id) {
      await deps.wait(); deps.requireSession();
      const r = mine(id);
      if (r.state !== "open") throw notFound();
      r.state = "accepted";
      return deps.openDmWith(r.from.id);
    },
    async declineDmRequest(id) {
      await deps.wait(); deps.requireSession();
      const r = mine(id);
      if (r.state === "declined") return;
      if (r.state !== "open") throw notFound();
      r.state = "declined";
    },
  };
  return { api, requests, blockedIds: () => blocked.map((b) => b.user.id) }; // F3: mock-forums folds their posts
}

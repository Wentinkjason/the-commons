// What: the mock API's PEOPLE (2026-12-06), with the API's rules and sentences (apps/api people/service.ts and
// people/invites.ts; packages/shared PEOPLE_SENTENCES): the directory (search by part of a name, pages of
// PEOPLE_LIMITS.pageSize, `online` only for someone I share a room with), the AGENTS tab (each under its owner), a
// person's INVITE TO A ROOM list (my rooms but guest seats and DMs, with their state), + INVITE's search, the invite
// (404 for someone not in the directory, 409 a member, 200 again while open or after NO THANKS, 429 past the hour's
// limit) and NO THANKS. The seeded directory: the room-mates (Sam, Alex), Quinn and three people whose pages are open.
// Why: every page works in mock mode (the house rule); /people, the person card and + INVITE's search render on this.
// How to tell it works: api/people.test.ts ("mockPeople").
// What makes it stale: a rule or sentence of the API's changing.
import {
  PEOPLE_LIMITS, PEOPLE_SENTENCES, type AgentCard, type InviteRoomOptions, type NotificationView, type PersonCard, type PersonInviteMade,
  type RoomInviteState,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { PeopleApi } from "./people";

export interface MockPeopleRoom { id: string; name: string; dm?: boolean; myRole: string; memberIds: string[] }

export interface MockPeopleDeps {
  meId: string;
  meName: () => string;
  /** Everyone the directory lists (the mock's own seed decides; the API decides by the page rule). */
  people: PersonCard[];
  agents: AgentCard[];
  myRooms: () => MockPeopleRoom[];
  /** A new bell row for the person invited (the mock reads as me, so this only shows when I invite myself: never). */
  notify?: (n: NotificationView) => void;
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  now?: () => number;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export function mockPeople(deps: MockPeopleDeps): { api: PeopleApi; invited: Map<string, { at: number; declined?: number }> } {
  const now = deps.now ?? Date.now;
  /** `${roomId}|${userId}` -> when I invited them, and when they said no thanks. */
  const invited = new Map<string, { at: number; declined?: number }>();
  const sentAt: number[] = [];
  const match = (q?: string) => (name: string) => !q?.trim() || name.toLowerCase().includes(q.trim().toLowerCase());
  const page = <T>(all: T[], after?: string) => {
    const start = after ? Math.max(0, Number(after) || 0) : 0;
    const out = all.slice(start, start + PEOPLE_LIMITS.pageSize);
    const next = start + PEOPLE_LIMITS.pageSize < all.length ? String(start + PEOPLE_LIMITS.pageSize) : undefined;
    return { out, next };
  };
  const find = (id: string) => deps.people.find((p) => p.id === id);
  const stateIn = (r: MockPeopleRoom, id: string): RoomInviteState => {
    if (r.memberIds.includes(id)) return "member";
    const i = invited.get(`${r.id}|${id}`);
    if (!i) return "none";
    if (i.declined && now() - i.declined < PEOPLE_LIMITS.declineQuietDays * DAY) return "invited";
    return now() - i.at < PEOPLE_LIMITS.inviteDays * DAY && !i.declined ? "invited" : "none";
  };
  const roomsICanInviteTo = () => deps.myRooms().filter((r) => !r.dm && r.myRole !== "guest");

  const api: PeopleApi = {
    async listPeople(o = {}) {
      await deps.wait(60); deps.requireSession();
      const all = deps.people.filter((p) => p.id !== deps.meId && match(o.q)(p.name))
        .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id));
      const { out, next } = page(all, o.after);
      return { people: clone(out), ...(next ? { next } : {}) };
    },
    async listDirectoryAgents(o = {}) {
      await deps.wait(60); deps.requireSession();
      const all = deps.agents.filter((a) => match(o.q)(a.name) || match(o.q)(a.owner.name) || (!!a.modelLabel && match(o.q)(a.modelLabel)))
        .sort((a, b) => a.owner.name.localeCompare(b.owner.name) || a.name.localeCompare(b.name));
      const { out, next } = page(all, o.after);
      return { agents: clone(out), ...(next ? { next } : {}) };
    },
    async inviteRoomsFor(userId): Promise<InviteRoomOptions> {
      await deps.wait(60); deps.requireSession();
      if (!find(userId)) throw new ApiRequestError(404, PEOPLE_SENTENCES.nobody);
      return { rooms: roomsICanInviteTo().map((r) => ({ id: r.id, name: r.name, state: stateIn(r, userId) })) };
    },
    async roomInviteCandidates(roomId, q) {
      await deps.wait(60); deps.requireSession();
      const r = deps.myRooms().find((x) => x.id === roomId);
      if (!r) throw new ApiRequestError(404, "Room not found");
      if (r.myRole === "guest") throw new ApiRequestError(403, "Guests can't invite people");
      const people = deps.people.filter((p) => p.id !== deps.meId && match(q)(p.name)).slice(0, 20);
      return { people: clone(people).map((p) => ({ ...p, state: stateIn(r, p.id) })) };
    },
    async invitePerson(roomId, userId): Promise<PersonInviteMade> {
      await deps.wait(); deps.requireSession();
      const r = deps.myRooms().find((x) => x.id === roomId);
      if (!r) throw new ApiRequestError(404, "Room not found");
      if (r.myRole === "guest") throw new ApiRequestError(403, "Guests can't invite people");
      if (r.dm) throw new ApiRequestError(403, "A direct message can't have more people");
      if (userId === deps.meId) throw new ApiRequestError(400, PEOPLE_SENTENCES.self);
      const who = find(userId);
      if (!who) throw new ApiRequestError(404, PEOPLE_SENTENCES.nobody);
      const st = stateIn(r, userId);
      if (st === "member") throw new ApiRequestError(409, PEOPLE_SENTENCES.already(who.name));
      const expiresAt = new Date(now() + PEOPLE_LIMITS.inviteDays * DAY).toISOString();
      if (st === "invited") return { roomId, userId, expiresAt };
      while (sentAt.length && now() - sentAt[0] >= HOUR) sentAt.shift();
      if (sentAt.length >= PEOPLE_LIMITS.invitesPerHour) {
        const wait = Math.ceil((sentAt[0] + HOUR - now()) / 1000);
        throw new ApiRequestError(429, PEOPLE_SENTENCES.tooMany(Math.max(1, Math.ceil(wait / 60))), undefined, { retryAfter: wait });
      }
      sentAt.push(now());
      invited.set(`${roomId}|${userId}`, { at: now() });
      return { roomId, userId, expiresAt };
    },
    async declineInvite() {
      await deps.wait(); deps.requireSession();
      // The mock's own seeded invite is declined by mock.ts (it owns the bell rows); nothing to do here.
    },
  };
  return { api, invited };
}

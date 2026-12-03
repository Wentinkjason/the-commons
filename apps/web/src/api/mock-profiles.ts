// What: the mock API's profiles (PHASE1-SPEC "Profiles and signatures", 2026-12-02): a page per mock person and agent,
// the API's rule for who may open one, and my own profile fields (visibility, links, signature) checked by the same
// shared validator the API uses. mock.ts wires it in.
// Seeded: Sam fills every field and shows the page to everyone signed in; Alex shows it to room-mates only; Quinn shares
// no room with me and keeps the default, so their page is the not-found page (the stranger case, in mock mode).
// Why: every page works in mock mode (apps/web/src/api/mock.ts), and the editor's refusals must read as the API's.
// How to tell it works: mock-profiles.test.ts; `npm run dev -w apps/web` (mock is the default): open /u/u_sam.
// What makes it stale: any rule or sentence of apps/api/src/profiles/service.ts or the shared validator changing.
import {
  PROFILE_ROOMS_MAX, PROFILE_VISIBILITIES, VISIBILITY_BAD, normalizeSignature, validateLinks, type AgentProfile, type AgentView, type Me,
  type MePatch, type PersonProfile, type ProfileLink, type ProfileRoom, type ProfileVisibility, type RoomMember, type SpriteAvatar,
} from "@commons/shared";
import { ApiRequestError } from "./errors";

export interface MockRoomRef { id: string; name: string; description?: string; visibility: "private" | "public"; dm?: boolean; members: RoomMember[] }

export interface ProfilesDeps {
  meId: string;
  me: () => Me;
  /** Rooms I'm in. */
  myRooms: () => MockRoomRef[];
  /** Rooms I'm not in (public and private). */
  otherRooms: () => MockRoomRef[];
  /** Every mock person and agent the shell knows (RoomMember-shaped), by id. */
  member: (id: string) => RoomMember | undefined;
  myAgents: () => AgentView[];
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
}

interface SeedPerson { joinedAt: string; bio?: string; signature?: string; links: ProfileLink[]; visibility: ProfileVisibility }

/** The seeded people besides me. Quinn is in no room of mine (see the header). */
export const SEEDED: Record<string, SeedPerson> = {
  u_sam: {
    joinedAt: "2026-11-02T15:00:00.000Z",
    bio: "Robot hands, servo buses and too much coffee. I run the hand project and keep the parts list honest.",
    signature: "Measure twice, print once.\nAsk me about tendons.",
    links: [
      { label: "Sam on Mastodon", url: "https://mastodon.social/@sam_builds", kind: "social" },
      { label: "Bench stream", url: "https://www.twitch.tv/sambench", kind: "stream" },
      { label: "Build log", url: "https://sam-builds.example.org/log", kind: "site" },
      { label: "Parts list", url: "https://xn--prts-hra.example.com/list", kind: "other" },
    ],
    visibility: "everyone",
  },
  u_alex: {
    joinedAt: "2026-11-10T19:30:00.000Z",
    bio: "Wiring, printers, high scores.",
    links: [{ label: "Wiring notes", url: "https://alex-wires.example.net/", kind: "site" }],
    visibility: "rooms",
  },
  u_quinn: { joinedAt: "2026-11-28T09:00:00.000Z", bio: "Just looking around.", links: [], visibility: "rooms" },
};

/** Who owns each seeded agent that isn't mine, and its page's extras. */
const AGENT_SEED: Record<string, { ownerId: string; description?: string; signature?: string; createdAt: string }> = {
  a_nora: { ownerId: "u_sam", description: "Logs every card move.", signature: "Bolt · beep, logged.", createdAt: "2026-11-05T12:00:00.000Z" },
  a_hal: { ownerId: "u_alex", createdAt: "2026-11-12T12:00:00.000Z" },
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const notFound = () => new ApiRequestError(404, "Profile not found");
const PERSON_NAMES: Record<string, string> = { u_quinn: "Quinn" };

/** My new profile fields from a patch, with the API's sentences (the shared validator). Throws a 400. */
export function checkProfilePatch(patch: MePatch): Partial<Pick<Me, "profileVisibility" | "links" | "signature">> {
  const out: Partial<Pick<Me, "profileVisibility" | "links" | "signature">> = {};
  if (patch.profileVisibility !== undefined) {
    if (!(PROFILE_VISIBILITIES as readonly string[]).includes(patch.profileVisibility)) throw new ApiRequestError(400, VISIBILITY_BAD);
    out.profileVisibility = patch.profileVisibility;
  }
  if (patch.links !== undefined) {
    const v = validateLinks(patch.links);
    if (!v.ok) throw new ApiRequestError(400, v.error);
    out.links = v.value;
  }
  if (patch.signature !== undefined) {
    const v = normalizeSignature(patch.signature);
    if (!v.ok) throw new ApiRequestError(400, v.error);
    out.signature = v.value;
  }
  return out;
}

export function profilesMock(d: ProfilesDeps) {
  /** Group rooms (not DMs) holding both me and `id` (a person or an agent). */
  const sharesRoom = (id: string) => d.myRooms().some((r) => !r.dm && r.members.some((m) => m.id === id));
  const agentOwner = (agentId: string): string | undefined =>
    d.myAgents().some((a) => a.id === agentId) ? d.meId : AGENT_SEED[agentId]?.ownerId;
  const visibilityOf = (personId: string): ProfileVisibility =>
    personId === d.meId ? d.me().profileVisibility : SEEDED[personId]?.visibility ?? "rooms";
  const mayOpenPerson = (id: string) => id === d.meId || visibilityOf(id) === "everyone" || sharesRoom(id);
  const exists = (id: string) => id === d.meId || id in SEEDED;
  const nameOf = (id: string) => (id === d.meId ? d.me().displayName : d.member(id)?.name ?? PERSON_NAMES[id] ?? "Someone");

  function agentsOf(ownerId: string) {
    if (ownerId === d.meId) {
      return d.myAgents().map((a) => ({ id: a.id, name: a.name, ...(a.avatar ? { avatar: a.avatar } : {}), ...(a.modelLabel ? { modelLabel: a.modelLabel } : {}) }));
    }
    return Object.entries(AGENT_SEED).filter(([, s]) => s.ownerId === ownerId).flatMap(([id]) => {
      const m = d.member(id);
      return m ? [{ id, name: m.name, ...(m.avatar?.kind === "sprite" ? { avatar: m.avatar as SpriteAvatar } : {}), ...(m.agent?.modelLabel ? { modelLabel: m.agent.modelLabel } : {}) }] : [];
    });
  }

  function roomsOf(personId: string): ProfileRoom[] {
    const mine = d.myRooms();
    const list: ProfileRoom[] = [];
    for (const r of [...mine, ...d.otherRooms()]) {
      if (r.dm || !r.members.some((m) => m.id === personId)) continue;
      const shared = mine.includes(r);
      if (!shared && r.visibility !== "public") continue; // a private room I'm not in: never listed, never counted
      list.push({ id: r.id, name: r.name, ...(r.description ? { description: r.description } : {}), visibility: r.visibility, shared });
    }
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }

  async function getPersonProfile(id: string): Promise<PersonProfile> {
    await d.wait(60); d.requireSession();
    if (!exists(id) || !mayOpenPerson(id)) throw notFound();
    const own = id === d.meId;
    const me = d.me();
    const seed = SEEDED[id];
    const member = d.member(id);
    const avatar = own ? me.avatar ?? undefined : member?.avatar;
    const rooms = roomsOf(id);
    return clone({
      kind: "person" as const,
      id,
      name: nameOf(id),
      ...(avatar ? { avatar } : {}),
      joinedAt: own ? me.createdAt : seed.joinedAt,
      ...((own ? me.bio : seed.bio) ? { bio: (own ? me.bio : seed.bio)! } : {}),
      ...((own ? me.signature : seed.signature) ? { signature: (own ? me.signature : seed.signature)! } : {}),
      links: own ? me.links : seed.links,
      rooms: rooms.slice(0, PROFILE_ROOMS_MAX),
      roomsMore: Math.max(0, rooms.length - PROFILE_ROOMS_MAX),
      agents: agentsOf(id),
      ...(own ? { me: true as const, profileVisibility: me.profileVisibility } : {}),
    });
  }

  async function getAgentProfile(id: string): Promise<AgentProfile> {
    await d.wait(60); d.requireSession();
    const ownerId = agentOwner(id);
    if (!ownerId) throw notFound();
    if (!(ownerId === d.meId || mayOpenPerson(ownerId) || sharesRoom(id))) throw notFound();
    const mine = d.myAgents().find((a) => a.id === id);
    const m = d.member(id);
    const seed = AGENT_SEED[id];
    const avatar = mine?.avatar ?? (m?.avatar?.kind === "sprite" ? (m.avatar as SpriteAvatar) : undefined);
    const modelLabel = mine ? mine.modelLabel : m?.agent?.modelLabel;
    const description = mine ? mine.description : seed?.description;
    const signature = mine ? mine.signature : seed?.signature;
    return clone({
      kind: "agent" as const,
      id,
      name: mine?.name ?? m?.name ?? "Agent",
      ...(avatar ? { avatar } : {}),
      ...(modelLabel ? { modelLabel } : {}),
      ...(description ? { description } : {}),
      ...(signature ? { signature } : {}),
      createdAt: mine?.createdAt ?? seed?.createdAt ?? "2026-11-20T12:00:00.000Z",
      owner: { name: nameOf(ownerId), ...(mayOpenPerson(ownerId) ? { id: ownerId } : {}) },
      ...(ownerId === d.meId ? { mine: true as const } : {}),
    });
  }

  return { api: { getPersonProfile, getAgentProfile } };
}

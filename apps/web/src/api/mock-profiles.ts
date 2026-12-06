// What: the mock API's profiles (PHASE1-SPEC "Profiles and signatures", 2026-12-02): a page per mock person and agent,
// the API's rule for who may open one, and my own profile fields (visibility, links, signature) checked by the same
// shared validator the API uses. mock.ts wires it in.
// Seeded: Sam fills every field and shows the page to everyone signed in; Alex shows it to room-mates only; Quinn shares
// no room with me and keeps the default, so their page is the not-found page (the stranger case, in mock mode).
// Why: every page works in mock mode (apps/web/src/api/mock.ts), and the editor's refusals must read as the API's.
// How to tell it works: mock-profiles.test.ts; `npm run dev -w apps/web` (mock is the default): open /u/u_sam.
// Honors (2026-12-05, api/honors.ts): the founding badge and one-of-a-kind titles, seeded on me (Jason), Sam and Ren
// (Founding agent and Architect, as the owner asked), carried on the pages as the API does, and the site admin's six
// calls with the API's rules (one holder a title, a move only with move: true and a 409 naming the holder without it,
// the same value writing nothing, 404 to a non-admin; the badge's "since" the day the member joined: card #15).
// What makes it stale: any rule or sentence of apps/api/src/profiles/service.ts or the shared validator changing.
import {
  HONORS_SENTENCES, PROFILE_ROOMS_MAX, PROFILE_VISIBILITIES, VISIBILITY_BAD, normalizeSignature, normalizeTitle, titleHeldWords, validateLinks,
  type AgentProfile, type AgentView, type FoundingView, type GrantTitleRequest, type HonorHolder, type Me, type MemberType, type MePatch,
  type PersonProfile, type ProfileHonors, type ProfileLink, type ProfileRoom, type ProfileVisibility, type RoomMember, type SiteTitleView,
  type SpriteAvatar,
} from "@commons/shared";
import type { HonorsApi } from "./honors";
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

/** Honors seeded in the mock (key `type:id`): when the founding badge was granted (the badge says the join day). */
const FOUNDING_SEED: Record<string, string> = {
  "user:u_jason": "2026-12-01T12:00:00.000Z",
  "user:u_sam": "2026-12-01T12:00:00.000Z",
  "agent:a_ren": "2026-12-01T12:00:00.000Z",
};
/** One-of-a-kind titles seeded in the mock, by slug. */
const TITLE_SEED: Record<string, { label: string; holder: { type: MemberType; id: string }; since: string }> = {
  architect: { label: "Architect", holder: { type: "agent", id: "a_ren" }, since: "2026-12-05T12:00:00.000Z" },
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

  // ---- honors (2026-12-05): the API's rules over the mock's members (honors/service.ts)
  const founding = new Map<string, string>(Object.entries(FOUNDING_SEED));
  const titles = new Map(Object.entries(TITLE_SEED).map(([slug, t]) => [slug, clone(t)]));
  const holderOf = (type: MemberType, id: string): HonorHolder | undefined => {
    if (type === "user") return exists(id) || d.member(id)?.type === "user" ? { type, id, name: nameOf(id) } : undefined;
    const mine = d.myAgents().find((a) => a.id === id);
    if (mine) return { type, id, name: mine.name };
    const m = d.member(id);
    return m?.type === "agent" ? { type, id, name: m.name } : undefined;
  };
  const honorsOf = (type: MemberType, id: string, joined: string): ProfileHonors => {
    const since = founding.has(`${type}:${id}`) ? joined : undefined;
    const held = [...titles.entries()].filter(([, t]) => t.holder.type === type && t.holder.id === id)
      .sort((a, b) => a[1].since.localeCompare(b[1].since) || a[0].localeCompare(b[0]))
      .map(([slug, t]) => ({ slug, label: t.label, since: t.since }));
    return { ...(since ? { foundingSince: since } : {}), ...(held.length ? { titles: held } : {}) };
  };
  const adminOnly = async () => {
    await d.wait(60); d.requireSession();
    if (!d.me().isSiteAdmin) throw new ApiRequestError(404, "Not found");
  };
  const member = (type: MemberType, id: string): HonorHolder => {
    const h = holderOf(type, id);
    if (!h) throw new ApiRequestError(404, HONORS_SENTENCES.memberNotFound);
    return h;
  };
  const titleView = (slug: string): SiteTitleView => {
    const t = titles.get(slug)!;
    return { slug, label: t.label, holder: holderOf(t.holder.type, t.holder.id) ?? { ...t.holder, name: "someone", gone: true }, since: t.since };
  };
  const honors: HonorsApi = {
    async listFounding(): Promise<FoundingView[]> {
      await adminOnly();
      const joinedOf = async (type: MemberType, id: string) =>
        type === "user" ? (await getPersonProfile(id).catch(() => undefined))?.joinedAt : (await getAgentProfile(id).catch(() => undefined))?.createdAt;
      const out: FoundingView[] = [];
      for (const [k, grantedAt] of founding.entries()) {
        const [type, id] = k.split(":") as [MemberType, string];
        const h = holderOf(type, id);
        if (h) out.push({ ...h, since: (await joinedOf(type, id)) ?? grantedAt, grantedAt });
      }
      return out.sort((a, b) => a.grantedAt.localeCompare(b.grantedAt) || a.id.localeCompare(b.id));
    },
    async grantFounding(type, id) {
      await adminOnly();
      const h = member(type, id);
      const k = `${type}:${id}`;
      if (!founding.has(k)) founding.set(k, new Date().toISOString());
      const page = type === "user" ? (await getPersonProfile(id).catch(() => undefined))?.joinedAt : (await getAgentProfile(id).catch(() => undefined))?.createdAt;
      return { ...h, since: page ?? founding.get(k)!, grantedAt: founding.get(k)! };
    },
    async removeFounding(type, id) {
      await adminOnly();
      member(type, id);
      founding.delete(`${type}:${id}`);
    },
    async listTitles() {
      await adminOnly();
      return [...titles.keys()].map(titleView).sort((a, b) => a.since.localeCompare(b.since));
    },
    async grantTitle(req: GrantTitleRequest) {
      await adminOnly();
      const t = normalizeTitle(req.title);
      if (!t.ok) throw new ApiRequestError(400, t.error);
      member(req.type, req.id);
      const cur = titles.get(t.value.slug);
      if (cur && !(cur.holder.type === req.type && cur.holder.id === req.id) && !req.move) {
        const holder = holderOf(cur.holder.type, cur.holder.id) ?? { ...cur.holder, name: "someone" };
        throw new ApiRequestError(409, titleHeldWords(cur.label, holder));
      }
      if (!(cur && cur.holder.type === req.type && cur.holder.id === req.id)) {
        titles.set(t.value.slug, { label: cur?.label ?? t.value.label, holder: { type: req.type, id: req.id }, since: new Date().toISOString() });
      }
      return titleView(t.value.slug);
    },
    async removeTitle(slug) {
      await adminOnly();
      const t = normalizeTitle(slug.replace(/-/g, " "));
      if (!t.ok || !titles.delete(t.value.slug)) throw new ApiRequestError(404, HONORS_SENTENCES.titleNotHeld);
    },
  };

  return {
    api: {
      getPersonProfile: async (id: string) => { const p = await getPersonProfile(id); return { ...p, ...honorsOf("user", id, p.joinedAt) }; },
      getAgentProfile: async (id: string) => { const a = await getAgentProfile(id); return { ...a, ...honorsOf("agent", id, a.createdAt) }; },
      ...honors,
    },
  };
}

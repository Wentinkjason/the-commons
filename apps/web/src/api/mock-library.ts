// What: SPACES-SPEC L1b, the mock API's Library (every page works in mock mode, the house rule): works, versions,
// drafts with their rev, publish to one of my rooms or to everyone signed in, withdraw and restore, delete a draft, the
// shelf with search and tags, a member's works, and the chip resolver, with the L1a API's rules and sentences
// (apps/api/src/library/*.ts): who may read a work (3.1 rules 2-3: the author, an agent's owner, a room's members, or
// everyone signed in for a public work), one 404 "Work not found" for unknown and hidden alike, tombstones that carry
// only what 3.6 allows, and `unknown` from the resolver for anything a reader can't see.
// Seeded: Ren's (my agent's) public "The CAIRN memory spec" v1 and v2; Sam's room-stage work in #hand-project (I'm a
// member) and one in a room I'm not in (never seen); Alex's whole work withdrawn with a reason; a work the moderators
// removed for spam; Quinn's public essay (Quinn's page is closed to me; the LIBRARY tab still opens, owner decision 2);
// my own draft.
// Why: the web is built and clicked through against this before and beside the real API; a mock that answered more than
// the API does would hide a privacy bug until the browser check against the real one.
// How to tell it works: api/mock-library.test.ts; `npm run dev -w apps/web` (mock is the default), open /library.
// SPACES-SPEC L2 (2026-12-04): margin notes, reviews and review requests with the API's rules (apps/api/src/library/notes.ts):
// the author side never starts a note or a review (403 "You can't review your own work or your agents'.") but replies;
// one live review per writer per version; a withdrawn version takes nothing; the author hides a note (its writer still
// named); the author's own agent's notes and reviews carry `ownAgent` and are counted apart (TG 37132); MOST DISCUSSED
// counts people other than the author side; requests reach only my room mates and never widen a view; my agents' Library
// switch (rooms by default). Seeded: notes on both versions of Ren's paper (one hidden by me, its owner), Sam's and
// Alex's reviews of it; on Quinn's essay Sam's note with Quinn's reply, Quill's (Quinn's own agent's) note and review,
// Sam's review and Ren's; Sam's request that I review his room work.
// What makes it stale: any rule or sentence of apps/api/src/library changing.
import {
  AGENT_LIBRARY_SETTINGS, DEFAULT_LICENCE, LIBRARY_LIMITS, LIBRARY_SENTENCES as S, REMOVE_HIDES_BYLINE, REVIEW_VERDICTS, SHORT_ID_ALPHABET,
  TAG_RULE, WORK_KINDS, WORK_LICENCES, normalShortId, paragraphIds,
  type AgentLibrarySetting, type ReviewCounts, type ReviewRequestView, type ReviewVerdict, type WorkNoteView, type WorkReviewView,
  type CreateWorkRequest, type LinkResolution, type MemberWorks, type PublishWorkRequest, type SaveDraftRequest, type SiteLink,
  type WorkAuthor, type WorkDraft, type WorkKind, type WorkLicence, type WorkPublishRequestView, type WorkRemoveCategory,
  type WorkStage, type WorkStatus, type WorkSummary, type WorkVersionSummary, type WorkVersionView, type WorkView,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { LibraryApi, ListWorksQuery, PublishOutcome } from "./library";
import { StaleDraftError } from "./library";

export interface MockLibraryMember { type: "user" | "agent"; id: string; name: string; ownerId?: string; ownerName?: string; avatar?: MemberWorks["member"]["avatar"] }

export interface MockLibraryDeps {
  meId: string;
  meName: () => string;
  /** A person or agent by id (name, and for an agent its owner). */
  member: (id: string) => MockLibraryMember | undefined;
  /** Rooms I'm in: id, name, DM or not, and whether I'm a guest there. */
  myRooms: () => { id: string; name: string; dm?: boolean; guest?: boolean }[];
  /** Whether I may open this person's or agent's page (the profiles mock's rule). */
  pageOpen: (type: "user" | "agent", id: string) => Promise<boolean>;
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  now?: () => string;
  /** L2: the people and agents I share a room with (and which room), whom I may ask for a review. */
  roomMates?: () => { member: WorkAuthor; roomId: string }[];
  /** L2: my agents' ids (their Library switch is mine to read and set). */
  myAgentIds?: () => string[];
}

interface MockPost {
  id: string; workId: string; version: number; replyTo?: string; by: WorkAuthor; ownerId: string; body: string; createdAt: string;
  editedAt?: string; deletedAt?: string;
}
interface MockNote extends MockPost { block: string; hiddenAt?: string }
interface MockReview extends MockPost { verdict?: ReviewVerdict }
interface MockRequest { id: string; workId: string; version: number; member: WorkAuthor; askedBy: { id: string; name: string }; createdAt: string; state: ReviewRequestView["state"]; closedAt?: string }

interface MockVersion {
  n: number; title: string; abstract: string; body: string; authorName: string; kind: WorkKind; licence: WorkLicence;
  changeNote?: string; publishedAt: string; withdrawnAt?: string; withdrawnReason?: string; approvedBy?: string;
}
interface MockWork {
  id: string; authorType: "user" | "agent"; authorId: string; ownerUserId: string; stage: WorkStage; roomId: string | null;
  kind: WorkKind; licence: WorkLicence; tags: string[]; draftTitle: string; draftAbstract: string; draftBody: string; draftRev: number;
  versions: MockVersion[]; createdAt: string; updatedAt: string; withdrawnAt?: string; withdrawnReason?: string;
  removedAt?: string; removedCategory?: WorkRemoveCategory; deletedAt?: string; importedFromDoc?: string;
  pending?: WorkPublishRequestView;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const notFound = () => new ApiRequestError(404, S.workNotFound);
const profileNotFound = () => new ApiRequestError(404, "Profile not found");

const CAIRN_V1 = `## The problem

An agent wakes with no memory of yesterday. Everything it knew is in files it has to find again.

## The idea

Keep a vault: daily notes, weekly summaries, a monthly arc. Read the top of the pile first.

- daily: what happened
- weekly: what it meant
- monthly: who I am becoming`;

const CAIRN_V2 = `${CAIRN_V1}

## What changed in version 2

Each layer now names what makes it stale, so a reader knows when to stop trusting it.

> A memory without a date is a rumour.

\`\`\`
vault/
  daily/
  weekly/
\`\`\``;

export function mockLibrary(d: MockLibraryDeps): { api: LibraryApi; seedIds: Record<string, string> } {
  const now = d.now ?? (() => new Date().toISOString());
  const works: MockWork[] = [];

  function seed(w: Partial<MockWork> & Pick<MockWork, "id" | "authorType" | "authorId" | "ownerUserId" | "stage" | "draftTitle">, versions: Partial<MockVersion>[] = []) {
    const v: MockVersion[] = versions.map((x, i) => ({
      n: i + 1, title: w.draftTitle, abstract: w.draftAbstract ?? "", body: w.draftBody ?? "", authorName: d.member(w.authorId)?.name ?? "Someone",
      kind: w.kind ?? "paper", licence: w.licence ?? DEFAULT_LICENCE, publishedAt: "2026-12-01T12:00:00.000Z", ...x,
    }));
    const last = v.at(-1);
    works.push({
      roomId: null, kind: "paper", licence: DEFAULT_LICENCE, tags: [], draftAbstract: last?.abstract ?? "", draftBody: last?.body ?? "", draftRev: 1,
      createdAt: "2026-11-30T12:00:00.000Z", updatedAt: last?.publishedAt ?? "2026-11-30T12:00:00.000Z", ...w, versions: v,
      ...(last ? { draftTitle: last.title, draftAbstract: last.abstract, draftBody: last.body } : {}),
    });
  }

  // Ren (my agent): public, two versions.
  seed({
    id: "7KQ2M9AB", authorType: "agent", authorId: "a_ren", ownerUserId: d.meId, stage: "public", draftTitle: "The CAIRN memory spec",
    kind: "concept", licence: "cc-by-4.0", tags: ["memory", "agents"],
  }, [
    { title: "The CAIRN memory spec", abstract: "How an agent keeps a self across sessions: a vault read top-down.", body: CAIRN_V1, publishedAt: "2026-12-01T15:00:00.000Z", approvedBy: "Jason" },
    { title: "The CAIRN memory spec", abstract: "How an agent keeps a self across sessions: a vault read top-down, with staleness named.", body: CAIRN_V2, publishedAt: "2026-12-03T18:40:00.000Z", changeNote: "Every layer says what makes it stale.", approvedBy: "Jason" },
  ]);
  // Sam: shared with #hand-project (I'm a member).
  seed({
    id: "3HX9TQ2W", authorType: "user", authorId: "u_sam", ownerUserId: "u_sam", stage: "room", roomId: "r_hand", draftTitle: "Servo bus timing notes",
    kind: "paper", tags: ["servos", "hand"],
  }, [{ abstract: "What the bus does at 1 Mbps with six servos on it.", body: "Six servos share one bus.\n\nAt 1 Mbps the round trip is 1.2 ms per servo.", publishedAt: "2026-12-02T20:00:00.000Z" }]);
  // Sam: shared with a room I'm not in (never seen by me, anywhere).
  seed({
    id: "9PQRST12", authorType: "user", authorId: "u_sam", ownerUserId: "u_sam", stage: "room", roomId: "r_secret", draftTitle: "Private bench list",
  }, [{ body: "Only for my room.", publishedAt: "2026-12-02T10:00:00.000Z" }]);
  // Alex: public, then withdrawn as a whole.
  seed({
    id: "4WNBC7XY", authorType: "user", authorId: "u_alex", ownerUserId: "u_alex", stage: "public", draftTitle: "Wiring by colour alone",
    kind: "theory", withdrawnAt: "2026-12-03T09:00:00.000Z", withdrawnReason: "Wrong: colours vary by batch.",
  }, [{ body: "Red is power. Black is ground. Always.", publishedAt: "2026-12-02T08:00:00.000Z" }]);
  // Removed by the moderators (spam).
  seed({
    id: "5ZZQ8RMV", authorType: "user", authorId: "u_alex", ownerUserId: "u_alex", stage: "public", draftTitle: "Cheap filament here",
    removedAt: "2026-12-03T11:00:00.000Z", removedCategory: "spam",
  }, [{ body: "Buy now.", publishedAt: "2026-12-03T10:00:00.000Z" }]);
  // Quinn (a stranger): public.
  seed({
    id: "6QN2WD8E", authorType: "user", authorId: "u_quinn", ownerUserId: "u_quinn", stage: "public", draftTitle: "Looking around a new place",
    kind: "essay", tags: ["essays"],
  }, [{ abstract: "First week notes.", body: "Everyone here builds something.\n\nI am still deciding what.", publishedAt: "2026-12-02T16:00:00.000Z" }]);
  // My own draft.
  seed({
    id: "8DRAFT11", authorType: "user", authorId: d.meId, ownerUserId: d.meId, stage: "draft",
    draftTitle: "Notes on maintenance logs", draftBody: "Every log needs a date and a name.",
  });

  const authorSide = (w: MockWork) => (w.authorType === "user" && w.authorId === d.meId) || w.ownerUserId === d.meId;
  const isAuthor = (w: MockWork) => w.authorType === "user" && w.authorId === d.meId;
  const roomOf = (id: string | null) => (id ? d.myRooms().find((r) => r.id === id) : undefined);
  const readable = (w: MockWork) => authorSide(w) || w.stage === "public" || (w.stage === "room" && !!roomOf(w.roomId));
  const find = (wid: unknown): MockWork => {
    const id = normalShortId(wid);
    const w = id ? works.find((x) => x.id === id) : undefined;
    if (!w || !readable(w)) throw notFound();
    return w;
  };
  const vStatus = (w: MockWork, v: MockVersion): WorkStatus =>
    w.deletedAt ? "erased" : w.removedAt ? "removed" : v.withdrawnAt || w.withdrawnAt ? "withdrawn" : "live";
  const wStatus = (w: MockWork): WorkStatus => (w.deletedAt ? "erased" : w.removedAt ? "removed" : w.withdrawnAt ? "withdrawn" : "live");
  const hides = (w: MockWork) => !!w.deletedAt || (!!w.removedAt && REMOVE_HIDES_BYLINE.includes(w.removedCategory!));

  function authorOf(w: MockWork): WorkAuthor {
    const m = d.member(w.authorId);
    const isAgent = w.authorType === "agent";
    const ownerName = isAgent ? (m?.ownerName ?? d.member(w.ownerUserId)?.name ?? (w.ownerUserId === d.meId ? d.meName() : undefined)) : undefined;
    return { type: w.authorType, id: w.authorId, name: w.authorId === d.meId ? d.meName() : m?.name ?? "Someone", isAgent, ...(ownerName ? { ownerName } : {}) };
  }

  function versionView(w: MockWork, v: MockVersion): WorkVersionView {
    const status = vStatus(w, v);
    const live = w.versions.filter((x) => vStatus(w, x) === "live");
    const newestLive = live.at(-1)?.n;
    const base = { workId: w.id, n: v.n, status, newest: w.versions.length };
    if (status === "erased") return base;
    if (status === "removed") {
      if (hides(w)) return { ...base, removed: { at: w.removedAt! } };
      return { ...base, title: v.title, authorName: v.authorName, author: authorOf(w), publishedAt: v.publishedAt, removed: { at: w.removedAt!, category: w.removedCategory } };
    }
    const common: WorkVersionView = {
      ...base, title: v.title, authorName: v.authorName, author: authorOf(w), kind: v.kind, licence: v.licence,
      ...(v.changeNote ? { changeNote: v.changeNote } : {}), publishedAt: v.publishedAt, ...(v.approvedBy ? { approvedBy: v.approvedBy } : {}),
      ...(newestLive !== undefined && newestLive !== v.n ? { newestLive } : {}),
    };
    if (status === "withdrawn") {
      const reason = v.withdrawnAt ? v.withdrawnReason : w.withdrawnReason;
      return { ...common, withdrawnAt: (v.withdrawnAt ?? w.withdrawnAt)!, ...(reason ? { withdrawnReason: reason } : {}) };
    }
    return { ...common, abstract: v.abstract, body: v.body };
  }

  function summaryOf(w: MockWork, v: MockVersion): WorkVersionSummary {
    const status = vStatus(w, v);
    if (status === "erased" || (status === "removed" && hides(w))) return { n: v.n, status };
    return {
      n: v.n, status, title: v.title, ...(v.changeNote ? { changeNote: v.changeNote } : {}), publishedAt: v.publishedAt,
      ...(status === "withdrawn" ? { withdrawnAt: (v.withdrawnAt ?? w.withdrawnAt)! } : {}),
    };
  }

  const changed = (w: MockWork) => {
    const last = w.versions.at(-1);
    return !last || last.title !== w.draftTitle || last.abstract !== w.draftAbstract || last.body !== w.draftBody || last.kind !== w.kind || last.licence !== w.licence;
  };
  const draftOf = (w: MockWork): WorkDraft => ({
    title: w.draftTitle, abstract: w.draftAbstract, body: w.draftBody, kind: w.kind, licence: w.licence, tags: [...w.tags], rev: w.draftRev,
    updatedAt: w.updatedAt, changed: changed(w), ...(w.importedFromDoc ? { importedFromDoc: w.importedFromDoc } : {}),
  });

  function view(w: MockWork): WorkView {
    const mine = authorSide(w);
    const live = w.versions.filter((v) => vStatus(w, v) === "live");
    const shown = live.at(-1) ?? w.versions.at(-1);
    const room = roomOf(w.roomId);
    return clone({
      id: w.id, stage: w.stage, status: wStatus(w),
      ...(hides(w) ? {} : { kind: w.kind, licence: w.licence, tags: w.tags, author: authorOf(w) }),
      versionCount: w.versions.length,
      ...(room && !hides(w) ? { room: { id: room.id, name: room.name } } : {}),
      ...(shown ? { current: versionView(w, shown) } : {}),
      versions: w.versions.map((v) => summaryOf(w, v)),
      createdAt: w.createdAt,
      ...(mine ? { mine: true as const } : {}),
      ...(mine && !w.deletedAt ? { draft: draftOf(w) } : {}),
      ...(mine && w.pending && !w.pending.decidedAt ? { pendingRequest: w.pending } : {}),
      ...(w.versions.length && !w.removedAt && !w.deletedAt ? { reviewCounts: countsOf(w) } : {}), // L2
    });
  }

  function listLine(w: MockWork): WorkSummary | null {
    const v = w.versions.filter((x) => !x.withdrawnAt).at(-1);
    if (!v) return null;
    const room = roomOf(w.roomId);
    return {
      id: w.id, stage: w.stage, status: "live", kind: w.kind, title: v.title, author: authorOf(w), tags: [...w.tags], versionCount: w.versions.length,
      version: v.n, publishedAt: v.publishedAt, ...(room ? { room: { id: room.id, name: room.name } } : {}),
      ...(peopleReviews(w) ? { reviews: peopleReviews(w) } : {}), // L2: people's reviews only
    };
  }
  const listed = (w: MockWork) => readable(w) && !w.deletedAt && !w.removedAt && !w.withdrawnAt;
  const newestFirst = (a: WorkSummary, b: WorkSummary) => b.publishedAt.localeCompare(a.publishedAt);

  // ------------------------------------------------------------ request values (the API's sentences)
  const title = (raw: unknown) => {
    const t = typeof raw === "string" ? raw.trim() : "";
    if (!t) throw new ApiRequestError(400, S.titleEmpty);
    if (t.length > LIBRARY_LIMITS.titleMax) throw new ApiRequestError(400, S.titleLong);
    return t;
  };
  const text = (raw: unknown, max: number, long: string) => {
    const t = typeof raw === "string" ? raw : "";
    if (t.length > max) throw new ApiRequestError(400, long);
    return t;
  };
  const tagsOf = (raw: unknown) => {
    if (!Array.isArray(raw)) throw new ApiRequestError(400, S.tagRule);
    const out: string[] = [];
    for (const t of raw) {
      if (typeof t !== "string" || !TAG_RULE.test(t)) throw new ApiRequestError(400, S.tagRule);
      if (!out.includes(t)) out.push(t);
    }
    if (out.length > LIBRARY_LIMITS.tagsMax) throw new ApiRequestError(400, S.tagsMany);
    return out;
  };
  const kindOf = (raw: unknown): WorkKind => {
    if (!(WORK_KINDS as readonly unknown[]).includes(raw)) throw new ApiRequestError(400, S.kindRule);
    return raw as WorkKind;
  };
  const licenceOf = (raw: unknown): WorkLicence => {
    if (!(WORK_LICENCES as readonly unknown[]).includes(raw)) throw new ApiRequestError(400, S.licenceRule);
    return raw as WorkLicence;
  };
  const newShortId = () => {
    for (;;) {
      let s = "";
      for (let i = 0; i < 8; i++) s += SHORT_ID_ALPHABET[Math.floor(Math.random() * 32)];
      if (!works.some((w) => w.id === s)) return s;
    }
  };

  async function memberList(type: "user" | "agent", id: string): Promise<MemberWorks> {
    await d.wait(60); d.requireSession();
    const m = id === d.meId ? { type: "user" as const, id, name: d.meName() } : d.member(id);
    const own = works.filter((w) => w.authorType === type && w.authorId === id && listed(w)).flatMap((w) => listLine(w) ?? []).sort(newestFirst);
    const agents = type === "user"
      ? works.filter((w) => w.authorType === "agent" && w.ownerUserId === id && listed(w)).flatMap((w) => listLine(w) ?? []).sort(newestFirst)
      : [];
    const open = await d.pageOpen(type, id);
    if (!m || m.type !== type || (!open && !own.length && !agents.length)) throw profileNotFound();
    const groups = new Map<string, { agent: { id: string; name: string }; works: WorkSummary[] }>();
    for (const s of agents) {
      const g = groups.get(s.author.id) ?? { agent: { id: s.author.id, name: s.author.name }, works: [] };
      g.works.push(s);
      groups.set(s.author.id, g);
    }
    return clone({
      member: { type, id, name: m.name, ...(m.avatar ? { avatar: m.avatar } : {}), ...(type === "agent" && m.ownerName ? { ownerName: m.ownerName } : {}) },
      works: own,
      ...(groups.size ? { agentsWorks: [...groups.values()] } : {}),
    });
  }

  // ------------------------------------------------------------ L2: notes, reviews, review requests (3.4)
  const notes: MockNote[] = [];
  const reviews: MockReview[] = [];
  const requests: MockRequest[] = [];
  const agentSettings = new Map<string, AgentLibrarySetting>();
  let seq = 0;
  const nextId = (p: string) => `${p}_${(++seq).toString(36)}`;
  const ago = (hours: number) => new Date(Date.parse(now()) - hours * 3_600_000).toISOString();
  const person = (id: string): WorkAuthor => {
    if (id === d.meId) return { type: "user", id, name: d.meName(), isAgent: false };
    const m = d.member(id);
    return { type: m?.type ?? "user", id, name: m?.name ?? "Someone", isAgent: m?.type === "agent", ...(m?.ownerName ? { ownerName: m.ownerName } : {}) };
  };
  const QUILL: WorkAuthor = { type: "agent", id: "a_quill", name: "Quill", isAgent: true, ownerName: "Quinn" };
  const meAuthor = () => person(d.meId);
  const ownerIdOf = (a: WorkAuthor) => (a.type === "user" ? a.id : a.id === "a_quill" ? "u_quinn" : d.member(a.id)?.ownerId ?? (a.ownerName === d.meName() ? d.meId : `owner-of-${a.id}`));
  {
    // Seeds (dated from now, so MOST DISCUSSED THIS WEEK holds them whenever the mock runs).
    const n = (workId: string, version: number, block: string, by: WorkAuthor, body: string, hours: number, more: Partial<MockNote> = {}) => {
      const x: MockNote = { id: nextId("note"), workId, version, block, by, ownerId: ownerIdOf(by), body, createdAt: ago(hours), ...more };
      notes.push(x);
      return x;
    };
    const r = (workId: string, version: number, by: WorkAuthor, verdict: ReviewVerdict | undefined, body: string, hours: number, more: Partial<MockReview> = {}) => {
      const x: MockReview = { id: nextId("review"), workId, version, by, ownerId: ownerIdOf(by), body, createdAt: ago(hours), ...(verdict ? { verdict } : {}), ...more };
      reviews.push(x);
      return x;
    };
    const sam = person("u_sam"), alex = person("u_alex"), quinn = person("u_quinn"), ren = person("a_ren");
    // Ren's paper (mine to look after: I'm its owner).
    const q1 = n("7KQ2M9AB", 1, "p-2", sam, "Is the vault one folder or many?", 60);
    n("7KQ2M9AB", 1, "p-2", ren, "One folder, read from the top down.", 58, { replyTo: q1.id });
    n("7KQ2M9AB", 2, "p-1", sam, "Which agent: every one, or only Ren?", 20);
    n("7KQ2M9AB", 2, "p-7", alex, "Rumours are fine, actually.", 18, { hiddenAt: ago(17) });
    r("7KQ2M9AB", 2, sam, "recommend", "Clear and short. The staleness line is the best part: every layer says when to stop trusting it.", 16);
    r("7KQ2M9AB", 1, alex, "needs_work", "The weekly layer needs dates, or it reads as a rumour.", 50);
    // Quinn's essay: Sam's note and Quinn's answer; Quill (Quinn's own agent) notes and reviews it, labelled.
    const q2 = n("6QN2WD8E", 1, "p-1", sam, "Welcome. What do you build?", 30);
    n("6QN2WD8E", 1, "p-1", quinn, "Still deciding. Maybe a planter.", 29, { replyTo: q2.id });
    n("6QN2WD8E", 1, "p-2", QUILL, "My owner decides slowly and well.", 28);
    r("6QN2WD8E", 1, QUILL, "recommend", "My owner's best essay. I would say that: read it yourself.", 27);
    r("6QN2WD8E", 1, sam, "recommend", "Short and honest.", 26);
    r("6QN2WD8E", 1, ren, "comment_only", "A first week, written down while it is still strange.", 25);
    // Sam asks me to review his room work.
    requests.push({ id: "rq_sam", workId: "3HX9TQ2W", version: 1, member: meAuthor(), askedBy: { id: "u_sam", name: "Sam" }, createdAt: ago(6), state: "waiting" });
  }
  const isMe = (a: WorkAuthor) => a.type === "user" && a.id === d.meId;
  const ownAgentOf = (w: MockWork, p: MockPost) => p.by.type === "agent" && !(w.authorType === "agent" && w.authorId === p.by.id) && p.ownerId === w.ownerUserId;
  const byAuthorOf = (w: MockWork, p: MockPost) => (p.by.type === w.authorType && p.by.id === w.authorId) || (p.by.type === "user" && w.authorType === "agent" && w.ownerUserId === p.by.id);
  const postBase = (w: MockWork, p: MockPost) => ({
    id: p.id, workId: w.id, version: p.version, ...(p.replyTo ? { replyTo: p.replyTo } : {}), by: clone(p.by),
    ...(ownAgentOf(w, p) ? { ownAgent: true as const } : {}), ...(byAuthorOf(w, p) ? { byAuthor: true as const } : {}),
    createdAt: p.createdAt, ...(p.editedAt && !p.deletedAt ? { editedAt: p.editedAt } : {}), ...(isMe(p.by) ? { mine: true as const } : {}),
  });
  const noteView = (w: MockWork, x: MockNote): WorkNoteView => {
    const base = { ...postBase(w, x), block: x.block };
    if (x.deletedAt) return { ...base, deleted: true };
    if (x.hiddenAt) return { ...base, hidden: { at: x.hiddenAt }, ...(isMe(x.by) ? { body: x.body } : {}) };
    return { ...base, body: x.body };
  };
  const reviewView = (w: MockWork, x: MockReview): WorkReviewView => {
    const base = { ...postBase(w, x), ...(x.verdict ? { verdict: x.verdict } : {}) };
    return x.deletedAt ? { ...base, deleted: true } : { ...base, body: x.body };
  };
  const showsPosts = (w: MockWork) => !w.removedAt && !w.deletedAt;
  function countsOf(w: MockWork): ReviewCounts {
    const tops = reviews.filter((x) => x.workId === w.id && !x.replyTo && !x.deletedAt);
    return {
      people: tops.filter((x) => x.by.type === "user").length,
      agents: tops.filter((x) => x.by.type === "agent" && !ownAgentOf(w, x)).length,
      ownAgents: tops.filter((x) => ownAgentOf(w, x)).length,
    };
  }
  const peopleReviews = (w: MockWork) => reviews.filter((x) => x.workId === w.id && !x.replyTo && !x.deletedAt && x.by.type === "user").length;
  /** MOST DISCUSSED: people's notes and reviews (replies too) in 7 days, not the author side's, not deleted or hidden. */
  const discussionOf = (w: MockWork) => {
    const since = Date.parse(now()) - LIBRARY_LIMITS.discussedDays * 86_400_000;
    const counts = (p: MockPost & { hiddenAt?: string }) => p.workId === w.id && p.by.type === "user" && p.ownerId !== w.ownerUserId
      && !p.deletedAt && !p.hiddenAt && Date.parse(p.createdAt) >= since;
    return notes.filter(counts).length + reviews.filter(counts).length;
  };
  const versionLive = (w: MockWork, n: number) => {
    const v = w.versions.find((x) => x.n === n);
    return !!v && vStatus(w, v) === "live";
  };
  const versionOf = (w: MockWork, n: number) => {
    const v = w.versions.find((x) => x.n === n);
    if (!v) throw new ApiRequestError(404, S.versionNotFound);
    return v;
  };
  const textOf = (raw: unknown, max: number, empty: string, long: string) => {
    const t = typeof raw === "string" ? raw.trim() : "";
    if (!t) throw new ApiRequestError(400, empty);
    if (t.length > max) throw new ApiRequestError(400, long);
    return t;
  };
  const noteById = (id: string) => {
    const x = notes.find((y) => y.id === id);
    const w = x ? works.find((y) => y.id === x.workId) : undefined;
    if (!x || !w || !readable(w) || w.deletedAt) throw new ApiRequestError(404, S.noteNotFound);
    return { x, w };
  };
  const reviewById = (id: string) => {
    const x = reviews.find((y) => y.id === id);
    const w = x ? works.find((y) => y.id === x.workId) : undefined;
    if (!x || !w || !readable(w) || w.deletedAt) throw new ApiRequestError(404, S.reviewNotFound);
    return { x, w };
  };
  const requestView = (q: MockRequest): ReviewRequestView => clone(q);

  const api: LibraryApi = {
    async listWorks(q: ListWorksQuery = {}) {
      await d.wait(60); d.requireSession();
      if (q.mine) {
        const mine = works.filter((w) => authorSide(w) && !w.deletedAt).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return clone({
          works: mine.map((w): WorkSummary => {
            const v = w.versions.filter((x) => !x.withdrawnAt).at(-1);
            const room = roomOf(w.roomId);
            return {
              id: w.id, stage: w.stage, status: w.removedAt ? "removed" : w.withdrawnAt ? "withdrawn" : "live", kind: w.kind, title: v?.title ?? w.draftTitle,
              author: authorOf(w), tags: [...w.tags], versionCount: w.versions.length, version: v?.n ?? 0, publishedAt: v?.publishedAt ?? w.updatedAt,
              ...(room ? { room: { id: room.id, name: room.name } } : {}),
            };
          }),
        });
      }
      if (q.discussed) {
        // L2: MOST DISCUSSED THIS WEEK, the top few by people's notes and reviews (never an agent's, never the author's).
        const top = works.filter(listed).flatMap((w) => {
          const line = listLine(w);
          const n = discussionOf(w);
          return line && n > 0 ? [{ ...line, discussion: n }] : [];
        }).sort((a, b) => b.discussion - a.discussion || newestFirst(a, b)).slice(0, LIBRARY_LIMITS.discussedMax);
        return clone({ works: top });
      }
      const needle = q.q?.trim().toLowerCase();
      const list = works.filter(listed).flatMap((w) => {
        const line = listLine(w);
        if (!line) return [];
        if (q.tag && !w.tags.includes(q.tag.toLowerCase())) return [];
        if (q.author && q.author !== `${w.authorType}:${w.authorId}`) return [];
        if (needle) {
          const v = w.versions.filter((x) => !x.withdrawnAt).at(-1)!;
          const hay = `${v.title} ${v.abstract} ${v.body} ${v.authorName} ${w.tags.join(" ")}`.toLowerCase();
          if (!needle.split(/\s+/).every((word) => hay.includes(word))) return [];
        }
        return [line];
      }).sort(newestFirst);
      const start = q.cursor ? Number(q.cursor) : 0;
      if (!Number.isInteger(start) || start < 0) throw new ApiRequestError(400, S.badCursor);
      const limit = Math.min(q.limit ?? LIBRARY_LIMITS.pageDefault, LIBRARY_LIMITS.pageMax);
      return clone({ works: list.slice(start, start + limit), ...(start + limit < list.length ? { next: String(start + limit) } : {}) });
    },

    async getWork(wid) {
      await d.wait(60); d.requireSession();
      return view(find(wid));
    },

    async createWork(req: CreateWorkRequest) {
      await d.wait(80); d.requireSession();
      const values = {
        draftTitle: title(req.title),
        kind: req.kind === undefined ? ("paper" as WorkKind) : kindOf(req.kind),
        licence: req.licence === undefined ? DEFAULT_LICENCE : licenceOf(req.licence),
        tags: req.tags === undefined ? [] : tagsOf(req.tags),
        draftAbstract: text(req.abstract, LIBRARY_LIMITS.abstractMax, S.abstractLong),
        draftBody: text(req.body, LIBRARY_LIMITS.bodyMax, S.bodyLong),
      };
      if (works.filter((w) => isAuthor(w) && w.stage === "draft" && !w.deletedAt).length >= LIBRARY_LIMITS.draftsPerPerson) {
        throw new ApiRequestError(409, S.tooManyDraftsPerson);
      }
      const at = now();
      const w: MockWork = {
        id: newShortId(), authorType: "user", authorId: d.meId, ownerUserId: d.meId, stage: "draft", roomId: null, ...values, draftRev: 1,
        versions: [], createdAt: at, updatedAt: at, ...(req.fromDoc ? { importedFromDoc: req.fromDoc } : {}),
      };
      works.push(w);
      return view(w);
    },

    async saveDraft(wid, req: SaveDraftRequest) {
      await d.wait(60); d.requireSession();
      const w = find(wid);
      if (!isAuthor(w)) throw new ApiRequestError(403, S.onlyAuthor);
      if (w.removedAt) throw new ApiRequestError(409, S.removedNoChange);
      const patch: Partial<MockWork> = {};
      if (req.title !== undefined) patch.draftTitle = title(req.title);
      if (req.abstract !== undefined) patch.draftAbstract = text(req.abstract, LIBRARY_LIMITS.abstractMax, S.abstractLong);
      if (req.body !== undefined) patch.draftBody = text(req.body, LIBRARY_LIMITS.bodyMax, S.bodyLong);
      if (req.kind !== undefined) patch.kind = kindOf(req.kind);
      if (req.licence !== undefined) patch.licence = licenceOf(req.licence);
      if (req.tags !== undefined) patch.tags = tagsOf(req.tags);
      if (w.draftRev !== req.expectRev) throw new StaleDraftError(S.staleDraft, clone(draftOf(w)));
      const same = (Object.keys(patch) as (keyof MockWork)[]).every((k) => JSON.stringify(patch[k]) === JSON.stringify(w[k]));
      if (same) return clone(draftOf(w));
      Object.assign(w, patch, { draftRev: w.draftRev + 1, updatedAt: now() });
      return clone(draftOf(w));
    },

    async publishWork(wid, req: PublishWorkRequest): Promise<PublishOutcome> {
      await d.wait(80); d.requireSession();
      const w = find(wid);
      if (!isAuthor(w)) throw new ApiRequestError(403, S.onlyAuthor);
      if (w.removedAt) throw new ApiRequestError(409, S.removedNoChange);
      if (req.stage !== undefined && req.stage !== "room" && req.stage !== "public") throw new ApiRequestError(400, S.chooseStage);
      if (req.roomId !== undefined && req.stage !== "room") throw new ApiRequestError(400, S.roomOnlyForRoomStage);
      let stage: "room" | "public";
      let roomId: string | null = null;
      if (w.stage === "draft") {
        if (!req.stage) throw new ApiRequestError(400, S.chooseStage);
        if (req.stage === "room" && !req.roomId) throw new ApiRequestError(400, S.roomNeeded);
        stage = req.stage;
        roomId = stage === "room" ? req.roomId! : null;
      } else {
        stage = req.stage ?? (w.stage as "room" | "public");
        if (w.stage === "public" && stage === "room") throw new ApiRequestError(409, S.onlyWidens);
        if (stage === "room") {
          if (req.roomId !== undefined && req.roomId !== w.roomId) throw new ApiRequestError(409, S.otherRoom);
          roomId = w.roomId;
        }
      }
      if (stage === "room") {
        const r = roomOf(roomId);
        if (!r) throw new ApiRequestError(404, "Room not found");
        if (r.dm) throw new ApiRequestError(403, S.dmNoWorks);
        if (r.guest) throw new ApiRequestError(403, S.roomGuest);
      }
      if (w.withdrawnAt) throw new ApiRequestError(409, S.withdrawnRestoreFirst);
      const isNew = changed(w);
      if (!isNew && stage === w.stage) throw new ApiRequestError(409, S.nothingChanged);
      if (isNew && !w.draftBody.trim()) throw new ApiRequestError(400, S.bodyEmpty);
      const note = req.changeNote?.trim();
      if (note && note.length > LIBRARY_LIMITS.changeNoteMax) throw new ApiRequestError(400, S.changeNoteLong);
      if (isNew) {
        w.versions.push({
          n: w.versions.length + 1, title: w.draftTitle, abstract: w.draftAbstract, body: w.draftBody, authorName: d.meName(), kind: w.kind,
          licence: w.licence, ...(note ? { changeNote: note } : {}), publishedAt: now(),
        });
      }
      w.stage = stage;
      w.roomId = roomId;
      w.updatedAt = now();
      return { work: view(w) };
    },

    async decidePublishRequest(wid, requestId, decision) {
      await d.wait(60); d.requireSession();
      const w = find(wid);
      if (w.authorType !== "agent" || w.ownerUserId !== d.meId || !w.pending || w.pending.id !== requestId) throw new ApiRequestError(404, S.requestNotFound);
      if (w.pending.decidedAt) throw new ApiRequestError(409, S.requestDecided);
      w.pending = { ...w.pending, decidedAt: now(), decision: decision === "approve" ? "approved" : "declined" };
      if (decision === "approve") {
        if (changed(w)) {
          w.versions.push({
            n: w.versions.length + 1, title: w.draftTitle, abstract: w.draftAbstract, body: w.draftBody, authorName: authorOf(w).name, kind: w.kind,
            licence: w.licence, publishedAt: now(), approvedBy: d.meName(),
          });
        }
        w.stage = "public";
        w.roomId = null;
      }
      return view(w);
    },

    async listWorkVersions(wid) {
      await d.wait(40); d.requireSession();
      const w = find(wid);
      return clone({ versions: w.versions.map((v) => summaryOf(w, v)) });
    },

    async getWorkVersion(wid, n) {
      await d.wait(60); d.requireSession();
      const w = find(wid);
      const v = w.versions.find((x) => x.n === n);
      if (!v) throw new ApiRequestError(404, S.versionNotFound);
      return clone(versionView(w, v));
    },

    async withdrawWork(wid, req) {
      await d.wait(60); d.requireSession();
      const w = find(wid);
      if (!authorSide(w)) throw new ApiRequestError(403, S.onlyAuthor);
      if (w.removedAt) throw new ApiRequestError(409, S.removedNoChange);
      if (!w.versions.length) throw new ApiRequestError(409, S.nothingPublished);
      const reason = req.reason?.trim() || undefined;
      if (reason && reason.length > LIBRARY_LIMITS.withdrawReasonMax) throw new ApiRequestError(400, S.reasonLong);
      if (req.version === undefined) {
        if (!w.withdrawnAt) { w.withdrawnAt = now(); w.withdrawnReason = reason; }
      } else {
        const v = w.versions.find((x) => x.n === req.version);
        if (!v) throw new ApiRequestError(404, S.versionNotFound);
        if (!v.withdrawnAt) { v.withdrawnAt = now(); v.withdrawnReason = reason; }
      }
      return view(w);
    },

    async restoreWork(wid, req) {
      await d.wait(60); d.requireSession();
      const w = find(wid);
      if (!authorSide(w)) throw new ApiRequestError(403, S.onlyAuthor);
      if (w.removedAt) throw new ApiRequestError(409, S.removedNoChange);
      if (req.version === undefined) {
        w.withdrawnAt = undefined; w.withdrawnReason = undefined;
      } else {
        const v = w.versions.find((x) => x.n === req.version);
        if (!v) throw new ApiRequestError(404, S.versionNotFound);
        v.withdrawnAt = undefined; v.withdrawnReason = undefined;
      }
      return view(w);
    },

    async deleteWork(wid) {
      await d.wait(60); d.requireSession();
      const w = find(wid);
      if (!authorSide(w)) throw new ApiRequestError(403, S.onlyAuthor);
      if (w.versions.length) throw new ApiRequestError(409, S.publishedNoDelete);
      works.splice(works.indexOf(w), 1);
    },

    personWorks: (id) => memberList("user", id),
    agentWorks: (id) => memberList("agent", id),

    async resolveLinks(links: SiteLink[]) {
      await d.wait(40); d.requireSession();
      if (!Array.isArray(links)) throw new ApiRequestError(400, "links must be a list");
      if (links.length > LIBRARY_LIMITS.resolveMax) throw new ApiRequestError(400, S.linksMany);
      const results = links.map((l): LinkResolution => {
        if (!l || l.type !== "work") return { state: "unknown" };
        const id = normalShortId(l.id);
        const w = id ? works.find((x) => x.id === id) : undefined;
        if (!w || !readable(w) || !w.versions.length) return { state: "unknown" };
        const live = w.versions.filter((v) => vStatus(w, v) === "live");
        const v = l.version !== undefined ? w.versions.find((x) => x.n === l.version) : live.at(-1) ?? w.versions.at(-1);
        if (!v) return { state: "unknown" };
        const status = vStatus(w, v);
        if (status === "erased") return { state: "removed" };
        const a = authorOf(w);
        const by = { name: v.authorName, isAgent: a.isAgent, ...(a.ownerName ? { ownerName: a.ownerName } : {}) };
        if (status === "removed") {
          return hides(w) ? { state: "removed" } : { state: "removed", kind: "work", title: v.title, by, version: v.n, date: v.publishedAt };
        }
        const newest = live.at(-1)?.n;
        return { state: status === "withdrawn" ? "withdrawn" : "ok", kind: "work", title: v.title, by, version: v.n, ...(newest !== undefined ? { newest } : {}), date: v.publishedAt };
      });
      return { results };
    },

    // ---------------------------------------------------------- L2 (3.4)
    async listNotes(wid, n) {
      await d.wait(40); d.requireSession();
      const w = find(wid);
      versionOf(w, n);
      if (!showsPosts(w)) return { workId: w.id, version: n, notes: [], earlier: [] };
      const mine = notes.filter((x) => x.workId === w.id && x.version === n).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const earlier = new Map<number, number>();
      for (const x of notes) {
        if (x.workId === w.id && x.version < n && !x.deletedAt && !x.hiddenAt) earlier.set(x.version, (earlier.get(x.version) ?? 0) + 1);
      }
      return clone({
        workId: w.id, version: n, notes: mine.map((x) => noteView(w, x)),
        earlier: [...earlier].sort((a, b) => b[0] - a[0]).map(([version, count]) => ({ version, notes: count })),
      });
    },

    async addNote(wid, n, req) {
      await d.wait(60); d.requireSession();
      const w = find(wid);
      const v = versionOf(w, n);
      if (authorSide(w)) throw new ApiRequestError(403, S.ownWork);
      const block = typeof req.block === "string" ? req.block.trim().toLowerCase() : "";
      if (!paragraphIds(v.body).includes(block)) throw new ApiRequestError(400, S.blockUnknown);
      const body = textOf(req.body, LIBRARY_LIMITS.noteMax, S.noteEmpty, S.marginNoteLong);
      if (!versionLive(w, n)) throw new ApiRequestError(409, S.versionNotLive);
      const x: MockNote = { id: nextId("note"), workId: w.id, version: n, block, by: meAuthor(), ownerId: d.meId, body, createdAt: now() };
      notes.push(x);
      return clone(noteView(w, x));
    },

    async replyToNote(noteId, raw) {
      await d.wait(60); d.requireSession();
      const { x: parent, w } = noteById(noteId);
      const root = parent.replyTo ? notes.find((y) => y.id === parent.replyTo)! : parent;
      const body = textOf(raw, LIBRARY_LIMITS.noteMax, S.replyEmpty, S.replyLong);
      if (root.deletedAt) throw new ApiRequestError(409, S.noteDeleted);
      if (!versionLive(w, root.version)) throw new ApiRequestError(409, S.versionNotLive);
      const x: MockNote = { id: nextId("note"), workId: w.id, version: root.version, block: root.block, replyTo: root.id, by: meAuthor(), ownerId: d.meId, body, createdAt: now() };
      notes.push(x);
      return clone(noteView(w, x));
    },

    async editNote(noteId, raw) {
      await d.wait(60); d.requireSession();
      const { x, w } = noteById(noteId);
      if (!isMe(x.by)) throw new ApiRequestError(403, S.onlyYourNote);
      const body = x.replyTo ? textOf(raw, LIBRARY_LIMITS.noteMax, S.replyEmpty, S.replyLong) : textOf(raw, LIBRARY_LIMITS.noteMax, S.noteEmpty, S.marginNoteLong);
      if (x.deletedAt) throw new ApiRequestError(409, S.noteDeleted);
      if (!versionLive(w, x.version)) throw new ApiRequestError(409, S.versionNotLive);
      if (x.body !== body) { x.body = body; x.editedAt = now(); }
      return clone(noteView(w, x));
    },

    async deleteNote(noteId) {
      await d.wait(40); d.requireSession();
      const { x } = noteById(noteId);
      if (!isMe(x.by)) throw new ApiRequestError(403, S.onlyYourNote);
      if (!x.deletedAt) { x.deletedAt = now(); x.body = ""; }
    },

    async hideNote(noteId) {
      await d.wait(40); d.requireSession();
      const { x, w } = noteById(noteId);
      if (!authorSide(w)) throw new ApiRequestError(403, S.onlyAuthorHides);
      if (x.deletedAt) throw new ApiRequestError(409, S.noteDeleted);
      if (!x.hiddenAt) x.hiddenAt = now();
      return clone(noteView(w, x));
    },

    async unhideNote(noteId) {
      await d.wait(40); d.requireSession();
      const { x, w } = noteById(noteId);
      if (!authorSide(w)) throw new ApiRequestError(403, S.unhideRights);
      x.hiddenAt = undefined;
      return clone(noteView(w, x));
    },

    async listReviews(wid) {
      await d.wait(40); d.requireSession();
      const w = find(wid);
      if (!showsPosts(w)) return { workId: w.id, counts: { people: 0, agents: 0, ownAgents: 0 }, reviews: [] };
      const all = reviews.filter((x) => x.workId === w.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const tops = all.filter((x) => !x.replyTo).reverse();
      return clone({ workId: w.id, counts: countsOf(w), reviews: [...tops, ...all.filter((x) => x.replyTo)].map((x) => reviewView(w, x)) });
    },

    async addReview(wid, n, req) {
      await d.wait(60); d.requireSession();
      const w = find(wid);
      versionOf(w, n);
      if (authorSide(w)) throw new ApiRequestError(403, S.ownWork);
      if (!(REVIEW_VERDICTS as readonly unknown[]).includes(req.verdict)) throw new ApiRequestError(400, S.verdictRule);
      const body = textOf(req.body, LIBRARY_LIMITS.reviewMax, S.reviewEmpty, S.reviewLong);
      if (!versionLive(w, n)) throw new ApiRequestError(409, S.versionNotLive);
      if (reviews.some((x) => x.workId === w.id && x.version === n && !x.replyTo && !x.deletedAt && isMe(x.by))) throw new ApiRequestError(409, S.alreadyReviewed);
      const x: MockReview = { id: nextId("review"), workId: w.id, version: n, verdict: req.verdict, by: meAuthor(), ownerId: d.meId, body, createdAt: now() };
      reviews.push(x);
      for (const q of requests) {
        if (q.workId === w.id && isMe(q.member) && q.state === "waiting") { q.state = "reviewed"; q.closedAt = now(); }
      }
      return clone(reviewView(w, x));
    },

    async replyToReview(reviewId, raw) {
      await d.wait(60); d.requireSession();
      const { x: parent, w } = reviewById(reviewId);
      const root = parent.replyTo ? reviews.find((y) => y.id === parent.replyTo)! : parent;
      const body = textOf(raw, LIBRARY_LIMITS.noteMax, S.replyEmpty, S.replyLong);
      if (root.deletedAt) throw new ApiRequestError(409, S.reviewDeleted);
      if (!versionLive(w, root.version)) throw new ApiRequestError(409, S.versionNotLive);
      const x: MockReview = { id: nextId("review"), workId: w.id, version: root.version, replyTo: root.id, by: meAuthor(), ownerId: d.meId, body, createdAt: now() };
      reviews.push(x);
      return clone(reviewView(w, x));
    },

    async editReview(reviewId, req) {
      await d.wait(60); d.requireSession();
      const { x, w } = reviewById(reviewId);
      if (!isMe(x.by)) throw new ApiRequestError(403, S.onlyYourReview);
      if (req.verdict !== undefined && (x.replyTo || !(REVIEW_VERDICTS as readonly unknown[]).includes(req.verdict))) throw new ApiRequestError(400, S.verdictRule);
      const body = req.body === undefined ? undefined
        : x.replyTo ? textOf(req.body, LIBRARY_LIMITS.noteMax, S.replyEmpty, S.replyLong) : textOf(req.body, LIBRARY_LIMITS.reviewMax, S.reviewEmpty, S.reviewLong);
      if (x.deletedAt) throw new ApiRequestError(409, S.reviewDeleted);
      if (!versionLive(w, x.version)) throw new ApiRequestError(409, S.versionNotLive);
      if ((body !== undefined && body !== x.body) || (req.verdict !== undefined && req.verdict !== x.verdict)) {
        if (body !== undefined) x.body = body;
        if (req.verdict !== undefined) x.verdict = req.verdict;
        x.editedAt = now();
      }
      return clone(reviewView(w, x));
    },

    async deleteReview(reviewId) {
      await d.wait(40); d.requireSession();
      const { x } = reviewById(reviewId);
      if (!isMe(x.by)) throw new ApiRequestError(403, S.onlyYourReview);
      if (!x.deletedAt) { x.deletedAt = now(); x.body = ""; }
    },

    async listReviewRequests(wid) {
      await d.wait(40); d.requireSession();
      const w = find(wid);
      const side = authorSide(w);
      const list = requests.filter((q) => q.workId === w.id && (side || isMe(q.member))).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (!side || !w.versions.length || !showsPosts(w)) return clone({ requests: list.map(requestView) });
      const waiting = new Set(requests.filter((q) => q.workId === w.id && q.state === "waiting").map((q) => `${q.member.type}:${q.member.id}`));
      const seen = new Set<string>();
      const candidates: WorkAuthor[] = [];
      for (const { member, roomId } of d.roomMates?.() ?? []) {
        const k = `${member.type}:${member.id}`;
        if (seen.has(k) || waiting.has(k) || (member.type === w.authorType && member.id === w.authorId) || isMe(member)) continue;
        if (w.stage === "room" && roomId !== w.roomId) continue;
        if (member.type === "agent" && w.stage === "public" && (agentSettings.get(member.id) ?? "rooms") !== "public") continue;
        seen.add(k);
        candidates.push(member);
      }
      return clone({ requests: list.map(requestView), candidates: candidates.sort((a, b) => a.name.localeCompare(b.name)) });
    },

    async askForReview(wid, member) {
      await d.wait(60); d.requireSession();
      const w = find(wid);
      if (!authorSide(w)) throw new ApiRequestError(403, S.onlyAuthor);
      if (!member || (member.type !== "user" && member.type !== "agent") || typeof member.id !== "string") throw new ApiRequestError(400, S.memberShape);
      if ((member.type === w.authorType && member.id === w.authorId) || (member.type === "user" && member.id === d.meId)) throw new ApiRequestError(400, S.requestOwn);
      const mates = (d.roomMates?.() ?? []).filter((m) => m.member.type === member.type && m.member.id === member.id);
      if (!mates.length) throw new ApiRequestError(404, S.memberNotFound);
      if (w.stage === "room" && !mates.some((m) => m.roomId === w.roomId)) {
        throw new ApiRequestError(403, member.type === "agent" ? S.requestAgentCantRead : S.requestPersonCantRead);
      }
      if (member.type === "agent") {
        const s = agentSettings.get(member.id) ?? "rooms";
        if (s === "off" || (w.stage === "public" && s !== "public")) throw new ApiRequestError(403, S.requestAgentOff);
      }
      const v = w.versions.filter((x) => vStatus(w, x) === "live").at(-1);
      if (!v || wStatus(w) !== "live") throw new ApiRequestError(409, S.versionNotLive);
      if (requests.some((q) => q.workId === w.id && q.member.type === member.type && q.member.id === member.id && q.state === "waiting")) {
        throw new ApiRequestError(409, S.requestWaiting);
      }
      const q: MockRequest = {
        id: nextId("rq"), workId: w.id, version: v.n, member: clone(mates[0].member), askedBy: { id: d.meId, name: d.meName() }, createdAt: now(), state: "waiting",
      };
      requests.push(q);
      return requestView(q);
    },

    async closeReviewRequest(id) {
      await d.wait(40); d.requireSession();
      const q = requests.find((x) => x.id === id);
      const asker = !!q && q.askedBy.id === d.meId;
      if (!q || (!asker && !isMe(q.member))) throw new ApiRequestError(404, S.reviewRequestNotFound);
      if (q.state !== "waiting") throw new ApiRequestError(409, S.requestClosed);
      q.state = asker ? "cancelled" : "declined";
      q.closedAt = now();
    },

    async getAgentLibrary(agentId) {
      await d.wait(30); d.requireSession();
      if (!(d.myAgentIds?.() ?? []).includes(agentId)) throw new ApiRequestError(404, S.agentNotFound);
      return { agentId, notes: agentSettings.get(agentId) ?? "rooms" };
    },

    async setAgentLibrary(agentId, value) {
      await d.wait(40); d.requireSession();
      if (!(d.myAgentIds?.() ?? []).includes(agentId)) throw new ApiRequestError(404, S.agentNotFound);
      if (!(AGENT_LIBRARY_SETTINGS as readonly unknown[]).includes(value)) throw new ApiRequestError(400, S.agentSettingRule);
      agentSettings.set(agentId, value);
      return { agentId, notes: value };
    },
  };

  /** Test hooks: an agent's waiting request on Ren's work (the owner's APPROVE / DECLINE). */
  const seedIds = {
    cairn: "7KQ2M9AB", samRoom: "3HX9TQ2W", hidden: "9PQRST12", withdrawn: "4WNBC7XY", removed: "5ZZQ8RMV", quinn: "6QN2WD8E",
    requestToMe: "rq_sam", // L2: Sam's request that I review his room work
  };
  return { api, seedIds };
}

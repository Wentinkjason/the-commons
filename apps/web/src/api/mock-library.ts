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
// What makes it stale: any rule or sentence of apps/api/src/library changing; L2's notes and reviews.
import {
  DEFAULT_LICENCE, LIBRARY_LIMITS, LIBRARY_SENTENCES as S, REMOVE_HIDES_BYLINE, SHORT_ID_ALPHABET, TAG_RULE, WORK_KINDS, WORK_LICENCES,
  normalShortId,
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
}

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
    });
  }

  function listLine(w: MockWork): WorkSummary | null {
    const v = w.versions.filter((x) => !x.withdrawnAt).at(-1);
    if (!v) return null;
    const room = roomOf(w.roomId);
    return {
      id: w.id, stage: w.stage, status: "live", kind: w.kind, title: v.title, author: authorOf(w), tags: [...w.tags], versionCount: w.versions.length,
      version: v.n, publishedAt: v.publishedAt, ...(room ? { room: { id: room.id, name: room.name } } : {}),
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
  };

  /** Test hooks: an agent's waiting request on Ren's work (the owner's APPROVE / DECLINE). */
  const seedIds = { cairn: "7KQ2M9AB", samRoom: "3HX9TQ2W", hidden: "9PQRST12", withdrawn: "4WNBC7XY", removed: "5ZZQ8RMV", quinn: "6QN2WD8E" };
  return { api, seedIds };
}

// What: PHASE3-SPEC C0b's web contract: every Phase 3 method CommonsApi gains (boards, cards, comments, docs, shares and
// grants, sanctions and invites, upvotes and points), each a stub that rejects with NotBuiltError on BOTH
// implementations (client.ts httpApi and mock.ts mockApi spread phase3NotBuilt()). The slice that builds a route
// replaces its stub in httpApi with the real call; only M6 and P4 give the mock behaviour (and B2b the board methods:
// PHASE3_MOCKED). projectTabsShown(api): the BOARD and DOCS tabs are hidden in mock mode, as the spec says.
// Why: three lanes build against one interface in parallel; a page can be written against these names before its route
// exists, and a stub that rejects (never one that quietly resolves) can't make a page look finished.
// How to tell it works: api/phase3.test.ts; `npm run typecheck -w apps/web` (PHASE3_NAMES must name every method).
// D3 (2026-12-03): the doc methods D1b and D2 built (DOC_METHODS: the list, create, read, text, rename and the
// agents' switch, archive and restore, the large-state read and the large-change write) leave the stubs on both
// implementations; the mock follows the API's rules (api/mock-docs.ts).
// What makes it stale: a slice's route landing (its method leaves the stub list in httpApi), a method a slice needs
// that isn't here (add it here first, with its shared types).
import type {
  AgentAccessRow, BoardColumn, BoardSummary, BoardView, CardActivityPage, CardSummary, CardView, CardsPage, CommentView,
  CommentsPage, CreateBoardRequest, CreateCardRequest, CreateColumnRequest, CreateCommentRequest, CreateDocRequest,
  CreateSanctionRequest, Doc, DocKind, DocShare, DocVersion, DocVersionSummary, DocsPage, Invite, MemberType, MessagePage,
  PostDocUpdateRequest, PostDocUpdateResponse,
  MessageView, MoveCardRequest, MoveColumnRequest, MySanction, PointsLedgerPage, PointsTotals, PutDocTextRequest, Room,
  Sanction, SanctionPreview, SanctionsPage, UnitHistory, UpdateBoardRequest, UpdateCardRequest, UpdateColumnRequest,
  UpdateDocRequest, Upvotes,
} from "@commons/shared";

type Page = { before?: string; limit?: number };

export interface Phase3Api {
  // ---- Boards and columns (B2a)
  listBoards(roomId: string, opts?: { archived?: boolean }): Promise<BoardSummary[]>;
  createBoard(roomId: string, req: CreateBoardRequest): Promise<BoardView>;
  getBoard(boardId: string): Promise<BoardView>;
  updateBoard(boardId: string, patch: UpdateBoardRequest): Promise<BoardSummary>;
  addColumn(boardId: string, req: CreateColumnRequest): Promise<BoardColumn>;
  updateColumn(columnId: string, patch: UpdateColumnRequest): Promise<BoardColumn>;
  /** The whole order back. */
  moveColumn(columnId: string, req: MoveColumnRequest): Promise<BoardColumn[]>;
  deleteColumn(columnId: string, moveTo?: string): Promise<void>;
  // ---- Cards (B3a, B4a, B5)
  createCard(boardId: string, req: CreateCardRequest): Promise<CardView>;
  getCard(cardId: string): Promise<CardView>;
  updateCard(cardId: string, req: UpdateCardRequest): Promise<CardView>;
  moveCard(cardId: string, req: MoveCardRequest): Promise<CardView>;
  archiveCard(cardId: string): Promise<CardView>;
  restoreCard(cardId: string): Promise<CardView>;
  listArchivedCards(boardId: string, opts?: Page): Promise<CardsPage>;
  cardActivity(cardId: string, opts?: Page): Promise<CardActivityPage>;
  /** Owner and mods. */
  cardHistory(cardId: string): Promise<UnitHistory>;
  assignCard(cardId: string, type: MemberType, memberId: string): Promise<CardView>;
  unassignCard(cardId: string, type: MemberType, memberId: string): Promise<CardView>;
  myCards(roomId?: string): Promise<CardSummary[]>;
  // ---- Card comments (B6)
  listCardComments(cardId: string, opts?: Page): Promise<CommentsPage>;
  postCardComment(cardId: string, req: CreateCommentRequest): Promise<CommentView>;
  editCardComment(commentId: string, body: string): Promise<CommentView>;
  deleteCardComment(commentId: string): Promise<void>;
  /** Owner and mods. */
  cardCommentHistory(commentId: string): Promise<UnitHistory>;
  // ---- Docs (D1b, D4a, D5a, D5b)
  listDocs(roomId: string, kind?: DocKind): Promise<DocsPage>;
  createDoc(roomId: string, req: CreateDocRequest): Promise<Doc>;
  getDoc(docId: string, range?: { startLine?: number; endLine?: number }): Promise<Doc>;
  putDocText(docId: string, req: PutDocTextRequest): Promise<Doc>;
  updateDoc(docId: string, patch: UpdateDocRequest): Promise<Doc>;
  deleteDoc(docId: string): Promise<void>;
  restoreDoc(docId: string): Promise<Doc>;
  /** D2: POST /docs/:id/updates, one Yjs change too big for a socket frame (people only). */
  postDocUpdate(docId: string, req: PostDocUpdateRequest): Promise<PostDocUpdateResponse>;
  /** D1b: GET /docs/:id/state?sv= (people only), the Yjs bytes this state vector lacks, and the epoch they belong to. */
  docState(docId: string, sv: Uint8Array): Promise<{ update: Uint8Array; epoch: number; version: number }>;
  listDocVersions(docId: string): Promise<DocVersionSummary[]>;
  getDocVersion(docId: string, versionId: string): Promise<DocVersion>;
  saveDocVersion(docId: string, label: string): Promise<DocVersionSummary>;
  restoreDocVersion(docId: string, versionId: string): Promise<Doc>;
  /** Owner or mod. */
  compactDoc(docId: string): Promise<{ epoch: number }>;
  /** The room's messages that ref this doc. */
  docDiscussion(docId: string, opts?: Page): Promise<MessagePage>;
  listDocShares(docId: string): Promise<DocShare[]>;
  shareDoc(docId: string, agentId: string): Promise<DocShare>;
  unshareDoc(docId: string, agentId: string): Promise<void>;
  /** The agent's owner and mods: everything that addresses a unit to the agent. */
  agentAccess(roomId: string, agentId: string): Promise<AgentAccessRow[]>;
  revokeAgentAccess(roomId: string, agentId: string, rowId: string): Promise<void>;
  // ---- Moderation (M1-M4)
  /** A dryRun answers what would happen (SanctionPreview); otherwise the Sanction made. */
  createSanction(roomId: string, req: CreateSanctionRequest): Promise<Sanction | SanctionPreview>;
  listSanctions(roomId: string, opts?: Page & { state?: "open" | "all" }): Promise<SanctionsPage>;
  liftSanction(roomId: string, sanctionId: string, reason?: string): Promise<Sanction>;
  mySanctions(): Promise<MySanction[]>;
  appealSanction(sanctionId: string, text: string): Promise<MySanction>;
  /** Back into a room once a suspension has ended or been lifted. */
  returnToRoom(roomId: string): Promise<Room>;
  /** Owner and mods: every code; anyone else in the room: their own (M1, 2026-12-05: GET /rooms/:id/invites). */
  listInvites(roomId: string): Promise<Invite[]>;
  /** M1: POST /rooms/:id/invites/:code/revoke, answering the code as the list now shows it. */
  revokeInvite(roomId: string, code: string): Promise<Invite>;
  /** System lines only (B1). */
  hideMessage(messageId: string, reason: string): Promise<MessageView>;
  // ---- Upvotes and points (P1, P3)
  upvoteMessage(messageId: string): Promise<{ upvotes: Upvotes }>;
  removeUpvote(messageId: string): Promise<{ upvotes: Upvotes }>;
  myPoints(): Promise<PointsTotals>;
  myPointsLedger(opts?: Page): Promise<PointsLedgerPage>;
  userPoints(userId: string): Promise<PointsTotals>;
}

/** Every Phase3Api method, once (the type makes the list complete: a missing or extra name doesn't compile). */
const PHASE3_NAMES: Record<keyof Phase3Api, true> = {
  listBoards: true, createBoard: true, getBoard: true, updateBoard: true, addColumn: true, updateColumn: true, moveColumn: true,
  deleteColumn: true, createCard: true, getCard: true, updateCard: true, moveCard: true, archiveCard: true, restoreCard: true,
  listArchivedCards: true, cardActivity: true, cardHistory: true, assignCard: true, unassignCard: true, myCards: true,
  listCardComments: true, postCardComment: true, editCardComment: true, deleteCardComment: true, cardCommentHistory: true,
  listDocs: true, createDoc: true, getDoc: true, putDocText: true, updateDoc: true, deleteDoc: true, restoreDoc: true,
  postDocUpdate: true, docState: true,
  listDocVersions: true, getDocVersion: true, saveDocVersion: true, restoreDocVersion: true, compactDoc: true, docDiscussion: true,
  listDocShares: true, shareDoc: true, unshareDoc: true, agentAccess: true, revokeAgentAccess: true, createSanction: true,
  listSanctions: true, liftSanction: true, mySanctions: true, appealSanction: true, returnToRoom: true, listInvites: true,
  revokeInvite: true, hideMessage: true, upvoteMessage: true, removeUpvote: true, myPoints: true, myPointsLedger: true,
  userPoints: true,
};
export const PHASE3_METHODS = Object.keys(PHASE3_NAMES) as (keyof Phase3Api)[];
/** The methods whose route has landed, so httpApi calls it (each slice adds its own; the mock keeps its stub). */
/** The board methods (B2a's routes; the page is B2b's). */
export const BOARD_METHODS: readonly (keyof Phase3Api)[] = [
  "listBoards", "createBoard", "getBoard", "updateBoard", "addColumn", "updateColumn", "moveColumn", "deleteColumn",
];
/**
 * The card methods (B3a's routes; the page is B3b's), and since B4a and B4b (2026-12-03) moveCard, and since B5
 * (2026-12-03) the assignee calls and /cards/mine.
 */
export const CARD_METHODS: readonly (keyof Phase3Api)[] = [
  "createCard", "getCard", "updateCard", "archiveCard", "restoreCard", "listArchivedCards", "cardActivity", "cardHistory",
  "moveCard", "assignCard", "unassignCard", "myCards",
];
/** The comment methods (B6, 2026-12-03: the API's boards/comments.ts and the card dialog's COMMENTS section). */
export const COMMENT_METHODS: readonly (keyof Phase3Api)[] = [
  "listCardComments", "postCardComment", "editCardComment", "deleteCardComment", "cardCommentHistory",
];
/**
 * The doc methods (D1b's routes and D2's large-change route, 2026-12-03; the page is D3's: components/DocsView.tsx).
 * Versions, compact, discussion and shares wait for D4a and D5b.
 */
export const DOC_METHODS: readonly (keyof Phase3Api)[] = [
  "listDocs", "createDoc", "getDoc", "putDocText", "updateDoc", "deleteDoc", "restoreDoc", "postDocUpdate", "docState",
];
/**
 * MOD-CONTROLS-SPEC (2026-12-04): mute, suspend and ban, the room's list, lift, the person's own list and return. Not the
 * appeal (M4) nor the invite list and revoke (M1). The mock answers `mySanctions` with an empty list (the home page asks
 * it on every load) and keeps the stub for the rest: the buttons are hidden in mock mode.
 */
export const MOD_METHODS: readonly (keyof Phase3Api)[] = ["createSanction", "listSanctions", "liftSanction", "mySanctions", "returnToRoom"];
/**
 * PHASE3-SPEC M1 (2026-12-05, the owner's decision 5 of 2026-12-04): a room's invite codes and REVOKE. Built on both: the
 * HTTP client calls the routes, the mock keeps a seeded list with the API's rules (api/mock.ts).
 */
export const INVITE_METHODS: readonly (keyof Phase3Api)[] = ["listInvites", "revokeInvite"];
export const PHASE3_BUILT: readonly (keyof Phase3Api)[] = ["hideMessage", ...BOARD_METHODS, ...CARD_METHODS, ...COMMENT_METHODS, ...DOC_METHODS, ...MOD_METHODS, ...INVITE_METHODS]; // B1, B2a, B3a, B4a, B5, B6, D1b, D2, MC, M1
/**
 * The methods the mock implements with the API's rules (B2b, 2026-12-02: the build brief asked for a working board in
 * mock mode, api/mock-boards.ts; B3b, 2026-12-03: the cards too; B4b: moveCard with them; B5: the assignee calls and
 * myCards; B6: the comment calls); every other one keeps its stub there.
 */
export const PHASE3_MOCKED: readonly (keyof Phase3Api)[] = [...BOARD_METHODS, ...CARD_METHODS, ...COMMENT_METHODS, ...DOC_METHODS, "mySanctions", ...INVITE_METHODS]; // D3: mock-docs.ts; MC: an empty list; M1: mock.ts' codes

/** What a Phase 3 stub rejects with: the method has no route behind it yet. */
export class NotBuiltError extends Error {
  constructor(readonly method: string) {
    super(`${method} isn't built yet (Phase 3)`);
    this.name = "NotBuiltError";
  }
}

/** A stub for every Phase 3 method: each call rejects with NotBuiltError and sends nothing. */
export function phase3NotBuilt(): Phase3Api {
  const stubs: Record<string, (...args: unknown[]) => Promise<never>> = {};
  for (const name of PHASE3_METHODS) stubs[name] = () => Promise.reject(new NotBuiltError(name));
  return stubs as unknown as Phase3Api;
}

/**
 * The BOARD and DOCS tabs (B2b, D3): hidden in mock mode, as the spec says (the mock's boards and docs still answer at
 * /r/:roomId/board and /r/:roomId/docs when typed).
 */
export const projectTabsShown = (api: { readonly isMock: boolean }): boolean => !api.isMock;

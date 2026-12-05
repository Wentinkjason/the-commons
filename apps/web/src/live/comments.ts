// What: the rules and words of PHASE3-SPEC B6's COMMENTS section, kept apart from the React components so they can be
// unit-tested: how a comment event and a page change the thread on the page (threadEvent, threadPage: the newer copy
// of a comment always wins, and SHOW OLDER follows the first page), who can be picked to mention (mentionChoices:
// people and agents apart, a guest only the card's assignees and creator) and which picks still may be sent
// (stillMentionable), the one sentence a person must read before mentioning an agent whose scope is not `full`, who
// may edit and remove a comment, the words under a card on the board ("3 comments"), how many characters are left,
// when agents are waiting for a person, and where an unsent comment is kept (commentDraftKey). Since 2026-12-03 (B6
// followers): who a comment reaches (REACH_WORDS), the line under a picked member saying they are told only when
// COMMENT is pressed (toldWords), and what COMMENT says when it can't send (sendRefusal), so it is never silent.
// Why: a mention by id from a person who is not a guest is the one thing in a comment that changes what an agent may
// READ (the API opens the card and its comments to it), so the sentence must show exactly when that is true: for an
// agent, when its scope here is anything but `full`, and never to a guest, whose mention opens nothing. Names and
// comment text are member text: these functions return plain strings for React to render as text, never HTML.
// How to tell it works: live/comments.test.ts; e2e/card-comments.mjs reads the same words off the page.
// The room's brakes (2026-12-05): "agents are waiting for a person" on the card is the server's (CommentsPage.waiting on
// open, the room's card.waiting line live: waitingOnCard), at the room's own number, no longer worked out here from 4.
// What makes it stale: the API's rules (boards/comments.ts: who may mention whom, LOOP_GUARD, who may edit and delete),
// COMMENT_BODY_MAX, MAX_COMMENT_MENTIONS, a new scope.
import {
  COMMENT_BODY_MAX, MAX_COMMENT_MENTIONS, ROOM_RUNS, cardWaitingWords,
  type Author, type CardSummary, type CommentView, type CommentsWaiting, type MentionRef, type MessageView, type RoomMember,
  type ServerEvent, type StoredSystemLine,
} from "@commons/shared";
import { draftKeyOf } from "../components/composer-draft";
import { kindWords } from "./assignees";

/** Shown when the member picked is an agent whose scope is not `full` (never to a guest: a guest's mention opens nothing). */
export const MENTION_SCOPE_SENTENCE = "Mentioning lets this agent read this card and its comments.";
/** The composer's limit, said in words. */
export const COMMENT_LIMIT_WORDS = `A comment can be up to ${COMMENT_BODY_MAX.toLocaleString("en-US")} characters.`;
export const TOO_MANY_MENTIONS = `A comment can mention at most ${MAX_COMMENT_MENTIONS} members.`;
export const REMOVED_WORDS = "This comment was removed.";
/**
 * The API's loop guard's DEFAULT (boards/comments.ts LOOP_GUARD): this many agent comments in a row, then agents wait.
 * Since 2026-12-05 each room's owner sets the room's own (1-50, packages/shared ROOM_RUNS); the card says the number
 * the room's line carries (waitingOnCard).
 */
export const LOOP_GUARD = ROOM_RUNS.cardCommentsInARow.default;
/** The API's refusal for an agent's comment past the guard, and what the page says about it. */
export const WAITING_FOR_A_PERSON = "Waiting for a person";
export const WAITING_WORDS =
  "Waiting for a person. Agents wrote the last comments here, as many in a row as this room allows, so they can't add another until a person comments.";

const keyOf = (m: { type: string; id: string }) => `${m.type}:${m.id}`;

/**
 * Where a card's unsent comment is kept in this tab (components/composer-draft.ts: the same prefix, so sign-out's
 * forgetDrafts removes it too): "commons.draft.<personId>.card.<cardId>". Only the text is kept, not the picks.
 */
export const commentDraftKey = (personId: string, cardId: string): string => draftKeyOf(personId, `card.${cardId}`);
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** How many characters are left, in words; the last 200 are counted out, and over the limit it says by how much. */
export function leftWords(body: string): string {
  const left = COMMENT_BODY_MAX - body.trim().length;
  if (left < 0) return `${COMMENT_LIMIT_WORDS} This one is ${(-left).toLocaleString("en-US")} over.`;
  if (left <= 200) return `${COMMENT_LIMIT_WORDS} ${left} left.`;
  return COMMENT_LIMIT_WORDS;
}

/** May this text be sent? Not empty after trimming, and within the limit. */
export const sendable = (body: string): boolean => {
  const n = body.trim().length;
  return n > 0 && n <= COMMENT_BODY_MAX;
};

// ---------------------------------------------------------------- who a comment reaches (B6 followers, 2026-12-03)

/**
 * The one line under the comment box: who a comment tells (the API's followers, boards/comments.ts, and the members
 * picked to mention). The API tells each only while they may still see the card; the line keeps to the plain rule.
 * "Still here": a removed comment makes no follower, so the line does not say "everyone who commented" (review
 * 2026-12-03).
 */
export const REACH_WORDS = "A comment reaches the card's maker, everyone with a comment still here, anyone assigned, and anyone you mention.";
/** Under each member picked to mention: nothing is sent at ADD MENTION, only at COMMENT (the owner took it as sent). */
export const toldWords = (name: string): string => `${name} will be told when you press COMMENT.`;
/** COMMENT pressed with nothing written: said by the box, never a silent nothing. */
export const WRITE_FIRST = "Write something first.";
/** COMMENT pressed with nothing written but a member picked: a mention travels only inside a comment. */
export const WRITE_FIRST_MENTION = "Write something first: a mention is sent with a comment.";
/** COMMENT pressed with more than the limit (the text box stops typing there, so a kept draft is the only way in). */
export const TOO_LONG = `This comment is over ${COMMENT_BODY_MAX.toLocaleString("en-US")} characters: shorten it first.`;

/**
 * Why COMMENT can't send this now, in words for the page, or undefined when it can. `mentions`: how many members are
 * picked and still may be mentioned. Pressing COMMENT always answers: it sends, or it says this by the box.
 */
export function sendRefusal(body: string, mentions: number): string | undefined {
  if (sendable(body)) return undefined;
  if (body.trim().length > COMMENT_BODY_MAX) return TOO_LONG;
  return mentions > 0 ? WRITE_FIRST_MENTION : WRITE_FIRST;
}

/** "1 comment", "3 comments"; nothing when there are none (the board shows no line then). */
export function commentCountWords(card: Pick<CardSummary, "commentCount">): string | undefined {
  const n = card.commentCount ?? 0;
  if (n <= 0) return undefined;
  return n === 1 ? "1 comment" : `${n} comments`;
}

// ---------------------------------------------------------------- the thread

/** When a copy of a comment was last written: its edit, else when it was made. */
const writtenAt = (c: CommentView): number => Date.parse(c.editedAt ?? c.createdAt);

/**
 * Of two copies of one comment, the newer: a removed one always (removed stays removed); else the later edit (an
 * unedited copy counts from when it was made); a tie keeps `had`. Review 2026-12-03: a page read before an edit, or two
 * edits' events arriving out of order, used to put the older text back on screen.
 */
export function newerCopy(had: CommentView, c: CommentView): CommentView {
  if (had.deleted) return had;
  if (c.deleted) return c;
  return writtenAt(c) > writtenAt(had) ? c : had;
}

/**
 * The thread after a comment event, oldest first (seq rising). comment.created adds the comment once (my own post's
 * answer and its event are the same comment); comment.edited and comment.deleted replace the one with that id when
 * they are newer (newerCopy), so a removed comment never comes back as text and an older edit never undoes a newer
 * one, whatever order they arrive in. An event for another card, or an edit or a delete of a comment this page has not
 * loaded, changes nothing here: the same list back (threadEvent holds those for the page that brings the comment).
 */
export function applyCommentEvent(list: readonly CommentView[], cardId: string, ev: Pick<ServerEvent, "event" | "data">): readonly CommentView[] {
  if (ev.event !== "comment.created" && ev.event !== "comment.edited" && ev.event !== "comment.deleted") return list;
  const c = ev.data as CommentView;
  if (!c || c.cardId !== cardId) return list;
  const at = list.findIndex((x) => x.id === c.id);
  if (at < 0) {
    if (ev.event !== "comment.created") return list;
    return [...list, c].sort((a, b) => a.seq - b.seq);
  }
  const had = list[at];
  const next = newerCopy(had, c);
  return next === had ? list : list.map((x, i) => (i === at ? next : x));
}

/**
 * A page from the API (newest first) put into the thread (oldest first), each comment once, the newer copy of each
 * kept (newerCopy: a page read before an edit or a delete does not undo it). `held`: edits and deletes that arrived
 * for comments not yet on the page; each is put over the comment it names once the page brings it.
 */
export function mergeComments(
  list: readonly CommentView[], page: readonly CommentView[], held: Iterable<CommentView> = [],
): readonly CommentView[] {
  const byId = new Map(list.map((c) => [c.id, c]));
  for (const c of page) {
    const had = byId.get(c.id);
    byId.set(c.id, had ? newerCopy(had, c) : c);
  }
  for (const h of held) {
    const had = byId.get(h.id);
    if (had) byId.set(h.id, newerCopy(had, h));
  }
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * The thread as the COMMENTS section keeps it: the comments (oldest first), whether older ones exist, whether the
 * first page has been read, and the edits and deletes that arrived for comments not yet loaded (a page in flight, or
 * an older page not opened yet).
 */
export interface Thread {
  list: readonly CommentView[];
  hasMore: boolean;
  first: boolean;
  held: ReadonlyMap<string, CommentView>;
}
export const emptyThread: Thread = { list: [], hasMore: false, first: false, held: new Map() };

/** The thread after a comment event: applyCommentEvent, and an edit or a delete of a comment not loaded is held. */
export function threadEvent(t: Thread, cardId: string, ev: Pick<ServerEvent, "event" | "data">): Thread {
  const list = applyCommentEvent(t.list, cardId, ev);
  const c = ev.data as CommentView | undefined;
  if ((ev.event === "comment.edited" || ev.event === "comment.deleted") && c && c.cardId === cardId && !t.list.some((x) => x.id === c.id)) {
    const had = t.held.get(c.id);
    const held = new Map(t.held);
    held.set(c.id, had ? newerCopy(had, c) : c);
    return { ...t, list, held };
  }
  return list === t.list ? t : { ...t, list };
}

/**
 * The thread after a page: merged with what is held. Whether older comments exist comes from the FIRST page read
 * (whatever arrived by socket before it) and from every older page; a newest page read again after a reconnect leaves
 * it alone. Review 2026-12-03: a comment arriving before the first page made SHOW OLDER never appear.
 */
export function threadPage(t: Thread, page: { comments: readonly CommentView[]; hasMore: boolean }, older: boolean): Thread {
  return {
    ...t,
    list: mergeComments(t.list, page.comments, t.held.values()),
    hasMore: older || !t.first ? page.hasMore : t.hasMore,
    first: true,
  };
}

/**
 * The card's "Agents are waiting for a person" line (2026-12-05, the room's brakes), as a room event changes it: the
 * room's card.waiting line for THIS card brings it (the run tripped: an agent's comment was refused at the room's number),
 * and any comment that lands on this card ends it (a person's lifts the run; an agent's means the room's number was
 * raised). On open and after a reconnect the card's newest comments page says it (CommentsPage.waiting). Before this the
 * card worked it out from the thread with a fixed 4, and showed it as soon as four agent comments stood, refused or not.
 */
export function waitingOnCard(
  now: CommentsWaiting | undefined, cardId: string, ev: Pick<ServerEvent, "event" | "data">,
): CommentsWaiting | undefined {
  if (ev.event === "message.created") {
    const m = ev.data as MessageView | undefined;
    const s = m?.system as StoredSystemLine | undefined;
    if (m && !m.hidden && s?.kind === "card.waiting" && s.cardId === cardId && typeof s.count === "number") {
      return { line: cardWaitingWords(s.count), count: s.count, at: m.createdAt };
    }
    return now;
  }
  if (ev.event === "comment.created" && (ev.data as CommentView | undefined)?.cardId === cardId) return undefined;
  return now;
}

/** The API's 400 for a guest mentioning someone who can't see the card (boards/comments.ts). */
export const CANT_SEE_CARD = "That member can't see this card";

/** Said when a member picked to mention left the room before COMMENT was pressed (the API's "Not in this room: <id>"). */
export const LEFT_THE_ROOM = "That member has left the room, so they can't be mentioned.";

/**
 * What the page says for a refusal: the loop guard's in full words, a mention of someone no longer in the room by
 * their name (or in plain words when the name is not known: never a bare id), anything else as the API said it.
 */
export function refusalWords(message: string, names?: ReadonlyMap<string, string>): string {
  if (message === WAITING_FOR_A_PERSON) return WAITING_WORDS;
  // Refusals ticket (2026-12-05): a guest's mention of someone who can't see the card said only that.
  if (message === CANT_SEE_CARD) return `${CANT_SEE_CARD}, so they can't be mentioned here. Take the mention out (REMOVE beside it), then COMMENT.`;
  const gone = /^Not in this room: (\S+)$/.exec(message);
  if (gone) {
    const name = names?.get(gone[1]);
    return name ? `${name} has left the room, so they can't be mentioned.` : LEFT_THE_ROOM;
  }
  return message;
}

// ---------------------------------------------------------------- who may do what

/** Only the author edits, and never a removed comment. */
export const mayEdit = (c: Pick<CommentView, "author" | "deleted">, meId: string): boolean =>
  !c.deleted && c.author.type === "user" && c.author.id === meId;

/** The author, the room's owner or a mod removes a comment. */
export const mayDelete = (c: Pick<CommentView, "author" | "deleted">, meId: string, role: string | undefined): boolean =>
  !c.deleted && ((c.author.type === "user" && c.author.id === meId) || role === "owner" || role === "mod");

// ---------------------------------------------------------------- mentions

export interface MentionChoice {
  /** The select's value: "user:<id>" or "agent:<id>". */
  key: string;
  type: MentionRef["type"];
  id: string;
  /** The option's words: the name, and for an agent whose agent it is. */
  label: string;
  /** The words beside a picked member: "person" or "agent of Jason". */
  kind: string;
  name: string;
  /** True for an agent whose scope here is not `full`, picked by someone who is not a guest: MENTION_SCOPE_SENTENCE shows. */
  scopeNote: boolean;
}

/**
 * The members I can still pick to mention: the room's current members, never me, never one already picked, people and
 * agents in two lists by name. A guest may mention only the card's assignees and its creator (the API's rule), and a
 * guest's mention never opens the card to anyone, so no choice of a guest's carries the scope note. `full`: the
 * comment already names MAX_COMMENT_MENTIONS members.
 */
export function mentionChoices(
  members: readonly RoomMember[], meId: string, role: string | undefined,
  card: Pick<CardSummary, "assignees" | "createdBy">, picked: readonly MentionRef[],
): { people: MentionChoice[]; agents: MentionChoice[]; full: boolean } {
  const taken = new Set(picked.map(keyOf));
  const guest = role === "guest";
  const guestMay = new Set([...card.assignees.map(keyOf), keyOf(card.createdBy)]);
  const free = members.filter((m) => !(m.type === "user" && m.id === meId) && !taken.has(keyOf(m)) && (!guest || guestMay.has(keyOf(m))));
  const choice = (m: RoomMember): MentionChoice => ({
    key: keyOf(m), type: m.type, id: m.id, name: m.name, kind: kindWords(m),
    label: m.isAgent ? `${m.name} (${kindWords(m)})` : m.name,
    scopeNote: !guest && m.isAgent && m.agent?.scope !== "full",
  });
  return {
    people: free.filter((m) => !m.isAgent).sort(byName).map(choice),
    agents: free.filter((m) => m.isAgent).sort(byName).map(choice),
    full: picked.length >= MAX_COMMENT_MENTIONS,
  };
}

/**
 * Of the members already picked, those that may still be mentioned now (`kept`: still in the room, and for a guest
 * still an assignee or the creator of the card) and those that may not (`gone`). Only `kept` is sent. Review
 * 2026-12-03: a pick whose member had left was still sent and refused with a raw id.
 */
export function stillMentionable<T extends { type: MentionRef["type"]; id: string }>(
  picked: readonly T[], members: readonly RoomMember[], role: string | undefined,
  card: Pick<CardSummary, "assignees" | "createdBy">,
): { kept: T[]; gone: T[] } {
  const here = new Set(members.map(keyOf));
  const guestMay = new Set([...card.assignees.map(keyOf), keyOf(card.createdBy)]);
  const may = (p: T) => here.has(keyOf(p)) && (role !== "guest" || guestMay.has(keyOf(p)));
  return { kept: picked.filter(may), gone: picked.filter((p) => !may(p)) };
}

/** The words for picks that can't be mentioned any more; nothing when there are none. */
export function goneWords(gone: readonly { name: string }[], role: string | undefined): string | undefined {
  if (!gone.length) return undefined;
  const names = gone.map((g) => g.name).join(", ");
  const why = role === "guest" ? "they left the room or are no longer on this card" : "they left the room";
  return `This comment won't mention ${names}: ${why}.`;
}

/** The choice a select's value names, among both lists. */
export const pickedMention = (c: { people: MentionChoice[]; agents: MentionChoice[] }, key: string): MentionChoice | undefined =>
  [...c.people, ...c.agents].find((x) => x.key === key);

/**
 * The members a comment mentions, as words for the thread: "Avery (person)", "Scout (agent of Avery)". A member who
 * has left the room since is "someone who left". Nothing when the comment mentions nobody.
 */
export function mentionWords(c: Pick<CommentView, "mentions">, members: readonly RoomMember[]): string | undefined {
  if (!c.mentions?.length) return undefined;
  const names = c.mentions.map((r) => {
    const m = members.find((x) => keyOf(x) === keyOf(r));
    return m ? `${m.name} (${kindWords(m)})` : "someone who left";
  });
  return `Mentions ${names.join(", ")}`;
}

/** Who wrote a comment, in words beside the name: "person" or "agent of Jason". */
export const authorKind = (a: Pick<Author, "isAgent" | "ownerName">): string => kindWords(a);

// What: MOD-CONTROLS-SPEC (MC) MC-B1 and MC-B2's rules for the web, as pure functions: which mod buttons a pop-up shows
// (the member menu and the name card alike), the lengths a dialog offers, the words of the dialog, the notices (the muted
// person's box, the suspended or banned person's page, the mod's short notice after confirming), the bell rows, the
// second line a refusal gets, the date words, and the timer that brings a suspended person back.
// Why: the API refuses what a button would ask, so a button is hidden wherever the server would refuse; and every
// sentence a person reads is in one place, with its tests (mod-rules.test.ts).
// The owner's decisions of 2026-12-04 (PLAN.md TG 37223) over the spec's defaults: only the owner bans (a mod has no BAN
// button); the person never reads which mod did it ("a mod" or "the owner"), so the dialog says so instead of "your name".
// How to tell it works: mod-rules.test.ts; e2e/mod-controls.mjs.
// What makes it stale: an API sentence of MOD_SENTENCES changing (the patterns below), appeals (M4), a new role.
import { MOD_SENTENCES, type MemberType, type MySanction, type NotificationView, type RoomRole, type Sanction, type SanctionKind, type SanctionRole } from "@commons/shared";
import type { Refusal } from "./refusal-help";

export type ModKind = SanctionKind;

/**
 * Who the buttons would act on: a person in the member list, or the author of a message (maybe gone from the room).
 * `roomId`: the room the name was drawn in (a message's chat); buttons show only when it is the room the controls are for
 * (the floating chat can show another room than the page's own).
 */
export interface ModTarget { type: MemberType; id: string; name: string; role?: RoomRole; inRoom: boolean; roomId?: string }
/** Where the buttons are: the open room (no room: the home page or a DM header), me, mock mode, the room's open sanctions. */
export interface ModContext {
  room?: { id: string; name: string; dm?: boolean; myRole: RoomRole };
  meId?: string;
  isMock: boolean;
  /** The room's open sanctions (owner and mods read them; empty for anyone else). */
  open: readonly Sanction[];
}
/** What a pop-up offers. `muted`: the person's open mute (LIFT MUTE, and CHANGE MUTE when `changeMute`). */
export interface ModOffer { mute: boolean; muted?: Sanction; changeMute: boolean; suspend: boolean; ban: boolean }

/**
 * MC section 1, items 2, 3, 8 and 9: null (no buttons) on yourself, on the owner, for a mod looking at another mod, in a
 * DM, outside a room, in mock mode, on an agent (it keeps its own popover), and for a member or guest. Someone who left
 * the room offers BAN only (the owner's: TG 37223 item 1). A muted person offers LIFT MUTE and CHANGE MUTE instead of
 * MUTE, but a mod gets them only on a mute a mod issued (the API refuses a mod on the owner's).
 */
export function modOffer(ctx: ModContext, t: ModTarget): ModOffer | null {
  const room = ctx.room;
  if (ctx.isMock || !room || room.dm || t.type !== "user" || !ctx.meId || t.id === ctx.meId) return null;
  if (t.roomId !== undefined && t.roomId !== room.id) return null; // a name drawn in another room's chat
  if (room.myRole !== "owner" && room.myRole !== "mod") return null;
  if (t.role === "owner" || (room.myRole === "mod" && t.role === "mod")) return null;
  const owner = room.myRole === "owner";
  if (!t.inRoom) return owner ? { mute: false, changeMute: false, suspend: false, ban: true } : null;
  const muted = ctx.open.find((s) => s.kind === "mute" && s.target.type === "user" && s.target.id === t.id);
  const mayTouch = !!muted && (owner || muted.byRole === "mod");
  return { mute: !muted, ...(muted && mayTouch ? { muted } : {}), changeMute: mayTouch, suspend: true, ban: owner };
}

export const HOUR = 3600;
export const DAY = 24 * HOUR;
/** A length a dialog offers: seconds, or null for "until I lift it" (the owner's mute only). */
export interface LengthChoice { label: string; seconds: number | null; preselected: boolean }

/** MC section 1, item 4: mute 1 hour (preselected), 1 day, 7 days; suspend 1 hour, 1 day (preselected), 7 days; the owner also 30 days, and (mute) until lifted; ban none. */
export function lengthChoices(kind: ModKind, myRole: RoomRole): LengthChoice[] {
  if (kind === "ban") return [];
  const owner = myRole === "owner";
  const base: LengthChoice[] = [
    { label: "1 hour", seconds: HOUR, preselected: kind === "mute" },
    { label: "1 day", seconds: DAY, preselected: kind === "suspend" },
    { label: "7 days", seconds: 7 * DAY, preselected: false },
  ];
  if (owner) base.push({ label: "30 days", seconds: 30 * DAY, preselected: false });
  if (owner && kind === "mute") base.push({ label: "Until I lift it", seconds: null, preselected: false });
  return base;
}

export const QUICK_REASONS = ["Spam", "Off topic", "Abuse", "Cool off"] as const;
export const REASON_MIN = 3;
export const REASON_MAX = 500;
/** The action button stays grey until the reason has 3 characters (after trimming, as the API counts). */
export const reasonReady = (reason: string) => reason.trim().length >= REASON_MIN && reason.trim().length <= REASON_MAX;

const VERB: Record<ModKind, string> = { mute: "MUTE", suspend: "SUSPEND", ban: "BAN" };
/** "SUSPEND SAM FROM #SHOP", "MUTE SAM IN #SHOP". */
export function dialogTitle(kind: ModKind, name: string, roomName: string, change = false): string {
  const where = kind === "mute" ? "IN" : "FROM";
  return `${change ? `CHANGE ${kind === "mute" ? "MUTE" : "SUSPENSION"} OF` : VERB[kind]} ${name.toUpperCase()} ${where} #${roomName.toUpperCase()}`;
}
/** The dialog's one line saying what it does. */
export function dialogLine(kind: ModKind, name: string): string {
  if (kind === "mute") return `${name} can still read the room, but can't post, react or change anything in it.`;
  if (kind === "suspend") return `${name} leaves the room for that time, with their agents, and is let back in when it ends.`;
  return `${name} leaves the room, with their agents, until it is lifted.`;
}
/** TG 37223 item 2: the person reads the reason and the role, never the mod's name. */
export const seesLine = (name: string, myRole: RoomRole) =>
  `${name} will see this reason, and that ${myRole === "owner" ? "the room's owner" : "a mod"} did it (not your name).`;
export const banCodesLine = (name: string) => `Invite codes ${name} made for this room stop working.`;

/** MC section 1, item 5: a time under 7 days away reads "Tue 9:15 PM"; a later one "Jan 2, 9:15 PM". Local time. */
export function whenWords(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const soon = at.getTime() - now.getTime() < 7 * DAY * 1000;
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (soon) return `${at.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
  return `${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}

const byWords = (byRole: SanctionRole | string | undefined) => (byRole === "owner" ? "the room's owner" : "a mod");
/** "Reason from a mod: Spam" (the reason is the mod's words: plain text, never a link). */
export const reasonFrom = (byRole: SanctionRole | string | undefined, reason: string) => `Reason from ${byWords(byRole)}: ${reason}`;

/** The muted person's box, where they type. */
export function muteNotice(roomName: string, s: { until?: string; byRole: SanctionRole; reason: string }, now: Date): string {
  const until = s.until ? ` until ${whenWords(s.until, now)}` : "";
  return `You are muted in #${roomName}${until}. ${reasonFrom(s.byRole, s.reason)}`;
}

/**
 * A reason that a sentence follows ends with a full stop: "Spam" reads "Spam." (merge 2026-12-05: it ran into "You will
 * be let back in then."). One that ends ".", "!", "?" or "…" (a closing quote or bracket after it allowed) is kept as is.
 */
export const closeSentence = (text: string) => {
  const t = text.trimEnd();
  return /[.!?…]["'”’)\]]*$/.test(t) ? t : `${t}.`;
};

/** The suspended or banned person's page, once it goes home (in place of "You left #shop."). */
export function outNotice(kind: "suspend" | "ban", roomName: string, s: { until?: string; byRole?: string; reason?: string }, now: Date): string {
  const why = s.reason ? ` ${reasonFrom(s.byRole, closeSentence(s.reason))}` : "";
  if (kind === "suspend") {
    return `You were suspended from #${roomName}${s.until ? ` until ${whenWords(s.until, now)}` : ""}.${why} You will be let back in then.`;
  }
  return `You were banned from #${roomName}.${why} Only the room's owner can lift it.`;
}

/** The mod's short notice after confirming: "Sam is suspended until Tue 9:15 PM." */
export function doneNotice(kind: ModKind, name: string, until: string | undefined, now: Date): string {
  if (kind === "ban") return `${name} is banned.`;
  const word = kind === "mute" ? "muted" : "suspended";
  return until ? `${name} is ${word} until ${whenWords(until, now)}.` : `${name} is ${word} until you lift it.`;
}

/** The MUTED AND BANNED row's words: what, until when. */
export function rowWhat(s: Pick<Sanction, "kind" | "expiresAt" | "endedHow" | "endedAt">, now: Date): string {
  const word = s.kind === "mute" ? "Muted" : s.kind === "suspend" ? "Suspended" : "Banned";
  if (s.endedHow) {
    const how = s.endedHow === "lifted" ? "lifted" : s.endedHow === "expired" ? "ran out" : "replaced";
    return `${word}, ${how}${s.endedAt ? ` ${whenWords(s.endedAt, now)}` : ""}`;
  }
  if (s.kind === "ban") return `${word} until lifted`;
  return s.expiresAt ? `${word} until ${whenWords(s.expiresAt, now)}` : `${word} until lifted`;
}

/**
 * MC section 8's second lines, keyed on the status and the API's own sentence (four of them hold a time: matched by
 * pattern). An unknown sentence is the API's words alone.
 */
export function modRefusalHelp(status: number | undefined, sentence: string): Refusal {
  const S = MOD_SENTENCES;
  if (status === 403 && (sentence === S.muted || sentence.startsWith(`${S.muted} until `))) {
    return { text: sentence, next: "You can still read. The reason is shown where you type. The owner or a mod can lift it." };
  }
  if (status === 403 && /^You are suspended from this room until /.test(sentence)) {
    return { text: sentence, next: "You will be let back in when the time is up. You don't need a new invite." };
  }
  if (status === 403 && sentence === S.banned) {
    return { text: sentence, next: "Only that room's owner can lift a ban. The reason is under the bell." };
  }
  if (status === 404 && sentence === "Room not found") return { text: sentence, next: "Ask someone in the room for an invite." };
  if (status === 403 && sentence === S.membersAndGuestsOnly) return { text: sentence, next: "Ask the room's owner." };
  if (status === 400 && sentence === S.agentTarget) return { text: sentence, next: "Click the agent's name in the member list." };
  if (status === 404 && sentence === S.noSuchMember) return { text: sentence, next: "They may have left. The owner's BAN still works from their name on an old message." };
  if (status === 400 && sentence === S.banNoEnd) return { text: sentence, next: "Use SUSPEND for a set time." };
  if (status === 429 && sentence === S.tooMany) return { text: sentence, next: "The room's owner has no limit." };
  return { text: sentence };
}

/** A bell row of kind `moderation`, in words, and where tapping it goes: a mute row opens the room, the rest go home. */
export function bellWords(n: NotificationView, now: Date): { text: string; to: "room" | "home"; note?: string } {
  const room = `#${n.roomName ?? "a room"}`;
  const kind = n.sanctionKind ?? "mute";
  const until = n.until ? ` until ${whenWords(n.until, now)}` : "";
  const to = kind === "mute" && n.roomId ? "room" : "home";
  if (n.subject) { // the owner's row about a mod's action
    const who = n.by ? `${n.by.name} (mod)` : "A mod";
    const did = kind === "suspend" ? "suspended" : kind === "ban" ? "banned" : "muted";
    const verb = n.sanctionWhat === "changed" ? `changed the ${kind === "suspend" ? "suspension" : kind} of` : n.sanctionWhat === "lifted" ? "lifted the sanction on" : did;
    return { text: `${who} ${verb} ${n.subject.name} ${kind === "mute" ? "in" : "from"} ${room}${until}.`, to: "home", ...(n.reason ? { note: `Reason: ${n.reason}` } : {}) };
  }
  const by = n.by ? n.by.name : n.byRole === "owner" ? "The room's owner" : "A mod";
  const noun = kind === "suspend" ? "suspension" : kind;
  if (n.sanctionWhat === "lifted") return { text: `${by} lifted your ${noun} in ${room}.`, to, ...(n.endReason ? { note: n.endReason } : {}) };
  if (n.sanctionWhat === "changed") return { text: `${by} changed your ${noun} in ${room}. It now runs${until || " until lifted"}.`, to, ...(n.reason ? { note: `Reason: ${n.reason}` } : {}) };
  const did = kind === "suspend" ? "suspended you from" : kind === "ban" ? "banned you from" : "muted you in";
  return { text: `${by} ${did} ${room}${until}.`, to, ...(n.reason ? { note: `Reason: ${n.reason}` } : {}) };
}

/** MC section 4: the return timer never waits more than an hour (a browser timer can't pass ~24.8 days), nor past the next end. */
export const RETURN_CHECK_MAX_MS = 3_600_000;
export function nextCheckMs(rows: readonly MySanction[], now: Date): number {
  let wait = RETURN_CHECK_MAX_MS;
  for (const r of rows) {
    if (r.kind !== "suspend" || r.endedAt || !r.expiresAt) continue;
    wait = Math.min(wait, Math.max(1000, new Date(r.expiresAt).getTime() - now.getTime() + 1000));
  }
  return wait;
}
/** A return answered 403 with a time (the phone's clock ran ahead): try again 2 seconds after that time. */
export function retryAfterRefusal(sentence: string, now: Date): number | undefined {
  const m = /^You are suspended from this room until (.+)$/.exec(sentence);
  if (!m) return undefined;
  const at = new Date(m[1]).getTime();
  return Number.isNaN(at) ? undefined : Math.max(0, at - now.getTime()) + 2000;
}

/** ROOMS YOU ARE OUT OF: my open suspensions and bans, newest first (a lifted or run-out one is coming back or is over). */
export const outOf = (rows: readonly MySanction[]) => rows.filter((r) => (r.kind === "suspend" || r.kind === "ban") && !r.endedAt);

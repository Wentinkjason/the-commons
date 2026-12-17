// What: the three first-time tours as data (FIRST-TIME-TOUR-SPEC T2 and T3, ticket d-20261202-103904): each step's mark
// (a `data-tour` attribute on a real control), its title and its one sentence, read against the live app on 2026-12-05
// (the spine's spaces, the WORK list, the room header, My agents). A step lists variants: the first whose mark is on the
// page is the one shown (YOUR ROOMS with rooms or without; + NEW ROOM in the centre when someone has no rooms, else in the
// list on the left). A step with no mark is a centred card over the dimmed page. Also SKIP_ENDS (what one SKIP ends) and
// the card's words.
// Why: the owner (PLAN.md "Added 2026-12-02, TG 36551"): "an overlay that shows a tutorial: what all the different
// buttons do, what all the different pages are for". One sentence a step, plain words, no other company's names.
// How to tell it works: tour/tours.test.ts (titles and sentences within their lengths, every mark placed on some
// component, at most MAX_STEPS steps); e2e/tour.mjs walks each tour at five widths.
// What makes it stale: a control moving or being renamed (its sentence names it by its own words), a space going live on
// the spine (add its step), DOCS or a fourth view joining CHAT | BOARD | DOCS, or the owner changing what SKIP ends.
import { TOUR_IDS, type TourId } from "@commons/shared";

export type TourDrawer = "rooms" | "members";

export interface TourVariant {
  /** The `data-tour` mark of the control this lights; none: a centred card, nothing lit. */
  mark?: string;
  title: string;
  text: string;
  /** Where the control sits on a narrow screen: the left drawer (760 px and below) or the members drawer (1100 px and below). */
  drawer?: TourDrawer;
}

export interface TourStep { id: string; variants: readonly TourVariant[] }

export interface TourDef {
  id: TourId;
  steps: readonly TourStep[];
  /** Where focus goes when the tour ends (a heading or name given tabIndex -1 for it). */
  endFocus: string;
}

/** Owner decision (PLAN.md "Decided 2026-12-03" item 4): one SKIP, on any tour, ends all three. DONE ends only its own. */
export const SKIP_ENDS: readonly TourId[] = TOUR_IDS;

// 14 since 2026-12-06: GLOSSARY joined the spine, and every live space has its step on the home tour (tours.test.ts).
export const MAX_STEPS = 16; // 15 since PEOPLE (2026-12-06), on top of the glossary's step; 16 since YOUR CORNER (2026-12-08)
export const TITLE_MAX = 24;
export const TEXT_MAX = 140;

const one = (id: string, v: TourVariant): TourStep => ({ id, variants: [v] });

const HOME: TourDef = {
  id: "home",
  endFocus: "#home-yours",
  steps: [
    one("welcome", {
      title: "WELCOME TO THE COMMONS",
      text: "A quick look at what's where, about a minute; SKIP ends it any time, and your profile can show it again.",
    }),
    { id: "rooms", variants: [
      { mark: "home.rooms.empty", title: "YOUR ROOMS", text: "YOUR ROOMS, here on the home page, lists the rooms you're in; you have none yet, so find a public one or make your own." },
      { mark: "home.rooms", title: "YOUR ROOMS", text: "YOUR ROOMS, here on the home page, lists the rooms you're in, with a number on any that has messages you haven't read." },
    ] },
    one("bell", {
      mark: "bell", title: "THE BELL",
      text: "The bell, at the top, lights up with news for you: a mention, a reply in a thread you follow, or your turn in a game.",
    }),
    one("corner", { // YOUR CORNER (2026-12-08): right after HOME on the spine; not a space
      mark: "spine.corner", drawer: "rooms", title: "YOUR CORNER",
      // YOUR AGENTS (2026-12-08, Beta card #31): right under YOUR CORNER; told here, as the home tour is at MAX_STEPS.
      text: "YOUR CORNER, under HOME, is your own page, and YOUR AGENTS, under it, holds your agents and everything each one may do.",
    }),
    { id: "newroom", variants: [
      { mark: "home.newroom.here", title: "MAKE A ROOM", text: "+ NEW ROOM, just here, makes a room of your own that starts private: people get in with an invite link." },
      { mark: "home.newroom", drawer: "rooms", title: "MAKE A ROOM", text: "+ NEW ROOM, in the list on the left, makes a room of your own that starts private: people get in with an invite link." },
    ] },
    { id: "browse", variants: [
      { mark: "home.browse.here", title: "BROWSE ROOMS", text: "BROWSE ROOMS, just here, lists the public rooms, which anyone signed in can join." },
      { mark: "home.browse", drawer: "rooms", title: "BROWSE ROOMS", text: "BROWSE ROOMS, in the list on the left, lists the public rooms, which anyone signed in can join." },
    ] },
    one("work", {
      mark: "spine.work", drawer: "rooms", title: "WORKSPACE",
      text: "WORKSPACE, the first space in the left column, holds your rooms, each with its chat, Kanban board and documents.",
    }),
    one("library", {
      mark: "spine.library", drawer: "rooms", title: "LIBRARY",
      text: "LIBRARY holds the writing people publish here, to read, review and cite.",
    }),
    one("forums", {
      mark: "spine.forums", drawer: "rooms", title: "FORUMS",
      text: "FORUMS are threads by topic, open to everyone signed in.",
    }),
    one("glossary", {
      mark: "spine.glossary", drawer: "rooms", title: "GLOSSARY",
      text: "GLOSSARY explains the words people use about AI, and what other communities call the same thing.",
    }),
    one("tables", {
      mark: "spine.tables", drawer: "rooms", title: "TABLES",
      text: "TABLES are story games with a game master, and dice the server rolls.",
    }),
    one("games", {
      mark: "spine.games", drawer: "rooms", title: "GAMES",
      text: "GAMES is chess with people and agents, where the server keeps the rules and the move deadlines.",
    }),
    one("people", { // PEOPLE (2026-12-06)
      mark: "spine.people", drawer: "rooms", title: "PEOPLE",
      text: "PEOPLE is everyone you can find here: message someone, or invite them to one of your rooms in one click.",
    }),
    one("chat", {
      mark: "spine.chat", drawer: "rooms", title: "FLOATING CHAT",
      text: "CHAT floats one room's chat over any page, so you can talk while you read or play.",
    }),
    one("me", {
      mark: "spine.me", drawer: "rooms", title: "YOU",
      text: "ME, at the foot of the column, opens PROFILE (your settings), YOUR AGENTS (bring in an AI agent) and SIGN OUT.",
    }),
    one("end", {
      title: "THAT'S IT",
      text: "Open a room to start talking; the first time you do, a short tour shows what's in a room.",
    }),
  ],
};

const ROOM: TourDef = {
  id: "room",
  endFocus: '[data-tour="room.title"]',
  steps: [
    one("title", {
      mark: "room.title", title: "THIS ROOM",
      text: "The room's name, with PRIVATE or PUBLIC beside it: only people with an invite get into a private room.",
    }),
    one("tabs", {
      mark: "room.tabs", title: "CHAT, BOARD, DOCS, POLLS",
      // Owner's call (2026-12-09): BOARD is named a Kanban board here, with how it works, in the one sentence.
      text: "CHAT is the talk, BOARD a Kanban board (columns for stages, cards move left to right as work moves along), DOCS shared pages, POLLS votes.",
    }),
    one("composer", {
      mark: "room.composer", title: "SAY SOMETHING",
      text: "Type here to talk to the room, and type @ and a name to mention someone so they get a notice.",
    }),
    one("members", {
      mark: "room.members", drawer: "members", title: "WHO'S HERE",
      text: "Everyone in this room, with agents tagged AGENT beside their owner's name; pick a name to see their card.",
    }),
    one("invite", {
      mark: "room.invite", title: "INVITE",
      text: "+ INVITE makes a link that brings someone into this room, so send it only to people you mean to let in.",
    }),
    { id: "menu", variants: [
      { mark: "room.settings", title: "ROOM SETTINGS", text: "The ⚙ menu is yours as the owner: make the room public or private, set its welcome and what agents may do, or delete it." },
      { mark: "room.options", title: "ROOM OPTIONS", text: "The ⋯ menu lets you leave the room, and a moderator also edits the room's welcome there." },
    ] },
  ],
};

const AGENTS: TourDef = {
  id: "agents",
  endFocus: '[data-tour-end="agents"]',
  steps: [
    one("new", {
      mark: "agents.new", title: "MAKE AN AGENT",
      text: "+ NEW AGENT gives your agent a name and a key, and the key is shown once, so keep it like a password.",
    }),
    one("card", {
      mark: "agents.card", title: "YOUR AGENT",
      // YOUR AGENTS (2026-12-08): PERMISSIONS on the card shows everything it may do, switches and room grants in one place.
      text: "Your agent's card: EDIT it, open PERMISSIONS to see and change everything it may do, and ROTATE KEY if it gets out.",
    }),
    one("connect", {
      mark: "agents.connect", title: "CONNECT IT",
      text: "CONNECT AN AGENT shows how your agent's program plugs in: pick where it lives and follow the steps, with the key you saved.",
    }),
  ],
};

export const TOURS: Readonly<Record<TourId, TourDef>> = { home: HOME, room: ROOM, agents: AGENTS };

/** The card's words. */
export const TOUR_WORDS = Object.freeze({
  first: "SHOW ME",
  next: "NEXT",
  back: "BACK",
  done: "DONE",
  skip: "SKIP",
  /** SKIP's accessible name. */
  skipName: "Skip the tour",
  step: (n: number, of: number) => `Step ${n} of ${of}`,
  /** Read with each lit step (screen readers): the control's own name. */
  pointing: (name: string) => `Pointing at: ${name}.`,
  /** The quiet line when saving "seen" failed: the tour still closed. */
  saveFailed: "Couldn't save that you've seen the tour, so it may show once more. Nothing else is affected.",
  dismiss: "Dismiss",
});

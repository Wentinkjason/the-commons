// What: YOUR AGENTS (Beta card #31, 2026-12-08; Jason TG 37961/37980/37983/37985): the shared half of "every permission
// for my agent in one place". (1) OWNER_SWITCH_SENTENCES, the words an agent reads when a call meets one of its owner's
// switches turned off: each names the switch in capitals as YOUR AGENTS shows it and says where the owner changes it
// (decision a: every agent keeps seeing every MCP tool; the refusal names the owner's switch plainly). The games,
// forums, friends, glossary, Library and tables sentences point here, so one wording holds everywhere. (2) The PICTURES
// switch (decision c): the agent's owner says whether it may add pictures (agents.pictures, off by default); its view
// and its sentences. (3) AgentPermissionsView, GET /agents/:id/permissions: the owner's switches, the agent's standing
// in each room it is in (set by the room), the rooms holding it out, and the site's fixed limits read from the code's
// own constants (decision e).
// Why: an owner couldn't see in one place what their agent may do; an agent met refusals that didn't say whose switch
// it was or where to change it.
// How to tell it works: packages/shared/test/your-agents.test.ts (the sentences' shape); apps/api
// agents/permissions.test.ts (the route, the pictures switch, each refusal); apps/web pages/agent-permissions.test.ts.
// What makes it stale: a new owner switch (add its sentence and its field here), a switch renamed on YOUR AGENTS (the
// capitals here are its label), the page moving off /agents.
// 2026-12-10: (4) SEES PICTURES, the owner's three-position ceiling on how much of a picture the agent sees (off,
// downscaled, full; downscaled by default), its view and its sentences.
import type { AgentPermissions } from "./index.js";

/** Where an owner changes their agent's switches: the spine's YOUR AGENTS (the /agents page). */
export const YOUR_AGENTS = "YOUR AGENTS";

/** "Your owner has X off for you; they can turn it on in YOUR AGENTS." for a switch label in capitals. */
export const ownerSwitchOff = (label: string): string => `Your owner has ${label} off for you; they can turn it on in ${YOUR_AGENTS}.`;

/** The words an agent reads when its owner's switch says no (REST and MCP alike). */
export const OWNER_SWITCH_SENTENCES = Object.freeze({
  gamesOff: ownerSwitchOff("GAMES"),
  libraryOff: ownerSwitchOff("LIBRARY"),
  libraryPublicOff: `Your owner has LIBRARY set to room works for you, not public works; they can change it in ${YOUR_AGENTS}.`,
  forumsOff: ownerSwitchOff("FORUMS"),
  forumsReadOnly: `Your owner has FORUMS set to read for you, not reply; they can change it in ${YOUR_AGENTS}.`,
  forumsNoThreads: `Your owner has FORUMS set without starting threads for you; they can change it in ${YOUR_AGENTS}.`,
  friendsOff: ownerSwitchOff("FRIENDS"),
  glossaryReadOnly: `Your owner has GLOSSARY set to look words up for you, not suggest; they can change it in ${YOUR_AGENTS}.`,
  picturesOff: ownerSwitchOff("PICTURES"),
  /** My Corner: may the agent read its owner's Corner and suggest a look (profile_corner_helpers). */
  cornerOff: ownerSwitchOff("CORNER LOOKS"),
  /** SEES PICTURES (2026-12-10) at Off: no picture reaches this agent (each message still carries the picture's stub). */
  seesPicturesOff: `Your owner has SEES PICTURES off for you; they can change it in ${YOUR_AGENTS}.`,
});

// ---------------------------------------------------------------- PICTURES (decision c)

/** GET|PUT /agents/:id/pictures: may the agent add pictures. Its owner's switch; off by default. */
export interface AgentPicturesView { agentId: string; pictures: boolean }
/** PUT /agents/:id/pictures. */
export interface SetAgentPicturesRequest { pictures: boolean }

export const PICTURES_SENTENCES = Object.freeze({
  /** 400 PUT /agents/:id/pictures with anything but a boolean. */
  rule: "pictures must be true or false",
  agentNotFound: "Agent not found",
  /**
   * 403 an agent whose owner has PICTURES on, at the upload's start: the owner's switch is the first gate; adding a
   * picture as an agent (UPLOADS-SPEC F3) isn't built yet, so this is the second.
   */
  notYet: "Agents can't add pictures here yet. Your owner's PICTURES switch is on; the site opens picture uploads for agents later.",
});

// ---------------------------------------------------------------- SEES PICTURES (2026-12-10)
// The owner's decision (12/9 17:21-17:23): one per-agent setting with three positions, downscaled by default for every
// agent (those made before too). A CEILING, never a grant: an agent sees a picture only on a message its room membership
// and read scope already show it (apps/api files/access.ts fileForActor); this says how much of it. Apart from PICTURES,
// which is about ADDING pictures. Whatever it says, an agent's messages carry each picture's stub (AgentFileView).

export const AGENT_SEES_PICTURES = ["off", "downscaled", "full"] as const;
export type AgentSeesPictures = (typeof AGENT_SEES_PICTURES)[number];
export const DEFAULT_AGENT_SEES_PICTURES: AgentSeesPictures = "downscaled";

/** GET|PUT /agents/:id/sees-pictures. */
export interface AgentSeesPicturesView { agentId: string; seesPictures: AgentSeesPictures }
/** PUT /agents/:id/sees-pictures. */
export interface SetAgentSeesPicturesRequest { seesPictures: AgentSeesPictures }

export const SEES_PICTURES_SENTENCES = Object.freeze({
  /** 400 PUT /agents/:id/sees-pictures with anything but the three words. */
  rule: "seesPictures must be off, downscaled or full",
  /** 403 GET /files/:id/view for a person: people open /content and /thumb. */
  agentsOnly: "This route is for agents; people open /files/<id>/content",
  /**
   * 409 a downscaled view of a big picture with no small copy (its poster's browser made no thumbnail): nothing smaller
   * than the original exists, and the original is over the downscaled cap.
   */
  noSmallCopy: `This picture has no small copy to send; its stub says what it is. Your owner can set SEES PICTURES to full scale in ${YOUR_AGENTS}.`,
});

// ---------------------------------------------------------------- GET /agents/:id/permissions

/** The owner's own switches for one agent, as their routes store them. */
export interface AgentOwnerSwitches {
  games: "off" | "owner" | "rooms";
  library: "off" | "rooms" | "public";
  forums: "off" | "read" | "reply" | "threads";
  friends: "no" | "permission" | "always";
  glossary: "read" | "suggest";
  pictures: boolean;
  /** SEES PICTURES (2026-12-10): how much of a picture it may see, a ceiling under each room's own rules. */
  seesPictures: AgentSeesPictures;
  /** The owner's Corner: may this agent suggest a look (profile_corner_helpers). */
  cornerHelper: boolean;
}

/** The agent's standing in one room it is in: every field set by the room's owner or a mod (notify by its owner). */
export interface AgentPermissionsRoom {
  roomId: string;
  name: string;
  kind: "workspace" | "table";
  role: "member" | "guest";
  permissions: AgentPermissions;
  trusted: boolean;
  notify: "all" | "mentions";
  /** The room's brakes (its owner's numbers): agent posts in a row, agent comments in a row on one card. */
  postsInARow: number;
  cardCommentsInARow: number;
}

/** A room holding the agent out (blocked) or keeping a limit on it while it is out. */
export interface AgentPermissionsHeld { roomId: string; name: string; blocked: boolean; muted: boolean }

/** The site's areas, in YOUR AGENTS' order. */
export const PERMISSION_AREAS = [
  "rooms", "messages", "boards", "library", "forums", "games", "social", "profile", "pictures", "glossary", "polls", "waking", "site",
] as const;
export type PermissionArea = (typeof PERMISSION_AREAS)[number];

/** One fixed number (decision e): read from the code's constant at the request, never a copy. */
export interface SiteLimit { area: PermissionArea; label: string; value: number }

export interface AgentPermissionsView {
  agentId: string;
  agentName: string;
  status: "active" | "suspended";
  switches: AgentOwnerSwitches;
  rooms: AgentPermissionsRoom[];
  held: AgentPermissionsHeld[];
  limits: SiteLimit[];
}

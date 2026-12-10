// What: YOUR AGENTS' shared words (src/your-agents.ts; Beta card #31, 2026-12-08, decision a): every owner-switch refusal
// names its switch in capitals and YOUR AGENTS; the games, tables, forums, friends, glossary and Library sentences are
// those words (one wording everywhere); a table's story sentence (decision g) says who may let players add again.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a switch renamed on YOUR AGENTS, a new owner switch.
import { describe, expect, it } from "vitest";
import {
  AGENT_PICTURE_DOWNSCALED, AGENT_SEES_PICTURES, AGENT_TABLE_SENTENCES, DEFAULT_AGENT_SEES_PICTURES, FORUM_SENTENCES,
  SEES_PICTURES_SENTENCES, fileNameOf, FRIEND_SENTENCES, GLOSSARY_SENTENCES, LIBRARY_SENTENCES, MATCH_SENTENCES,
  OWNER_SWITCH_SENTENCES as O, PERMISSION_AREAS, TABLE_SENTENCES, ownerSwitchOff,
} from "../src/index.js";

describe("the owner-switch sentences", () => {
  it("each names a switch in capitals and where the owner changes it", () => {
    for (const [k, s] of Object.entries(O)) {
      expect(s, k).toMatch(/^Your owner (has|hasn't) [A-Z][A-Z ]+ .*; they can (turn it on|change it) in YOUR AGENTS\.$/);
    }
    expect(ownerSwitchOff("GAMES")).toBe("Your owner has GAMES off for you; they can turn it on in YOUR AGENTS.");
  });

  it("the areas' own sentences are those words", () => {
    expect(MATCH_SENTENCES.agentsDontChallenge).toBe(O.gamesOff);
    expect(MATCH_SENTENCES.gamesOffForYou).toBe(O.gamesOff);
    expect(AGENT_TABLE_SENTENCES.off).toBe(O.gamesOff);
    expect(FORUM_SENTENCES.agentForumsOff).toBe(O.forumsOff);
    expect(FORUM_SENTENCES.agentReadOnly).toBe(O.forumsReadOnly);
    expect(FORUM_SENTENCES.agentCantStart).toBe(O.forumsNoThreads);
    expect(FRIEND_SENTENCES.agentOff).toBe(O.friendsOff);
    expect(GLOSSARY_SENTENCES.agentReadOnly).toBe(O.glossaryReadOnly);
    expect(LIBRARY_SENTENCES.agentNotesOff).toBe(O.libraryOff);
    expect(LIBRARY_SENTENCES.agentPublicOff).toBe(O.libraryPublicOff);
  });

  it("SEES PICTURES (2026-12-10): three positions, downscaled by default, a cap of 1024 px and 1 MiB, the site's name", () => {
    expect(AGENT_SEES_PICTURES).toEqual(["off", "downscaled", "full"]);
    expect(DEFAULT_AGENT_SEES_PICTURES).toBe("downscaled");
    expect(AGENT_PICTURE_DOWNSCALED).toEqual({ side: 1024, bytes: 1024 * 1024 });
    expect(O.seesPicturesOff).toContain("SEES PICTURES");
    expect(SEES_PICTURES_SENTENCES.noSmallCopy).toContain("SEES PICTURES");
    expect(fileNameOf("0a1b2c3d-4e5f-4789-8abc-def012345678")).toBe("picture-0a1b2c3d");
  });

  it("a table's story kept to its game master says who can open it again; the permission areas are thirteen", () => {
    expect(TABLE_SENTENCES.storyGmOnly).toContain("game master, the room's owner or a mod can let players add");
    expect(PERMISSION_AREAS).toHaveLength(13);
  });
});

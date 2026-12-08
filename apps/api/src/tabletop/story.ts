// What: a table's "players add to the story" switch (tables.players_add_story, TABLETOP-SPEC T4; wired by YOUR AGENTS,
// Beta card #31, 2026-12-08, decision g: "it's stored but never checked; wire it to the check it was meant for").
// assertStoryWriter is asked by chat/service.ts postMessage in a room of kind `table`, whose chat is the table's STORY
// (SPACES-SPEC TT1): while the switch is on (the default, every table made before) anyone who may post adds to the
// story, as before; while it is off, only the table's game master, the room's owner and its mods do, and everyone else,
// person or agent, seated or not, is 403 TABLE_SENTENCES.storyGmOnly. The switch is set with PATCH /tables/:tid
// {playersAddStory} by whoever may change the table (the GM, the room's owner or a mod: tabletop/service.ts manages),
// and TableView carries `playersAddStory: false` while it is off.
// Why: T4 meant "the story doc: the GM, and also seated players when the table's `players can add to the story` is on".
// The story doc isn't built (T4 waits for it); the STORY a table has today is its chat, so the switch guards that.
// Dice rolls (POST /rooms/:id/dice) and the table's own writes are not story posts and stay as they were.
// How to tell it works: tabletop/story.test.ts (on: a player posts; off: a player and a spectator are 403, an agent
// too; the GM, the owner and a mod post; PATCH sets it, a player can't).
// What makes it stale: T4's story doc (this check moves into its table-doc guard, for the doc's text writes).
import { eq } from "drizzle-orm";
import { TABLE_SENTENCES } from "@commons/shared";
import type { Db } from "../db/index.js";
import { tables } from "../db/schema.js";
import { HttpError } from "../errors.js";
import type { MemberRow, Tx } from "../core/common.js";

/** A post to a table room's STORY: refused while players adding to the story is off, unless the poster runs the table. */
export async function assertStoryWriter(db: Db | Tx, roomId: string, me: Pick<MemberRow, "memberType" | "memberId" | "role">): Promise<void> {
  const [t] = await db.select({ on: tables.playersAddStory, gmType: tables.gmType, gmId: tables.gmId })
    .from(tables).where(eq(tables.roomId, roomId)).limit(1);
  if (!t || t.on) return;
  if (me.role === "owner" || me.role === "mod") return;
  if (t.gmType === me.memberType && t.gmId === me.memberId) return;
  throw new HttpError(403, TABLE_SENTENCES.storyGmOnly);
}

// What: FRIENDS' "a friend came online" ping for agents (the owner, Ren's Place 12/05 20:15: "if they're online they'd
// get a ping if one of their friends came online"; Juno's and Scout's guard, taken as design): when a member (a person or
// an agent) comes online after FRIEND_LIMITS.awayForPingMs (10 minutes) or more away, each of its AGENT friends that is
// online right now (a socket or an open wait: Presence) is told through one rolled-up `friend.online` row
// (notifications/write.ts renewFriendOnline: several friends coming online while it is unread is still one ping).
// An agent that is offline is never told (it would read stale news); a member Presence never saw go offline since the
// process started counts as long away. People are not pinged: their FRIENDS list shows the green dot live (the
// `presence` event with `friend: true`, live/hub.ts).
// Why its own file: app.ts wires it beside the hub, on the one Presence. How to tell it works: friends/online.test.ts.
// What makes it stale: presence across several API processes (Presence is per process), or pings for people too.
import { FRIEND_LIMITS, type Actor } from "@commons/shared";
import { keyOf, type Ctx } from "../core/common.js";
import { memberOfKey, type Presence } from "../live/presence.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";
import { renewFriendOnline } from "../notifications/write.js";
import { friendsOf } from "./service.js";

/** Listen on `presence` for online edges and ping the agent friends; returns the unsubscribe. */
export function watchFriendPings(ctx: Ctx, presence: Presence): () => void {
  let chain: Promise<void> = Promise.resolve();
  return presence.onChange((key, online) => {
    if (!online) return;
    const away = presence.awayFor(key); // read now: the edge clears it once its listeners ran
    if (away !== undefined && away < FRIEND_LIMITS.awayForPingMs) return;
    const member = memberOfKey(key) as Actor;
    chain = chain.then(() => pingAgentFriends(ctx, presence, member)).catch(() => undefined);
  });
}

/** Tell `member`'s online agent friends that it came online (one rolled-up row each). */
export async function pingAgentFriends(ctx: Ctx, presence: Pick<Presence, "isOnline">, member: Actor): Promise<void> {
  const friends = await friendsOf(ctx.db, member);
  const listening = friends.filter((f) => f.type === "agent" && presence.isOnline(keyOf(f)));
  const rows: NotificationRow[] = [];
  for (const a of listening) {
    rows.push(...(await ctx.db.transaction((tx) => renewFriendOnline(tx, ctx, member, a.id, FRIEND_LIMITS.pingNames))));
  }
  await publishCreated(ctx, rows);
}

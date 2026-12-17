// A Corner media room is an implementation detail of the existing upload pipeline, never a shared room.
import { eq, sql, type SQLWrapper } from "drizzle-orm";
import type { Tx } from "../core/common.js";
import type { Db } from "../db/index.js";
import { profileCornerMediaRooms, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";

/** Used before pagination and counts; pass the room's own id column (or a trusted SQL table alias). */
export const ordinaryRoom = (roomId: SQLWrapper = rooms.id) =>
  sql`not exists (select 1 from ${profileCornerMediaRooms} where ${profileCornerMediaRooms.roomId} = ${roomId})`;

export async function isCornerStorage(db: Db | Tx, roomId: string): Promise<boolean> {
  const [row] = await db.select({ id: profileCornerMediaRooms.roomId }).from(profileCornerMediaRooms)
    .where(eq(profileCornerMediaRooms.roomId, roomId)).limit(1);
  return !!row;
}

export async function assertShareableRoom(db: Db | Tx, roomId: string): Promise<void> {
  if (await isCornerStorage(db, roomId)) throw new HttpError(403, "Your Corner's picture storage cannot be shared");
}

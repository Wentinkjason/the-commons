// What: a room's cover picture on the home page's cards, picked from the room's id (PHASE1-SPEC "Home page").
// Why: Jason's art has three room covers and rooms have no cover field yet. A STAND-IN until rooms can choose one: the
// same room always gets the same cover (on every device, every reload), and rooms spread over all three.
// How to tell it works: home/covers.test.ts (same id, same cover, in any letter case; all three are used).
// What makes it stale: a cover column on rooms (then read it and keep this as the fallback), or new cover art.

export interface Cover { src: string; width: number; height: number }

/** The three covers in apps/web/public/art (1280 x 548 each; see its README). */
export const ROOM_COVERS: readonly Cover[] = [
  { src: "/art/cover-workshop.jpg", width: 1280, height: 548 },
  { src: "/art/cover-library.jpg", width: 1280, height: 548 },
  { src: "/art/cover-garden.jpg", width: 1280, height: 548 },
];

/** FNV-1a over the id's characters (lower-cased: ids are compared in canonical case everywhere). */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (const ch of text.toLowerCase()) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function coverFor(roomId: string): Cover {
  return ROOM_COVERS[hash(roomId) % ROOM_COVERS.length];
}

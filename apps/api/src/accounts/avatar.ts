// Avatars travel as the shared `Avatar` type (a photo URL or a 16x16 sprite) and are stored as JSON text
// in users.avatar. Why here: the web shell and the API first disagreed on Me.avatar (string vs object);
// this file is the one place that converts, so the column can stay plain text.
// Works when: accounts tests round-trip both kinds. Stale when: the Avatar union in shared changes.
// Test crew run 3 (2026-12-02, docs/testlab/2026-12-02-run3.json bug 2; accounts/avatar-run3.test.ts): a photo avatar
// was a URL on any https host, hot-linked by every browser that drew it, so a DM partner who shared no room with me
// learned my address and when I had the site open. Decision (Ren's, reversible): no browser loads an avatar from a host
// that is not ours. New photo avatars are refused (PHOTO_AVATARS_OFF) until uploads arrive, and every view of another
// person goes through sharedAvatar, which never carries a photo URL (the web draws the initial). Only the owner's own
// GET /me still shows that they have one, so the profile page can offer to remove it.
// Stale when: uploads arrive (then a photo is a URL on our own host and sharedAvatar may pass it through).
import { validateSprite, type Avatar } from "@commons/shared";

/** The 400 for a new photo avatar (run 3, bug 2). */
export const PHOTO_AVATARS_OFF = "Photo avatars are off until uploads arrive: draw one or pick a sprite";

/**
 * The stored text as an Avatar, or null. Outside review 2026-12-02, M24 (2026-12-04): a stored sprite is checked by the
 * same validateSprite the write uses before it is handed out, and anything else (a sprite whose rows aren't 16 strings,
 * an unknown kind, a photo without a URL) reads as no avatar. Before, any JSON came back as it was, and a sprite of the
 * wrong shape (a row written by hand, an older rule) threw in every viewer's browser while drawing it.
 */
export function parseAvatar(stored: string | null): Avatar | null {
  if (!stored) return null;
  if (stored.startsWith("{")) {
    let a: { kind?: unknown; url?: unknown; rows?: unknown; frames?: unknown } | null;
    try {
      a = JSON.parse(stored) as typeof a;
    } catch {
      return null;
    }
    if (a?.kind === "photo") return typeof a.url === "string" && a.url ? { kind: "photo", url: a.url } : null;
    if (a?.kind !== "sprite") return null;
    const v = validateSprite(a.frames === undefined ? { rows: a.rows } : { rows: a.rows, frames: a.frames });
    return v.ok ? { kind: "sprite", ...v.sprite } : null;
  }
  return { kind: "photo", url: stored }; // rows written before the JSON format
}

/**
 * The avatar as anyone but its owner may see it: a sprite, or nothing. A stored photo URL is never handed to another
 * person or agent (run 3, bug 2: the URL was any https host, so drawing it told that host who was looking, and when).
 */
export function sharedAvatar(stored: string | null): Avatar | null {
  const a = parseAvatar(stored);
  return a?.kind === "sprite" ? a : null;
}

const FIELDS = { photo: ["kind", "url"], sprite: ["kind", "rows", "frames"] } as const;

/**
 * Returns the text to store, or an error message. What is stored is exactly what was sent, or nothing: a sprite is
 * { kind, rows, frames? } (frames validated by validateSprite, the same gate and shape as the web AvatarEditor's
 * output). Any other field is refused, never dropped (test crew run 1, bug 15: frames and a palette were answered 200
 * and silently thrown away; sprites use the one site palette, so there is no palette field). A photo is refused (run 3,
 * bug 2) until uploads put it on our own host.
 */
export function serializeAvatar(input: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "avatar must be an object or null" };
  const a = input as { kind?: unknown; url?: unknown; rows?: unknown; frames?: unknown };
  if (a.kind !== "photo" && a.kind !== "sprite") return { ok: false, error: "avatar.kind must be photo or sprite" };
  if (a.kind === "photo") return { ok: false, error: PHOTO_AVATARS_OFF };
  const extra = Object.keys(a).find((k) => !(FIELDS.sprite as readonly string[]).includes(k));
  if (extra !== undefined) {
    return { ok: false, error: `avatar: unknown field ${JSON.stringify([...extra].slice(0, 40).join(""))} (a sprite has only ${FIELDS.sprite.join(", ")})` };
  }
  const v = validateSprite("frames" in a ? { rows: a.rows, frames: a.frames } : { rows: a.rows });
  if (!v.ok) return { ok: false, error: v.errors.join("; ") };
  return { ok: true, value: JSON.stringify({ kind: "sprite", ...v.sprite }) };
}

// @mention parsing (PHASE1-SPEC S3): matched server-side against the room's member display names.
// Names may contain spaces ("Test Person"), so we test each member's name rather than tokenizing the body.
// Rule: "@" + the full name, case-insensitive, not glued to a letter/digit on either side, so "@Ren" does not
// match "@Renee" and "me@Ren" (an email) does not mention Ren.
// Works when: chat.test.ts mention cases pass. Stale when: we add @handles distinct from display names.

export interface Mentionable { type: string; id: string; name: string }

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function findMentions<T extends Mentionable>(body: string, members: T[]): T[] {
  if (!body.includes("@")) return [];
  return members.filter((m) => {
    const name = m.name.trim();
    if (!name) return false;
    return new RegExp(`(?<![\\p{L}\\p{N}_])@${escape(name)}(?![\\p{L}\\p{N}_])`, "iu").test(body);
  });
}

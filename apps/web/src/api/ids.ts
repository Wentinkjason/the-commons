// What: canonId, the web's copy of the API's id rule (apps/api/src/core/common.ts): a uuid lowercased, anything else
// untouched. HomePage applies it once to the room id from the URL, so every compare after that (event room ids,
// the room list's active highlight, the member panel's live updates) sees the same spelling the API sends.
// Why (review round 2, 2026-12-01): a hand-typed uppercase /r/<ID> opened the room (the API canonicalises its
// inputs) but the page compared it to event room ids as plain strings, so the member panel never updated live and
// the list showed no active room. Non-uuids are left alone so the mock's ids work and a bad link still 404s.
// How to tell it works: ids.test.ts passes; open /r/<uppercased room id> and the room is highlighted in the list.
// Stale when: room ids stop being uuids, or the API's canonId changes its rule (keep the two in step).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function canonId<T extends string | undefined>(id: T): T {
  return (id !== undefined && UUID.test(id) ? id.toLowerCase() : id) as T;
}

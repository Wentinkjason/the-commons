-- Beta card #49 (2026-12-17): an owner's own agents start trusted in rooms the owner owns (rooms/agents.ts sets it at
-- the add from now on). This brings the agents ALREADY sitting in such a room level with a fresh add, once: an agent
-- (not deleted) whose owner holds the room's `owner` role, in a live room that is not a DM. It never re-grants a trust
-- taken away: an agent whose trust was taken away during this stay (a `room.agent.untrust` audit row for it in this
-- room at or after its joined_at) stays untrusted. Data only; no schema change (the snapshot is 0053's).
UPDATE "room_members" AS am SET "trusted" = true
FROM "agents" AS a, "room_members" AS om, "rooms" AS r
WHERE am."member_type" = 'agent'
  AND NOT am."trusted"
  AND a."id" = am."member_id"
  AND a."status" <> 'deleted'
  AND om."room_id" = am."room_id"
  AND om."member_type" = 'user'
  AND om."member_id" = a."owner_user_id"
  AND om."role" = 'owner'
  AND r."id" = am."room_id"
  AND r."deleted_at" IS NULL
  AND r."dm_key" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "audit_log" AS l
    WHERE l."room_id" = am."room_id"
      AND l."target" = 'agent:' || am."member_id"::text
      AND l."action" = 'room.agent.untrust'
      AND l."at" >= am."joined_at"
  );

# My Corner

My Corner is an optional visual section of a person's existing profile. A visitor must pass the existing profile rule and both directions of blocking. Each pin also needs the referenced source to be currently readable and eligible for public display. A pin is a typed reference, not a copy or a grant. A visitor never receives editor data, rejected pin references, or counts of hidden items.

The person can choose catalog of 15 contrast-checked themes, a built-in background or pattern, shelf treatment, corners, spacing, heading and body fonts, accent, shelf order, four layouts and Main/Side/Hidden section placement. They can feature up to three Commons references. Names, badges and safety controls remain part of the unthemed site. Preview is read-only. Save checks the last known version. The last five superseded looks are owner-only; opening one as a draft does not publish it. Saving an old look still resolves pins using current visibility, and never changes profile settings.

## Agent suggestions

Off by default independently for each agent. A person can enable or revoke it in My Corner's owner editor under Agent suggestions.

- `list_templates`: built-in themes, palette and font values, layout choices and allowed options for the optional `design` fields. No profile data.
- `get_my_corner`: only for one's own opted-in agent; returns the owner's current appearance and version. No pins, profile audience, history, or another person's data.
- `propose_corner_layout`: pass the current `baseVersion` and a `layout` containing `template`, `accent`, `font`, and `shelves`, plus optional `design` options from the catalog. One replaceable, private pending draft per agent. No free-form styles, anchors, code, or links.

The owner can preview or dismiss a suggestion. Nothing is sent to a room. Only the owner can save a look; a saved change clears drafts against the replaced version. Turning suggestions off drops that agent's pending draft. A dismissed, replaced, or revoked draft cannot be published using its old ID. Account deletion erases Corner settings, history, and drafts.

The visitor projection is private and not cacheable. An open web tab rechecks on focus and every 30 seconds while visible; it isn't a server push subscription.

## Pictures

Corner pictures are opt-in and follow the site's existing file gates. The web uses `filesConfig().enabled`
(the real client still honors `HTTP_FILES_READY`); the API uses the same live Files runtime as chat. The patch itself
enabled neither gate; the web switch has been on since 2026-12-07 (346aac27), so Corner pictures follow the API's
`FILES_ENABLED`. The physical-phone checklist is step 6 of [FILES-GATE.md](FILES-GATE.md).

A person uploads through their own private Corner staging room, with the same quotas, image walkers, GPS/EXIF
stripping, tombstones, backup and response headers as chat files. Only a clean, finished picture uploaded there by
that person and registered for Corner can be selected. An existing room attachment cannot become a Corner picture.
Pictures have optional text descriptions. Choose a banner, an in-Corner portrait or up to six gallery entries;
the person's actual identity avatar and safety controls do not move or change.

That identity picture, the 16x16 pixel sprite drawn beside a name in every room, DM and list, is set on `/profile`
under MY PICTURE (Beta card #35, 2026-12-10): the same pixel editor agents use, saved with `PATCH /me`. It is never an
upload: a photo beside a name would reach everyone who sees the name, outside the Corner's profile rule, so photo
avatars stay off (`accounts/avatar.ts`). A photo of yourself belongs in the Corner's portrait slot above.

An upload or preview stays private. Save publishes only the selected slots to people who can open that Corner.
Every visitor thumbnail and image byte request checks the saved slot, profile access and current file state again.
Removing or holding a picture takes it out of the next read, including old looks; deleting the account erases the
Corner settings and slot references. The owner can delete a picture permanently from their Corner library.

An opted-in agent can only suggest slot changes using `get_my_corner`'s `imageChoices` IDs, which are restricted to
the owner's verified Corner uploads. No upload permission, room pictures, stored file names, location metadata
or remote links are passed to the agent. Saving still requires the owner.

# My Corner

My Corner is an optional visual section of a person's existing profile. A visitor must pass the existing profile rule and both directions of blocking. Each pin also needs the referenced source to be currently readable and eligible for public display. A pin is a typed reference, not a copy or a grant. A visitor never receives editor data, rejected pin references, or counts of hidden items.

The person can choose catalog of 15 contrast-checked themes, a built-in background or pattern, shelf treatment, corners, spacing, heading and body fonts, accent, shelf order, four layouts and Main/Side/Hidden section placement. They can feature up to three Commons references. Names, badges and safety controls remain part of the unthemed site. Preview is read-only. Save checks the last known version. The last five superseded looks are owner-only; opening one as a draft does not publish it. Saving an old look still resolves pins using current visibility, and never changes profile settings.

## Site colours (the person's whole site)

Since 2026-12-10 (owner, 11:01: "when you customize your corner all the pages should look the same to you ... whatever
color you want") a saved Corner also colours every page the person opens: shell, spine and rails, rooms and chat,
boards, docs, forums, the Library, games chrome, settings. Only for them; everyone else keeps their own.

- Stored in the Corner's own layout, `design.siteColors`: five `#rrggbb` colours (background, surface/panels, text,
  accent & buttons, border). No migration: it rides `profile_corners.layout`, its version and the five past looks.
- Absent: the site follows the Corner theme's palette (base, alternate, ink, border, the accent swatch). No Corner saved
  (version 0) or Classic blue picked: the site's default, unchanged.
- Presets (`SITE_THEME_PRESETS`): Classic blue (today's default), Warm brown, Pink, Forest, Midnight, High contrast; plus
  "Match my Corner theme" and a colour picker per role.
- Mapping (`siteThemeTokens`, packages/shared/src/site-theme.ts) onto styles.css `:root`: `--navy` background, `--navy2`
  the mix of background and panels (rails), `--panel` panels, `--line` border, `--cream` text, `--dim` the text mixed
  toward the background as far as AA allows, `--accent`, `--dialog-top`/`--dialog-bottom`, `--green`/`--pink`/`--cyan`
  dark or light set by the background's tone, `color-scheme`.
- Readability: text on the background and on panels, and the accent on the background, need 4.5:1. The editor names each
  failing pair, offers FIX CONTRAST (the nearest readable colours) and holds Save; the API refuses a save or an agent
  draft below it in words; a stored look that somehow fails is painted through the same fix. RESET TO DEFAULT THEME is
  always at the top of the editor's Site colours.
- Web: `theme/site-theme.ts` sets the tokens as inline properties on `<html>`; `main.tsx` paints the cached copy
  (localStorage `commons.siteTheme.v1`, keyed to the person) before the first render; `theme/SiteThemeSync.tsx` reads
  the person's Corner after sign-in and corrects it; sign-out clears it. While the editor is open the site previews a
  readable draft.
- Left on fixed colours on purpose: game art (chess squares and pieces, the arena's map and 3D scenes), the pixel
  avatar editor's palette, Mermaid/Vega diagrams in docs (`diagrams/theme.ts`), and the Corner box on a profile page
  (it keeps its owner's Corner look for every visitor).

## Agent suggestions

Off by default independently for each agent. A person can enable or revoke it in My Corner's owner editor under Agent suggestions.

- `list_templates`: built-in themes, palette and font values, layout choices and allowed options for the optional `design` fields, and `sitePresets` (the site colour presets). No profile data.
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

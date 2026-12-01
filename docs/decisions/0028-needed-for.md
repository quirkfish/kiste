# ADR 0028: "Needed for …": keeping assets outside the game

- Status: accepted
- Date: 2026-11-29
- Extends [ADR 0023](0023-in-game.md), [ADR 0024](0024-trash-and-deletion-suggestions.md), [ADR 0025](0025-cast-and-pass.md) and [ADR 0027](0027-cleanup-per-state.md)

## Context

"Not in game" is not enough. Screenshots for the website, videos and social media material also live in Kiste; they are never in the game but still needed. In a typical game project a large share of the assets that are "never in game" is such material (store page, website, clips, banners, captures). The cleanup from ADR 0027 would take them along.

## Decision

1. **Mark.** An asset (not a candidate set) can be "needed for" a short purpose (`needed_for`, 1 to 40 characters, free text, e.g. `itch`, `website`, `social`), with time and person. `PUT /assets/{id}/needed` sets or replaces it, `DELETE` removes it. Agents may do this too (token with `write`, role editor and above): the mark only protects, it deletes nothing. Audit: `asset.needed_set` (with purpose), `asset.needed_cleared`.
2. **State "Needed".** The cast gets the state `needed` between `in_game` and `left_game`: Waiting for you, New, In game, **Needed**, Left the game, Never in game. A marked asset is `needed` as long as it is not waiting, new or in game. The switch exists without sync too ("Inventory" then follows it). The row shows the purpose.
3. **Protection.** A marked asset can neither be moved to the trash nor suggested for deletion: 409 `needed`. The cleanup per state (ADR 0027) never hits it, because it is not listed there. An asset in the trash cannot be marked (409 `trashed`); a candidate set cannot be marked (422).
4. **Controls.** On the project page and the asset page "Needed for …" with suggestions from the purposes already used in the project, and "No longer needed". CLI `kiste needed <project/asset> <purpose>` and `kiste needed <project/asset> --clear`, MCP tool `set_needed` (`withdraw: true` removes the mark). The agent guide says: mark material outside the game right when uploading it.

## Rejected

- **More consumers via `kiste sync` ([ADR 0026](0026-consumers-per-project.md)) for everything:** works today for a website with its own repo and stays possible; for a store page or social media there is no repo that could report.
- **Protection through tags:** a typo silently removes the protection.
- **"Approved" as protection:** approved is the check mark for a reviewed version (ADR 0021), not "is needed".
- **A fixed list of purposes:** rarely fits the next project; the suggestions from the project keep the spelling consistent anyway.
- **Remember a version per purpose:** Kiste would then know whether the store page shows an outdated version. Not asked for; if it comes, the purpose becomes a consumer with a list.

## Consequences

- Migration `0035_needed_for` (`assets.needed_for`, `needed_at`, `needed_by`); `CAST_STATES` gains `needed`; the contract gets optional fields and two routes.

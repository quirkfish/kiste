# ADR 0027: Cleanup per state; runs go to the trash with their asset

- Status: accepted
- Date: 2026-11-29
- Extends [ADR 0024](0024-trash-and-deletion-suggestions.md) (trash) and [ADR 0025](0025-cast-and-pass.md) (project page)

## Context

A project collects assets that are no longer in the game or never were. Cleaning them up was only possible asset by asset, or through a selection in the library that only covers the page loaded.

ADR 0024 also left a gap: an asset in the trash left its runs (candidate sets with this target) behind. After the asset was purged they had no target, and according to ADR 0025 an open run without a target waits for a decision. Cleaning up would thus create new work.

## Decision

1. **Cleanup on the project page.** The states "Left the game" and "Never in game" offer "Move all n to trash", with a confirmation that names the number. `POST /projects/{project}/cast/trash` with `state` (`left_game` or `never`) and optionally `type` moves exactly the assets the caller's cast currently shows in that state (and type) to the trash, in one transaction, and returns the number. Permissions as for trashing a single asset: a human from editor, session only.
2. **Only with sync.** If the project has never reported (`usage_synced_at` empty), everything is "Inventory", not "Never in game": the route returns 409 `not_synced`, and the project page does not show the button.
3. **Runs go along.** When an asset goes to the trash (singly or by cleanup), its candidate sets that are not there yet go along, with the same timestamp. Restoring the asset restores the sets that went in with it (same timestamp); a set that was archived before stays archived. Each set gets its own `asset.trashed` or `asset.restored` entry in the audit log. The retention period runs for each one separately, so for all alike.

## Rejected

- **Select all hits in the library:** the library has the "in game" filter, but not the cast states (waiting, new); "never in game" there would also hit new assets nobody has looked at yet.
- **Purge instead of trash:** ADR 0024 applies; the retention period (30 days by default) is the safety net for a click that can hit hundreds of assets.
- **Leave runs behind:** see Context.

## Consequences

- New: route `POST /projects/{project}/cast/trash`, error code `not_synced`.
- "New" and "Waiting for you" are never affected by the button, because the cast gives every asset exactly one state. Assets marked as needed ([ADR 0028](0028-needed-for.md)) are not affected either.
- Projects that have never run `kiste sync` get the button only once they report.

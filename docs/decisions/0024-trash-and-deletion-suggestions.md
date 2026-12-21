# ADR 0024: Trash with a deadline, deletion suggestions from agents, protection for "in game"

- Status: accepted
- Date: 2026-11-25
- Implements F-94; changes the rule from [ADR 0018](0018-audit-log.md) and [ADR 0019](0019-guest-links.md) that nothing except comments can be deleted.
- Extended by [ADR 0027](0027-cleanup-per-state.md): cleanup per state, runs go into the trash with their target.
- Extended by [ADR 0028](0028-needed-for.md): an asset that is needed for something is protected like one in game (409 `needed`).
- Amended by [ADR 0035](0035-deleting-archived-projects.md): an archived project is deleted for good at once, with all its assets, including those in game or needed.

## Context

Assets that were actively dropped (no longer in game, [ADR 0023](0023-in-game.md)) should be deletable to save storage, but never automatically. Agents may at most flag something to make deleting easier for the human. Assets that are in game must not be deletable.

## Decision

1. **Trash.** "Move to trash" puts an asset or candidate set into the trash (`assets.deleted_at`, `deleted_by`). It then also counts as archived: everything that hides archived items (inbox, search, feedback, guest links) hides it. Archived lists do not show it; the trash has its own view (`archive=trash`). Restoring is a separate action, not unarchiving; afterwards the asset is active.
2. **Deadline.** After `KISTE_TRASH_DAYS` days (default 30; 0 = never automatically) Kiste deletes the asset permanently: versions, version files, renditions, comments, tags, status history, "in game" rows, guest links. A blob is only deleted when no version and no rendition refers to it any more (deduplication). References from other assets are cleared (a set whose target is gone has no target). The audit log keeps its rows (snapshot without foreign keys) and gets `asset.purged`. Like audit log pruning, this runs after an API response, at most once per hour, in small batches.
3. **Who.** Moving to trash and restoring: humans with role editor or higher, **by session only** (never with an API token, not even a personal one; the admin token may). Deleting permanently before the deadline (`DELETE /assets/{id}`): project admins, by session, only for assets in the trash (otherwise 409 `not_trashed`).
4. **Deletion suggestions.** Agents and humans with role editor or higher can suggest deleting an asset with a short reason (`assets.deletion_suggested_at`, `deletion_suggested_by`, `deletion_suggestion_reason`), also with a token (`PUT /assets/{id}/deletion-suggestion`, MCP `suggest_deletion`, `kiste suggest-delete`). A new suggestion replaces the old one. A human dismisses the suggestion or moves the asset to the trash, which settles the suggestion. The library filters by it (`deletionSuggested`) and moves selected assets to the trash in one step.
5. **Protection for "in game".** An asset that is in game according to [ADR 0023](0023-in-game.md) can neither be moved to the trash nor suggested for deletion: 409 `in_game`. Candidate sets are never in game.

## Rejected

- **Delete permanently at once** without a trash: a misclick could not be undone.
- **Deleting by token for agents:** the suggestion is enough; the human decides.
- **Automatic suggestions for everything "no longer in game":** the agent decides case by case.
- **Deleting single versions:** not needed; only whole assets and sets.

## Consequences

- After permanent deletion an asset is gone, also for admins; only the audit log still knows about it.
- Backups (F-92) keep deleted files until they rotate.

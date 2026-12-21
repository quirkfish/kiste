# ADR 0026: Named lists per consumer for "in game"

- Status: accepted
- Date: 2026-11-28
- Amends [ADR 0023](0023-in-game.md) (no. 4: exactly one list per project) and [ADR 0025](0025-cast-and-pass.md) (exactly one repo reports per project).
- Amended 2026-12-21: usage lists stay shared, every change is audited with what lost the protection (last section).

## Context

ADR 0023 keeps exactly one "in game" list per project; every `kiste sync` replaces it. `kiste sync` reports for every Kiste project the repo's `kiste.json` has files from. So if repo A reports and then repo B reports for the same project, B closes A's rows, and A's assets show as "Left the game". This already happens when a game takes a single sound from another game's project, which is exactly the reuse the library exists for (ADR 0012). With a token restricted to its own project, the sync instead fails on the other project after the earlier projects of the loop have already been written.

ADR 0023 rejected "several lists per project" because they were not in sight, and named the way forward: if it comes, the list gets a name. Since ADR 0025 "in game" orders the project page, and sync should run in every project. The stopgap rule "exactly one repo reports per project" forbade reuse across projects instead of showing it.

## Decision

1. **Consumer.** Every `kiste.json` carries a name `consumer`: lowercase, `[a-z0-9-]`, 1 to 64 characters. `kiste init` derives it from the repository: the last part of the `origin` URL (without `.git`), else the directory of the main worktree, else the current directory, and prints the name it chose. So every checkout and worktree of a repo reports under the same name. `--name <name>` sets it explicitly; the guide recommends `kiste init --name <repo>`. If a `kiste.json` exists here or above, `init` does not create a second one. A `kiste.json` without a name (created before this ADR) reports as `default`; it is not rewritten silently, and `kiste sync` and `kiste pull` say so on stderr.
2. **One list per project and consumer.** The table `usage` has a column `consumer` (existing rows: `default`). `PUT /projects/{project}/usage` takes an optional `consumer` (default `default`) and replaces only that consumer's list in that project. A path points to at most one version per project and consumer. `usage.synced` in the audit log names the consumer.
3. **State per asset.** An asset is *in game* while it has an open row in any consumer's list; *left the game* if it has rows and none is open; *never in game* without rows. Protection from the trash (ADR 0024) follows the same state.
4. **Display.** Where Kiste shows the path in the game (project page, pass, asset page), the consumer is shown in front of it when it is not `default` or when the asset has open rows from two or more consumers (`usage.consumers` counts them). `GET /assets/{id}/usage` names the consumer per row; the cast names it for the row shown (`usage.consumer`). For `in_game` the cast shows the first open row whose version is not the current one, and only then orders by consumer and path. So "Game uses v2, current is v3" appears as soon as any consumer lags behind, whatever the consumers are called; the library badge follows the same rule. "Synced with the game" shows the most recent sync of any consumer of the project.
5. **`kiste sync`** sends the name from `kiste.json` for every project in the file. A project the token cannot reach (404 or 403) is skipped with a message; the others are reported, and the command exits with an error code at the end.
6. **Renaming and signing off.**
   - `kiste init --name <new>` in a repo with a `kiste.json` renames without a gap: for each project, it first reports the checked list under the new name and only then reports an empty list under the old name. If reporting fails for a project, that project keeps the old name's list (message, error code); the file gets the new name as soon as at least one project has moved.
   - A project's settings list its consumers (name, number of files in the game, since when) with "Sign off" for project admins (`GET /projects/{project}/consumers`, `DELETE /projects/{project}/consumers/{consumer}`, audit `usage.consumer_removed`). Signing off closes that consumer's open rows. So the list of a deleted repo disappears without anyone calling the API by hand.
7. **Agent guide.** In every repo that uses assets from Kiste: run `kiste init` once, fetch assets only with `kiste pull`, and run `kiste sync` after every change. A repo reports under its own name for every project it has files from; the token needs write access in those projects.

### Reasons

- Reuse across projects is one of Kiste's two jobs. A rule that hides it from "in game" or overwrites lists works against it.
- The name costs one column and one field; everything else (replace instead of add, `since`/`until`, derived state) stays as ADR 0023 built it.
- `default` for existing rows and files without a name means existing repos keep reporting unchanged.

## Rejected

- **`kiste sync` reports only for the repo's own project:** smaller, but a sound a second game takes from the library would show as used nowhere and could be deleted.
- **The consumer is the token or the agent:** several repos share one agent, and a human reports with a personal token.
- **A separate table of consumers with the time of the last sync:** the rows themselves say who reports and since when; a consumer without open rows needs no display.
- **Automatic sign-off after a period without sync:** a game nobody works on for a year still uses its assets.

## Consequences

- Migration `0034_usage_consumer` (`usage.consumer`); the contract only grows (optional fields, two routes for a project's consumers).
- A deleted or renamed repo leaves its list behind until someone signs it off; the project settings show it.
- Two repos without a name both report as `default` and overwrite each other's list; the settings and the CLI explain this.

## Amendment 2026-12-21: lists stay shared, changes are audited (D-3)

Decided by the owner on 2026-12-21 (issue #36, decision D-3 of the security review #8, option A). Any token with `write` and the editor role may replace or empty a consumer's list and so lift the "in game" protection of an asset (ADR 0023, ADR 0024). That stays: instances are single-team, and the CLI asks for `--yes` before `sync` or `init` empties a list (#25, #44).

What changes is the trace. `usage.synced` (every sync that changes a list) and `usage.consumer_removed` now also record **what lost the protection**: `leftGame`, the slugs of the assets no consumer of the project uses anymore after the change (sorted, at most 50), and `leftGameCount`, all of them; `usage.synced` also `emptied` when the list held rows and is now empty. Who did it and which consumer were recorded already (actor, token prefix, `consumer`). An asset that only moves to another version, or that another consumer still uses, is not in `leftGame`.

Revisit with owned lists (option B: only the creator may remove) once instances with several teams exist.

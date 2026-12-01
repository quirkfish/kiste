# ADR 0023: "In game" from a list in the consumer's repo

- Status: accepted
- Date: 2026-11-25
- Amended by [ADR 0026](0026-consumers-per-project.md): instead of exactly one list per project (item 4) there is one per project and consumer (the name in `kiste.json`); an asset is in game as long as any consumer reports it.

## Context

When a UI element is redone a week later as version 2, it must be clear which version the game currently uses. Assets should be filterable by three states: **in game**, **no longer in game** (used before, actively dropped) and **never in game**. Assets no longer in game should later be deletable on purpose ([ADR 0024](0024-trash-and-deletion-suggestions.md)).

Kiste knew nothing of this. A built version of a raw set means "built from raw material", "approved" means "liked"; neither means "used". A flag the agent sets per version goes stale: if the agent forgets to unset it once when removing a file, the filter lies. Only the game's repo reliably knows what it uses.

## Decision

1. **`kiste.json` in the game's repo** is the source. Each entry holds the local path (relative to the file), the ref `project/asset`, the version number and the SHA-256 of the file. `kiste init` creates the file in the current directory.
2. **`kiste pull` maintains it.** If `pull` finds a `kiste.json` (searched upwards from the target path, like Git's `.git`), it records the fetched file or replaces the entry for the same path. Candidate sets are never recorded. Without `kiste.json`, `pull` behaves as before: no unrequested files in other directories.
3. **`kiste sync` reports it.** It checks every file: a missing file drops out of the list (and out of `kiste.json`). If the SHA-256 differs, the file stays in game but is reported as **modified locally**. Then `sync` sends the complete list per Kiste project to the server (`PUT /projects/{project}/usage`, scope `write`).
4. **The server replaces instead of adding.** A table `usage` (version, path, `since`, `until`, `modified`) records per version when it entered the list and when it left it. What is no longer reported gets `until`; if it comes back, a new row is created. Sending the same list twice changes nothing. Every sync that changes something writes `usage.synced` to the audit log. (One list per project was replaced by one list per project and consumer in [ADR 0026](0026-consumers-per-project.md).)
5. **Three states per asset**, derived: *in game* (a version has an open row), *left game* (rows, none open), *never* (no rows).
6. **Visible** as the "In game" filter in the library and `inGame` in `search_assets` (`in_game`, `left_game`, `never`), and as an "In game" tag on card, row and version. If the current version differs from the one in game, the UI says "game uses v2, current is v3". `get_asset` returns the state, the versions in game with their paths, and the date of the last sync.
7. **The agent instructions** say: run `kiste init` once in the game's repo, fetch assets only with `kiste pull`, and run `kiste sync` after every change to those assets.

## Rationale

The agent fetches assets with `pull` anyway; recording them costs it nothing. `sync` detects removal by the missing file, not by the agent's discipline. The SHA-256 also reveals when a file in the game was changed afterwards without Kiste knowing.

## Rejected

- **A flag per version via MCP** (`set_in_use`): little code, but every forgotten unset is a wrong filter.
- **A list the agent writes itself and reports via MCP:** only moves the same problem into a file.
- **Several lists per project** (for example game and trailer): not in sight at the time; if needed, the list gets a name. ([ADR 0026](0026-consumers-per-project.md) later named the lists after their consumer.)

## Consequences

- Files copied past the CLI are invisible to Kiste. This is a deliberate gap; the agent instructions forbid it.
- The state is only as fresh as the last `sync`; its date is shown next to it. A Git hook in the game's repo can automate `sync`, but is not part of Kiste.
- Trash and deletion ([ADR 0024](0024-trash-and-deletion-suggestions.md)) use "in game" as protection: an asset in game cannot be deleted by accident.

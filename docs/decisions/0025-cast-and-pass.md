# ADR 0025: Cast and pass

- Status: accepted
- Date: 2026-11-28
- Amends [ADR 0022](0022-review.md) (the "submitted" list goes away), [ADR 0021](0021-inbox-only-for-questions.md) and [ADR 0020](0020-choice-with-agent-favorite.md) ("Looks good" and "Take" approve), and [ADR 0012](0012-web-ui-workshop-and-library.md) (the project page is its own view again; the "Candidate sets" tab goes away).
- Amended by [ADR 0029](0029-ui-kasten-with-stage.md): the inbox is no longer a page (Start shows "Questions for you" and "With agents"); cast and pass stay, their look changes. [ADR 0026](0026-consumers-per-project.md) replaces the rule "exactly one repo reports per project".
- Amended by [ADR 0033](0033-blob-access-and-judged-versions.md): an agent also no longer changes note, metadata or renditions of a judged version (`agent_verdict_locked`) and does not make a rejected version current (`agent_rejected_version`). Its amendment extends these rules and the status rule to a human's token without the scope `verdict` (403 `insufficient_scope`).

## Context

When agents work on their own for long stretches, a human loses track of what they have delivered, what has become irrelevant and what needs a verdict. Two lists tried to answer that: the inbox (ADR 0021) and later "submitted" (ADR 0022). Both overflowed, and both times the fix was to re-cut which events go into which list.

The problem is the unit. The lists show **events** (a run, a version in review). A human thinks in **things** (the sound for the rocket explosion). Agents create events faster than a human can open them. In a typical project, most open runs concern an asset that is in the game, many have a newer run for the same target, and many targets already show a different version than the favorite. What still matters is in the data (in game, superseded, current version), but it decided neither order nor grouping.

Goals:

- Per project, at a glance: what is in the game, what is new, what is no longer needed.
- Every asset appears once. Runs and versions are its history, not separate entries.
- Judging is fast: one key per asset, old against new, alternatives within reach.
- Not judging is allowed and leaves no backlog.

Not goals: reorganising the library (cross-project search and reuse); a "delivery" concept in the data model; an overview page across all projects. Never: another list that grows faster than anyone can work through it; a task manager (requirements, section 7).

## Decision

### 1. The project page is the cast

`/p/<project>` shows the project's assets of kind `asset`, each exactly once. Candidate sets have no rows of their own; they appear as runs of their target (`GET /assets/{id}/runs`, ADR 0021). The set list of a project goes away (`/p/<project>/sets` redirects to the project page); a set's own page (`/p/<project>/sets/<set>`) stays and is linked from the asset. An active set without a target has its own row only while it waits for a human (reason `candidates`); otherwise it is found through the library.

For the viewer, every asset has exactly one **state** (`CAST_STATES`), in this order of precedence:

| State | Condition |
|---|---|
| **Waiting for you** (`waiting`) | The asset or a set with this target has a reason of side `me` (ADR 0021: `candidates`, `fix_reported`, `mentioned`). |
| **New** (`new`) | Not judged and changed since the viewer's last pass (section 2). |
| **In game** (`in_game`) | `usage.state = in_game`. |
| **Needed** (`needed`) | Marked "needed for" something ([ADR 0028](0028-needed-for.md)). |
| **Left the game** (`left_game`) | `usage.state = left_game`. |
| **Never in game** (`never`) | `usage.state = never`. |

Above the list, the states are switches with a count, plus "All". The first non-empty state in the order above is preselected. Only "Waiting for you" is highlighted; the other counts are quiet.

A **row** shows: preview (image, waveform with play, otherwise a type icon), name, the path in the game (from `usage`, otherwise "not in game"), the state, one sentence on where things stand ("replaces v2 · today 09:02 · 3 runs", "Game uses v2, current is v3") and the actions of the state. Expanded, it shows the versions (which one is in the game), the run of the current version with its candidates ("Take") and that run's note. Clicking the name opens the asset page. If an asset has several open `usage` rows, the row shows the alphabetically first path and "+n".

The **run of the current version** is the one whose choice produced it (`AssetRun.current`, ADR 0021). If the agent uploaded a newer version on its own afterwards, there is none: row and pass then show no candidates and no "Take", only the number of runs with a link to their pages, and the change note of the current version as the note. On a set's page, "Take" stays the explicit way to bring back an old run (ADR 0021).

**Groups:** in "In game" and "Left the game" by the folder in the game (directory of the path), otherwise by type. Within a group, most recent change first; in "New", assets in the game come before the rest.

**Without sync:** if a project has never reported `kiste sync` (`usage_synced_at` empty), the three game states are replaced by one state "Inventory", and a notice explains how to turn on sync (`kiste init`, `kiste sync` in the game's repo).

**Status in the UI:** the cast does not show "Draft" and "In review". It shows approved and rejected. API, CLI, MCP and the asset page are unchanged.

### 2. "New" means: since your last pass

- Table `project_seen` (`user_id`, `project_id`, `seen_at`), one row per human and project. `PUT /projects/{project}/seen {until}` sets it (session only, any role from viewer, never backwards). `until` is the time the list returned when it loaded; whatever arrived later stays new.
- The current version of an asset is **judged** if its status is `approved` or `rejected`, or a human has an open root thread on it (then it is the agent's turn, like `open_thread` in ADR 0022). An unbuilt choice also counts as judged: if a human's `picked` decision points at a candidate without a version in the target and was made after the current version, it is the agent's turn.
- An asset **changed** at the later of two moments: the creation of its current version, or the moment the game first used one of its versions (the earliest `since` of all `usage` rows of that version, open or closed; with several versions in the game, the latest of these moments). A renamed or moved path closes the old row and opens a new one for the same version; counted this way, that is not a change.
- **New** is an asset that is not judged and changed after `seen_at`. Without a row in `project_seen`, everything not judged is new. An asset without a version is never new. "Draft" and "In review" make no difference.
- "Mark all as seen" above the list and "Mark the rest as seen" at the end of a pass set `seen_at`. The mark always applies to the whole project, even when list or pass are filtered by type; the button therefore names the number of all new assets in the project.
- The sidebar shows "n new" per project, quietly.

ADR 0022 rejected a seen flag per entry and named "mark all as seen" as the next step. This is that step, with one value per human and project.

### 3. Verdicts

The row and the pass offer the same four verdicts (role editor and above; commenting from commenter):

- **Looks good:** the current version is approved. If it came from the choice of an undecided run, that run also gets the decision `picked` for this candidate. On a run with decision `none`, "Looks good" sends `picked` (which replaces `none`), not just the status.
- **Take** (another candidate of the current version's run): decision `picked` as in ADR 0020/0021; the agent gets the thread "Picked: #n instead of …".
- **None fits:** with a run, decision `none` (reasons, note; rejects the chosen version); without a run, the version is rejected with a reason.
- **Comment:** a comment on the current version.

So that "Looks good" and "Take" are one step and can be undone, **every `picked` decision by a human approves the chosen version in the target**, in the same transaction. In a raw set this happens only if the request names the version the human is looking at (`version`), because there the agent decides with `set_built` which version belongs to a candidate. For `none`, `version` is checked the same way. If it does not match, the server answers 409 `version_changed` and writes nothing. Row and pass always send the version shown. An unbuilt choice has no version to approve. This changes ADR 0020 ("the target stays a draft; approving is a separate step"): approved is the human's check mark (ADR 0021), and it belongs on what the human confirmed.

**An agent never overrides a human's verdict.** On a version with status `approved` or `rejected`, any status change by an agent returns 403 `agent_status_forbidden`. Only humans set these two statuses; the agent's way forward is a new version.

All verdicts are held for 5 s, as before, and can be withdrawn without trace in that time; this now also covers approving and rejecting an asset without a run.

What the agent learns is unchanged: the thread about the choice, the open rejection, the decision `none` in `list_open_feedback`.

### 4. The pass

`/p/<project>/pass` steps through the project's assets in state "New", one after the other (type filter in the address; same order as the list). For each asset:

- Name, path in the game, the run's note (two lines, expandable), progress ("3 of 8").
- The large view of the type with the existing viewers: sound with waveform that plays at once; image fitted; 3D, video and text as on the asset page.
- **Variants:** "Before" is the version to compare the current one with: the version in the game if it differs from the current one ("Game uses v2, current is v3" gives v2); otherwise the version of the most recently closed `usage` row that differs from the current one; otherwise the version before the current one. If there is none, the switch is disabled. Next to it the candidates of the current version's run (section 1), the agent's favorite marked. For images, "Before" can be blended with the comparison slider (F-13).
- **Keys:** Space play, `B` before, `1`–`9` candidate, `↵` Looks good or "Take #n", `X` None fits, `C` comment, `←`/`→` browse, `Esc` back to the project page. The verdict keys only work 300 ms after an asset appears (`PASS_TIMING.verdictKeyDelayMs`), so two quick presses of Enter cannot judge the next asset unseen.
- After a verdict, the next asset without a verdict follows; a sound plays at once.
- **The end** is reachable at any time: `→` past the last asset and "End pass" lead there, `←` goes back to the last asset; this sends and discards nothing. The end shows what was decided, what goes to the agent, how many were not judged, and "Mark the rest as seen", which names the number of unjudged assets of the snapshot (all types) and marks exactly those (`until = asOf`, 1 ms before the query started). Whatever is new since the snapshot stays new; the end says so in one sentence.

The pass has a phone layout ([ADR 0015](0015-phone-layout.md)): three large buttons (Looks good, Others, None fits), variants as a bar above them.

### 5. What goes away

- The "submitted" list: its sidebar entry, the side `pile` in `GET /inbox` and `GET /inbox/counts`, and the reasons `set_open` and `review`. The inbox has two sides again (`me`, `agents`).
- The "Candidate sets" tab and the set list of a project.
- The "Draft" and "In review" labels in the cast.

Whatever lay unjudged in "submitted" now simply sits in its state, and after the first "mark all as seen" without a mark.

### 6. Agents

- `docs/agents.md`, the MCP instructions and the `kiste` skill ask for `kiste init` and `kiste sync` in every repo that uses assets from Kiste; each repo reports under its own name ([ADR 0026](0026-consumers-per-project.md)).
- The note of a run (the set's description) starts with one sentence on why it exists; the cast shows the beginning. No new field.

### Reasons

- The number of assets grows slowly, the number of events quickly. A view whose unit is the asset does not overflow.
- The game says what matters: a sound the players hear counts more than yesterday's fifth attempt. The data for that exists since [ADR 0023](0023-in-game.md).
- With the timestamp, "new" is something one click clears. The rule "unless you choose otherwise, the favorite holds" thus also applies to the overview.
- Almost everything already existed: `usage`, runs per asset, the inbox queries, held decisions, the viewers, the slider, the shortcuts. New are one table, one query, one page and the pass.

## Rejected

- **"Delivery" as the entry point:** a history of agent sessions, each delivery shown as a diff against the game. It would need a new concept: either the agent names the delivery (API, CLI, MCP, skill), or Kiste guesses from time and tags, and guessing has already gone wrong for targets (ADR 0021, `hint-run-2`). A history is also no overview of the current state. If "New" regularly reaches three digits between two passes, this is the next step. Kept from it: "New" is ordered by time and shows the run's note.
- **A map of the project:** all assets as coloured cells on one screen. The best overview, but unfit for judging (sounds look alike) and, without meaningful areas, just a colourful carpet. It may become a second presentation of the same data later (the inventory strip of ADR 0029 is a step in that direction).
- **A separate verdict "keep the previous one":** which version the game uses is in `kiste.json` and only changes when the agent pulls again. "None fits" with a note tells the agent the same, without a new rule for the current version.
- **Showing the candidates of the newest run even if the current version comes from no run:** a quick "Take" would then push aside the agent's newer version. ADR 0021 defused "Looks good" for the same reason.
- **Seen per type**, so that a pass through sounds only marks sounds: three values instead of one, for a case the count on the button already explains.
- **A state "incoming"**: it would need a time limit for "fresh". Instead the row says "Game uses v2, current is v3".
- **An overview page across all projects:** at the time, the sidebar with "n new" covered it. [ADR 0029](0029-ui-kasten-with-stage.md) later made Start that page.
- **Keeping "submitted" as an extra state:** the same overflowing list in another place.
- **Groups by tags:** agents tag differently in each project.

## Consequences

- When a project is opened for the first time, everything not judged is "new". One click on "mark all as seen" clears it.
- Projects without sync show only "Waiting for you", "New" and "Inventory". The full benefit depends on agents running `kiste sync` for every project.
- "Approved" from now on means "a human confirmed it"; runs decided earlier do not get the check mark retroactively.
- Sets without a target that are not waiting appear in no project any more, only in the library.
- The contract changes: `InboxSide` loses `pile`; `project_seen` and the cast routes (`GET /projects/{project}/cast`, `PUT /projects/{project}/seen`, `GET /cast/counts`) are added; the client is generated from OpenAPI as always.
- The cast query must first load the states and then only the content of the page, and stay within N-3 (load test with 100,000 versions).

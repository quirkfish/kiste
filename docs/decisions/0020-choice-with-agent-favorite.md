# ADR 0020: Choice with the agent's favorite, projects created by agents

- Status: accepted
- Date: 2026-11-04
- Supersedes [ADR 0014](0014-outcome-of-a-run.md) and the addendum on candidate tiles in [ADR 0012](0012-web-ui-workshop-and-library.md); amends [ADR 0006](0006-candidate-sets-as-special-assets.md) (marks, promotion) and [ADR 0016](0016-project-roles-and-membership.md) (creating projects).
- Amended by [ADR 0021](0021-inbox-only-for-questions.md): a set with a favorite no longer waits for a human; raw sets; "Looks good" no longer changes the current version; the "Picked …" thread hangs on the candidate; "Picked" only after a human decision.
- Amended by [ADR 0025](0025-cast-and-pass.md): every human `picked` decision approves the pick's version; the "Candidate sets" tab is gone, runs are shown on their asset.
- Amended by [ADR 0008](0008-api-tokens-scopes-and-project-restriction.md#amendment-2026-12-21-the-scope-verdict-d-2) (amendment 2026-12-21): a token decides a set only with the scope `verdict` besides `write`.

## Context

Agents produce candidate sets faster than a human can review them. The human wants to pick one candidate quickly, sometimes keep more than one, and let the agent go on working with its own favorite as long as nobody picks otherwise. Agents should also be able to create projects themselves.

Before this ADR, three mechanisms answered the same question ("which one?"): a mark per candidate (`none`/`favorite`/`rejected`, one field shared by agent and human), promotion per candidate (choose a target, irreversible), and an outcome on the set (`refine`/`none` with reasons, note, basis and `rejectAll`). The web UI added a checkbox selection, a "finale" with "best" and points, and a step bar. The agent had to combine four signals and had no state it was allowed to keep working with. In practice almost all sets had at most six candidates, and the finale was never used.

## Decision

### Terms

- **Favorite:** the candidate the agent recommends; at most one per set.
- **Pick:** the candidate that counts. First the favorite, then the one a human takes.
- **Target:** the normal asset (`kind = asset`) in which the pick lives as a version.
- **Keep:** another candidate saved as its own new asset.
- **Decision:** a human closes the set with "Looks good" or "Take" (both `picked`) or "None fits" (`none`).
- **Superseded:** a newer set with the same target exists that is decided or is itself waiting (active, with at least one candidate). An empty or archived undecided run does not supersede, otherwise nothing would wait for that target any more.

### Agent

This applies to agent tokens (accounts of kind `agent`); the agent instructions require an agent token for this loop.

1. **Create a set** (`POST /projects/{project}/candidate-sets`, MCP `create_candidate_set`, `kiste set create --target`) with an optional `target`: ref or ID of an existing asset of kind `asset` in the same project, not archived. An invalid target gives 422; one the token cannot see looks like an unknown one. Without `target`, a set with `derivedFrom` inherits the target of its predecessors if they have exactly one; if they name different targets, 422, and the agent passes `target`. The target cannot change later.
2. **Set the favorite:** `PUT /candidate-sets/{id}/favorite {number}`, MCP `set_favorite`, `kiste set favorite <project/set> <n>`, with `Idempotency-Key`, scope `write`, agent accounts only (otherwise 403 `agent_only`, also for the admin token). In one transaction:
   - The candidate becomes a new, **current** version of the target (same blobs, renditions, note, metadata; provenance plus `candidate: { set, number }`; creator stays the candidate's creator; status `draft`). If the candidate already is a version of the target (an earlier favorite), that version becomes current again instead of a second copy.
   - Without a target, a new asset is created in the set's project, named after the set without the run suffix ("Anchor, run 1" becomes "Anchor"); it becomes the set's target.
   - Favorite and pick point to the candidate. A new favorite before the decision replaces the old one the same way.
   - After a decision: 409 `set_decided`.
   - The response carries the set with `favorite`, `pick` and `target` (ref, version, link). With the target's `project/asset` the agent keeps working at once (`kiste pull`, `get_download_url`).
3. **Without a favorite** nothing is created; the set waits for a human.
4. **Adding candidates** to a decided set gives 409 `set_decided` on every path (`add_candidates`, upload intent, `POST /assets/{id}/versions`); the agent creates a follow-up set.
5. **Feedback** (`list_open_feedback`, `kiste feedback`): the group of a set carries `decision` {`kind`, `pick` (number, ref and version in the target), `favorite` (number or `null`), `reasons`, `note`, `by`, `at`}.
   - `picked` is information and appears only within the `since` window (seven days without `since`).
   - `none` stays open until a follow-up set with `derivedFrom` on this set is created after the decision.
   - If a human took a candidate other than the favorite, the agent sees an open **thread** about it (see "Take") and resolves it with `resolve_comment` once it has caught up. No new feedback type.
   - A pick rejected by "None fits" appears as an open rejection of the target, like any rejected version (open as long as it is the current one).
6. Agents never decide: `PUT /candidate-sets/{id}/decision` with an agent token gives 403 `agent_decision_forbidden`, like `agent_status_forbidden` for status changes.

### Human

The set page (`/p/<project>/sets/<set>`) shows the candidates side by side as a contact sheet. The favorite carries "Agent's favorite", the pick "Picked" with a link to the target, kept candidates "Kept" with a link to their asset. A decided set shows a slim band with the decision (kind, person, date, reasons, note).

Actions (role editor or higher, otherwise hidden; they stay available after a decision):

- **Looks good** (only when there is a pick): `PUT /candidate-sets/{id}/decision {kind: "picked", number}` with the number of the pick the human saw. If the agent has set a different favorite in the meantime, the one the human saw still counts. Its effect on the current version was changed by [ADR 0021](0021-inbox-only-for-questions.md) (it only confirms) and [ADR 0025](0025-cast-and-pass.md) (it approves).
- **Take** on a tile: `PUT /candidate-sets/{id}/decision {kind: "picked", number, makeCurrent: true}`. The candidate becomes the pick exactly like a favorite (a new current version of the target, or its existing version there becomes current again; without a target a new asset that becomes the target). If the candidate differs from the favorite, the server creates a thread on it in the same transaction, authored by the human: "Picked: #3 instead of your favorite #2." An open thread of this kind from an earlier pick of the same set is resolved.
- **Keep** on a tile: `POST /candidate-sets/{id}/promote` with `new-asset`; the name is the main file's name without extension. Not a decision; the human stays on the set. Allowed on every candidate except the pick and already kept ones, including a displaced favorite.
- **None fits …**: `PUT /candidate-sets/{id}/decision {kind: "none", reasons?, note?}`, with the fixed list of reasons and a note of at most 2000 characters. If there is a pick, its version in the target becomes `rejected` in the same step, with the note as reason; later versions the agent built on it stay as they are. The pick stays stored (`decision.pick`).
- **Undo:** every decision is held back for 5 s and can be cancelled without trace; until then the server sees nothing. If the page is left or reloaded during that time, the action is sent at once (`fetch` with `keepalive`); signing out sends it first. If it fails (for example 403 because the role is gone, or no connection), a notice stays until closed, with "Retry" using the same `Idempotency-Key`. After that, a new decision replaces the old one (if two humans decide almost at once, the later one counts), and a kept asset is archived. There is no way to withdraw a decision (`DELETE`).

The web UI dropped the star, ✕, checkbox selection, filters by mark, "best", the step bar, the finale, the promote dialog with target search and the outcome band. Library, search and set lists show "n candidates" and the pick, if any, instead of mark counters.

### Data model and API

- **Migrations:**
  - `candidates`: `mark`, `marked_by`, `marked_at` and their index are removed. New `target_version_id` (the candidate's version in the target, if it ever was favorite or pick). `promoted_version_id` now means "kept as" and only refers to separate assets.
  - `assets` (sets only): new `set_favorite_id` and `set_pick_id` (both on `versions.id`, a candidate of the set), `set_target_id` (on `assets.id`) and `set_pick_thread_id` (on `comments.id`, the last "Picked … instead of …" thread). `set_outcome` holds the decision with `picked` | `none` instead of `refine` | `none`; `set_outcome_basis` is removed; reasons, note, `by` and `at` stay.
  - **Existing data:** `refine` becomes `none`. A set without outcome but with promoted candidates becomes `picked` (by and at of the last promotion; the last promoted candidate is the pick, its asset the target). A set without outcome whose candidates are all rejected becomes `none`. All other sets wait like new ones without a favorite.
- **Routes:** new `PUT /candidate-sets/{id}/favorite` and `PUT /candidate-sets/{id}/decision` (both idempotent; `decision` needs scope `write`, and for `none` also `comment`). Removed: `PATCH /candidate-sets/{id}/candidates` (marking), `PUT` and `DELETE /candidate-sets/{id}/outcome`, and the `?mark=` filter. `POST /candidate-sets/{id}/promote` only accepts `new-asset` (keep, `kiste set promote --new`); a candidate reaches an existing asset only as favorite or pick.
- **Audit:** new `set.favorite_set` and `set.decided` (kind, number, replaced decision). Old `set.outcome_set`/`set.outcome_cleared` rows stay readable.

### Projects created by agents

- `POST /projects` also accepts **agent tokens without project restriction** (stored project list empty) with scope `write`. Restricted agent tokens and personal tokens get 403 `token_not_allowed`; sessions without global admin rights get 403 `admin_required`.
- The route takes an `Idempotency-Key`. If the slug (given or derived from the name) is taken, an agent gets 409 `slug_taken` with the existing project in `error.details.project`, instead of a number being appended as for humans. So an agent in a new session sees that the project already exists.
- The new project has no members. Global admins see it like any project; the creating token reaches it at once. An admin adds members when needed.
- MCP `create_project` {`name`, `slug?`, `description?`, `idempotencyKey?`} and `kiste project create <name> [--slug] [--description]`. Audit `project.created` with the agent as actor.

## Rationale

- One question, one value: the **pick**. The agent never waits: its favorite is at once a real asset with a stable ref, and a later human pick is a version of the same asset. The agent's ref stays valid and points to the human's pick.
- Whoever cannot keep up sees only the newest run per target; older runs are not in the way.
- Almost everything existed already: promotion, current version, status `rejected` with open rejection, threads with `resolve_comment`, closing via `derivedFrom`. New are a few columns, two routes and the tools for favorite and project.
- Unrestricted tokens reach every new project anyway; for restricted ones it would be unclear how they get access to their new project ([ADR 0008](0008-api-tokens-scopes-and-project-restriction.md)).

## Rejected

- **Pick only as a mark inside the set:** the agent would work with `project/set#2`; if the human decides otherwise, that ref still points to the old candidate.
- **The set itself becomes the asset** (current version = pick): versions of a set would be alternatives instead of history, which breaks the version list, comparison and feedback.
- **Further kept candidates as versions** of the same asset: series and alternatives are separate things.
- **A separate feedback type "pick changed"** with its own acknowledgement: a new mechanism, invisible in the comments.
- **Favorite with a personal token:** creator of the candidates and the deciding human would be the same person; own threads and decisions do not appear in one's own feedback, so the agent would never learn of the changed pick.
- **"Looks good" without a number:** if the agent sets a new favorite after the human looked, the human would confirm a candidate they never saw.
- **A separate scope "create projects"** ([ADR 0008](0008-api-tokens-scopes-and-project-restriction.md) rejected finer scopes), **token issuer becomes project admin**, **agent names members:** more rules for a case with a single admin.
- **A one-click shortcut in the web UI only:** does not change the server and gives the agent neither favorite nor state.

## Consequences

- The library shows drafts from agent favorites also for sets nobody has looked at. That is intended: as long as nobody picks otherwise, the favorite counts.
- If the agent names an existing target, its favorite becomes its current version at once, even above an approved one. Whoever needs the approved one addresses it by its number.
- If a human later decides a superseded set, its pick becomes the current version of the target, even above the favorite of a newer run; the agent sees the thread.
- To let an agent create projects, give it a token for all projects. Humans without admin rights see projects created by agents only once an admin adds them.
- Independent rating by several people (F-24) is dropped together with the marks.

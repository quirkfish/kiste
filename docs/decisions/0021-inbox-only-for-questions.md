# ADR 0021: Inbox only for questions, the favorite counts, raw sets

- Status: accepted
- Date: 2026-11-11
- Amends [ADR 0020](0020-choice-with-agent-favorite.md) (which sets wait, favorite, "Take", "Looks good", the "Picked" label) and [ADR 0012](0012-web-ui-workshop-and-library.md) (what the inbox shows).
- Amended by [ADR 0025](0025-cast-and-pass.md): every human `picked` decision approves the pick's version; runs and candidates appear in the project's cast and in the pass.
- Amended by [ADR 0029](0029-ui-kasten-with-stage.md): the inbox is no longer a page; "Waiting for you" is shown as "Questions for you" on Start and links to the asset or set page where the decision is made. The reasons and `GET /inbox` stay.

## Context

With several agents in several projects, the inbox "Waiting for you" filled up faster than a human could work through it: hundreds of sets and review requests. The agent's work should not stop because the human cannot check right now, as long as the assets can be found later. If nothing fits, the agent creates a new set, and the old one can be archived.

Findings on a real instance:

- **A favorite did not end the waiting.** The favorite is already the current version of its target and the agent works with it, but under ADR 0020 the set still waited for a human. Many targets also appeared a second time as review requests.
- **A set without a target was never superseded** (`NULL = NULL` never matches), so old sets without a target waited forever.
- **Raw sets:** in pipelines the agent picks a candidate and builds the asset from it with a script (cutting, tiling, converting). Example: a set of four uncut two-second recordings, and an asset whose version 1 is the trimmed half-second game sound with provenance `sources: ["<project>/<set>#1"]`. `set_favorite` would put the raw recording as a new current version above the built sound, so the agent rightly set no favorite, and every such sound was listed twice in the inbox.
- **Follow-up runs with a new target:** a run created without `target` and without `derivedFrom` got its own new target from its favorite. The older run for the old target was not superseded and kept waiting.
- No path led from an asset back to its set; the provenance `candidate: {set, number}` was only visible as JSON in the metadata panel.
- Approving had no consequences in practice; it was a "seen" check mark (`kiste pull` fetches the current version, not the approved one).

## Decision

### "Waiting for you": only questions

- **A set waits** only while it has no decision, at least one candidate and **no favorite**, and is not superseded (plus, as before: active, role editor or higher). A set with a favorite never waits; the favorite counts until a human decides otherwise. A set without a favorite means the agent explicitly leaves the choice to the human.
- **Superseded** stays as implemented: a later set in the same project with the same target supersedes an older one if it is decided, or active with at least one candidate, with or without a favorite. The query only adds `a.set_favorite_id IS NULL` for the waiting set.
- **Review requests leave the inbox** (reason `review` is dropped from "Waiting for you"). The status `review` stays the agent's sign that it considers a version finished.
- "Waiting for you" keeps: sets without a favorite (`candidates`), mentions (`mentioned`) and reported fixes (`fix_reported`). "Waiting for agents" (today "With agents" on Start) is unchanged.

### Raw sets

For sets whose candidates are raw material from which the agent builds the asset. Kiste never copies a candidate of such a set into the target; the agent always builds the asset.

- **Flag at creation:** `raw: true` on `POST /projects/{project}/candidate-sets`, MCP `create_candidate_set`, CLI `kiste set create … --raw` (or `--no-raw`). Without it, a set with `derivedFrom` inherits the flag from its predecessors if they agree (otherwise 422, and the agent passes `raw`); otherwise it is `false`. It cannot change later. Stored as `assets.set_raw`; the API shows `raw` on the set.
- **Report a built version:** `PUT /candidate-sets/{id}/built {number, asset?, version?}`, MCP `set_built`, CLI `kiste set built <project/set> <n> [--asset <project/asset>] [--version <n>]`. Scope `write`, agent accounts only (otherwise 403 `agent_only`), with `Idempotency-Key`, allowed after a decision too. Only in raw sets (otherwise 409 `set_not_raw`).
  - `version` is a version number of the target; without it, the current one.
  - If the set has a target, `asset` is missing or equals the target (otherwise 422 `target_mismatch`). If it has none, `asset` names one (ref or ID, kind `asset`, the set's project, not archived; otherwise 422; one the token cannot see looks unknown), and it becomes the set's target.
  - Effect: the version becomes the candidate's version in the target (`candidates.target_version_id`). A version belongs to at most one candidate: if another candidate of the same set had it, that one loses it; if a candidate of another set has it, 409 `version_taken`. Favorite, pick, decision and the target's current version do not change; `set_built` is bookkeeping only (the upload already made the version current). If the candidate is not the set's pick, the response says so (`isPick: false`), so the agent notices that the human picked differently.
  - Audit `set.built` with number, target and version.
- **Favorite:** in a raw set only for a built candidate (otherwise 422 `not_built`). Its built version becomes the target's current version. So the agent first reports `set_built`, then calls `set_favorite`.
- **Take** (human): a built candidate behaves as usual, its version becomes current. An unbuilt one becomes the pick without Kiste copying anything or creating a target. The agent gets the thread "Picked: #3 instead of your favorite #1. Build a new version from it." (without a favorite: "Picked: #3. Build a new version from it."). The agent checks that the thread is still open, builds, uploads the version to the target, reports it with `set_built` and resolves the thread with `resolve_comment`.
- **None fits** rejects the pick's version in the target, as in ADR 0020; if the pick is not built, the favorite's version in the target, if there is one.
- **Pick without version or target:** in the API, ref, version and link of the pick (`SetPick`, i.e. `decision.pick` and the pick on the set) are nullable: version and link `null` means "not built yet", ref `null` means "no target yet". The number is always set.

### For all sets

- **"Looks good" only confirms** and never changes the target's current version: it sets the decision `picked` with the displayed pick (`makeCurrent: false`). The candidate must already be a version of the target (otherwise 409 `not_in_target`, except in raw sets). Otherwise a late "Looks good" would push aside versions the agent uploaded after its favorite.
- **"Take" makes a candidate's version the current one** (`makeCurrent: true`; in a raw set it asks the agent to build an unbuilt candidate). It is offered on every candidate except the pick, and also on the pick when its version is not the target's current one (for example because a newer run or a later upload replaced it). This is how an old run is brought back explicitly.
- **Rejected back to draft:** every `picked` decision resets a rejected version of the pick in the target (for example "None fits" first, then "Looks good"). Since [ADR 0025](0025-cast-and-pass.md) it is approved instead.
- **The "Picked …" thread always hangs on the picked candidate** (not on the version in the target), because its creator is the set's agent: so it appears in that agent's `list_open_feedback` and in "Waiting for agents", no matter who uploaded the target's current version. It follows from the decision: if the decision is `picked` and the pick differs from the favorite, or is unbuilt in a raw set, there is exactly one open thread for this pick (Kiste creates it if missing, authored by the human). If the pick changes or the decision becomes `none`, Kiste resolves an open thread of an earlier pick.

### The asset shows its runs

- An asset shows its **runs**: the active sets in the same project with at least one candidate whose target it is, newest first (`GET /assets/{id}/runs`, type `AssetRun`). Per run: name (link to the set page), number of candidates, favorite and pick with number (or "no pick yet"), whether a human decided, and "Raw material" for raw sets. Archived and empty sets are left out. Today the list is in the "Details" tab of the asset page ([ADR 0029](0029-ui-kasten-with-stage.md)).
- If the asset's current version comes from the pick of a run (the pick's `target_version_id` is the current version; since a version belongs to at most one candidate, that is at most one run), that run comes first ("From set …, n more candidates"). Otherwise the list starts with the newest run. So nobody lands in an old run by accident.
- The data comes from the relation set → target (`set_target_id`) and `target_version_id`, not from the provenance of single versions.
- **The set page stays where it is after a decision**; the slim band shows the decision, the pick links to the target.
- **"Picked" appears only after a human decision**, everywhere: set lists, set cards, the library and the set's tiles. Before that the favorite carries only "Agent's favorite", lists show "Agent's favorite: #n", and the link to the version in the target sits on the favorite badge.
- In a raw set, taking an unbuilt candidate tells the human that the asset stays as it is until the agent has built a new version from it.

### Existing data

A migration backfills raw sets from provenance: for undecided sets without a favorite, it looks at non-archived versions of assets of kind `asset` in the set's project whose `provenance.sources` name exactly one candidate (`<project>/<set>#<n>` or `<project>/<set>@<n>`). If those versions name candidates of one set and resolve to exactly one asset A and one number n, and the set has no target or target A, then the set becomes raw, A its target, the newest of these versions of A the version of candidate n in the target, and favorite and pick become n. The current version of A stays. Everything else is unchanged. Old undecided sets that still waited afterwards were archived (archiving is reversible).

### Agent instructions

The MCP `SERVER_INSTRUCTIONS` and hints, `docs/agents.md` and the CLI help say:

- Pass `target` when the asset exists; a follow-up run for the same asset names the same target or `derivedFrom`.
- Set a favorite whenever you can choose; a set without a favorite is a question to the human.
- If you build the asset from the candidate, create the set with `raw`, upload the result as a version of the target (provenance `sources: ["<project>/<set>#<n>"]`), report it with `set_built`, then set the favorite. A "Picked: … Build a new version from it." thread means: do the same for the taken candidate and resolve the thread; check before uploading that the thread is still open (otherwise the human has picked differently in the meantime).
- A series of different motifs (nothing to choose) does not belong in a set but as separate assets in the project.

## Rationale

- The inbox should only show what cannot go on without the human. A favorite does not block anything (the agent keeps working), a review request does not either (approving has no consequence). What remains are real questions.
- The mix-up of old and new runs disappears: runs with a favorite are not in the inbox, and whoever wants to change a pick starts at the asset, which shows its runs and the run of its current version first.
- In pipelines the candidate is not the asset. Copying the raw file over the built asset is wrong, even when the human picks. So "raw" is a property of the set, and the agent links every built version explicitly to its candidate; `target_version_id` already meant "this candidate is version v of the target". If a human takes several built candidates in turn, each one's built version becomes current.
- "Looks good" means "leave it like this", "Take" means "this should be the asset". Each word has one effect; only who explicitly wants it changes the current version.
- Almost everything existed: target, pick, `target_version_id`, the "Picked … instead of …" thread, comments on candidates, `resolve_comment`, archiving, the status filters of the project view.

## Rejected

- **All candidates as assets in the project:** [ADR 0006](0006-candidate-sets-as-special-assets.md) rejected that because of the flood in lists and search. The favorite goes into the project; the other candidates are one click behind it.
- **The agent sends the human a link to the set when the asset is not liked:** the link would sit in the chat of an agent session that may be long closed. The asset shows its runs itself; the agent learns of the changed pick through the thread.
- **A separate list "new since your visit":** it would fill up just like the inbox.
- **Review requests grouped by project in the inbox:** approving is only a check mark without consequence.
- **Inherit the target by equal name** (a follow-up set without `target` takes the asset with the same name): guessing; similar names for different things would be merged. Instead instructions and `target`.
- **A built favorite as marker of the last favorite** (`builtAs` on `set_favorite`, a "built" mark on the set): a raw set without a favorite would still have copied the raw file on "Take", and a new build after a changed pick would have had no link to its candidate.
- **Link via `sources` on every upload or when resolving the thread:** implicit and ambiguous (several sources, sources only as references). Explicit via `set_built`; `sources` only once for existing data.
- **Thread on the target's current version:** if someone else created it, the set's agent would not see the thread.
- **Permanently delete old sets:** archiving gets them out of the way and stays reversible. (Deletion came later with [ADR 0024](0024-trash-and-deletion-suggestions.md).)
- **Archive superseded or decided sets automatically:** they no longer appear as questions and stay reachable through the asset.

## Consequences

- Approving becomes an optional check mark. A team that needs a review queue uses the project filter "Status: In review".
- Favorites nobody has looked at stay drafts indefinitely. That is intended, as long as they can be found later.
- If a human changes the pick of an old run, its pick becomes the target's current version as in ADR 0020. The runs on the asset show which run is newest and where the current version comes from.
- In a raw set a changed pick waits for the agent; until then the asset stays as it was. If no agent is working in the project, the thread stays in "Waiting for agents".
- If the agent uploads a new build after the human has already picked differently again, it still becomes the current version (every upload becomes current). The instructions make the agent check the thread first, and `set_built` tells it when the candidate is no longer the pick.
- The "Picked … instead of …" thread hangs on the candidate in normal sets too; it shows on the set page, not on the asset page.

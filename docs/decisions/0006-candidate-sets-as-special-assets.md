# ADR 0006: Candidate sets as special assets

- Status: accepted
- Date: 2026-10-19
- Amended by: [ADR 0020](0020-choice-with-agent-favorite.md) replaced marks and promotion with the agent's favorite, the choice, the target asset and the decision. The model "set as asset, candidate as version" stays.

## Context

An agent stores the variants of a run as a candidate set, for example 41 ComfyUI images with different seeds (F-20). People review them in the contact sheet and choose one or more (F-21, F-22); candidates can be commented on as well (F-23). Candidates that are not kept stay archived and searchable.

A candidate therefore needs everything a version already has: files as blobs, automatic metadata (the prompt from the PNG), thumbnails, uploaded renditions, comments and full-text search. That pipeline is bound to versions: `renditions.version_id` and `comments.version_id` point to a version, the jobs (thumbnails, auto metadata) work with a version ID, and the full-text index has one row per asset.

## Decision

- **A set is an asset of kind `candidate_set`.** Column `assets.kind` (`asset` | `candidate_set`, default `asset`). **Each candidate is a version of the set**: the candidate ID is the version ID, the candidate number is the version number.
- **Table `candidates`** (`version_id` as key) holds what only candidates have, one row per version of a set. Today that is what [ADR 0020](0020-choice-with-agent-favorite.md) needs (target version, keep-as).
- **Shared provenance** (for example tool and workflow) is stored in `assets.shared_provenance` (sets only) and merged into each candidate's provenance when it is created; the candidate's own values (seed, prompt) win. There is no separate set table.
- **API:** `POST`/`GET /projects/{project}/candidate-sets`, `GET /candidate-sets/{id}` (with candidates, cursor), `POST /candidate-sets/{id}/candidates` (up to 100 per request, all or nothing, blobs uploaded beforehand). Choosing and keeping are described in ADR 0020.
- **Full-text search:** a set has one row like any asset; its `prompt` column holds the prompts of all candidates (duplicates once) instead of only the current version's. `searchAssets` searches `kind = asset` by default, and only sets with `kind=candidate_set`; hits carry `kind`.
- **Generic routes** for details, versions, files, renditions, status and comments work for both kinds. "Set as current" makes no sense for a set and returns 422. A set's `current_version_id` points to the newest candidate; that provides type and preview image but has no meaning in the domain.

Reasons:

- **No rework of the pipeline:** metadata extraction, thumbnails, renditions, comments, file downloads and full-text search work for candidates without new pipeline code.
- **Copying a candidate into an asset is cheap:** blobs are addressed by SHA-256 and renditions point to blobs. The new version consists only of new rows, has thumbnails at once and creates no new blob.
- In the domain, a candidate is an immutable state with a main file, provenance and metadata, which is a version. The differences fit into a narrow extra table.

## Rejected

- **Separate tables** (`candidate_sets`, `candidates` with their own files, renditions and comments): renditions, comments and jobs hang off `version_id`. Separate tables would have needed polymorphic references (`owner_type`/`owner_id`) or duplicated tables, their own job handlers, a second comment mapping and a second full-text index, or a rework of every version function. The only gain would be not having to filter sets out of asset lists.
- **Candidates as normal assets with a shared tag:** 41 assets per run would flood lists and search, and the choice would have no place.

## Consequences

- **Where sets are filtered out** (default `kind = asset`): `searchAssets` (`GET /search`, which feeds the asset lists of the web app), `listAssets` (`GET /assets`, parameter `kind`), tag suggestions with counts (`suggestTags`, `GET /tags`), and open rejections (`openRejections`; a set has no current version in the domain sense).
- **Deliberately not filtered:** `GET /assets/{id}` and `GET /assets/by-ref` (the response carries `kind`), the version, file, rendition, status and comment routes, and archive, rename, tags and move. A version posted to a set via `POST /assets/{id}/versions` is a new candidate.
- **Every new list, counter or feed over assets must respect `kind`**, for example `list_open_feedback` (where comments on candidates belong) and exports.
- Sets and assets share the slugs of a project: a set "Anchor" takes `anchor`.
- `status` and `currentVersion` of a set describe only the newest candidate; UIs show the set's own information for `kind = candidate_set`. Setting the status of a candidate is technically possible but has no effect.
- When a candidate changes (for example the metadata job finds the prompt), the set is reindexed only if its set of distinct prompts changes. A run with one prompt and 100 seeds is indexed once, not 100 times.
- If a set is moved, versions already copied into other assets stay where they are.

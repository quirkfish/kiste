# ADR 0014: Outcome of a run and provenance chain

- Status: superseded by [ADR 0020](0020-choice-with-agent-favorite.md)
- Date: 2026-10-20

Two parts of this ADR live on in ADR 0020: the provenance chain `derivedFrom` and "none fits" with reasons and a note. The outcome "refine", the basis, `rejectAll` and taking an outcome back were dropped. This text keeps only what still holds.

## Context

A candidate set is an asset of kind `candidate_set`, and each candidate is a version (ADR 0006). Feedback to the agent knew comments on candidates, marks and promotions. Missing were:

- **"None fits"**: all candidates are rejected, but the agent learns neither why nor that it should start over.
- **The chain** run 1 → candidate 17 → run 2 → candidate 5 → asset. Promoting only recorded `candidate: { set, number }` in the provenance.

A comment on a set itself is not possible: `comments.version_id` is NOT NULL, and every version of a set is a candidate.

## Decision

- **The outcome is stored on the set**, in additive columns on `assets` (only for `kind = candidate_set`): `set_outcome`, `set_outcome_reasons`, `set_outcome_note`, `set_outcome_by`, `set_outcome_at`. ADR 0020 reuses these columns for its decision (`picked` or `none`).
- **"None fits"** carries reasons from a fixed list (`proportions`, `style`, `detail`, `prompt`, `technical`; `OUTCOME_REASONS`), given once per set, not per candidate, and a note of at most 2000 characters.
- **It stays open for the agent** in `list_open_feedback` until there is a follow-up set with `provenance.derivedFrom` pointing to this set, created after the decision. Every agent that created candidates in the set sees it, except the one who decided.
- **Provenance chain** (a convention in the free provenance JSON, no migration): `provenance.derivedFrom: [{ ref: "project/set", number: 17 }]`. `kiste set create --derived-from project/set#17,#11` and the MCP tool `create_candidate_set` (`derivedFrom`) set it. The server checks the references like `candidate` when promoting:
  - only sets **of the same project**, at most 100 references (`DERIVED_FROM_MAX`). As with promoting, a set in another project looks like an unknown one, so the response never reveals the name or link of a set that a project-restricted token may not see;
  - stored as `{ ref, number, set }` with the set's ID, because the ref changes on rename or move and the ID does not;
  - the response returns the chain as `derivedFrom` (current ref, name, link, ID, number) one level deep; to go further back, follow it set by set. If one of the two sets was later moved to another project, the predecessor is missing from the response (the project is the boundary of permissions); moving both keeps the chain.

### Reasons

- Additive columns are cheap. Making `comments.version_id` nullable would mean a table rebuild in SQLite and would touch feedback, counters and full-text search.
- The outcome is a statement about the run, not about a candidate, so it belongs on the set.
- The chain is provenance and therefore already at home in the free JSON (requirements, section 3: provenance with lineage).

## Rejected

- **Comment on the set** (`version_id` nullable): table rebuild, effects on feedback, counters and search.
- **Status on the set**: has no meaning in the domain (ADR 0006).
- **Mandatory reason per rejected candidate**: unusable with dozens of candidates. Reasons are given once per run; a comment per candidate stays possible.

## Consequences

- A partial index over sets with an outcome (`assets_set_outcome`) keeps feedback and the start page from reading all assets on every request.
- `docs/agents.md` describes `--derived-from` and the reasons.

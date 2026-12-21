# ADR 0022: Review as a third inbox list

- Status: superseded by [ADR 0025](0025-cast-and-pass.md)
- Date: 2026-11-24
- Amended by [ADR 0034](0034-model-thumbnails-from-the-viewer.md): attaching a rendition later replaces a thumbnail the 3D viewer made.
- Amended [ADR 0021](0021-inbox-only-for-questions.md) (review requests had left the inbox; a favorite took a set out of it) and [ADR 0012](0012-web-ui-workshop-and-library.md) (the inbox had two lists).

[ADR 0025](0025-cast-and-pass.md) replaced this list by the project's cast and the pass: the list "Submitted", the inbox side `pile` and the reasons `set_open` and `review` are gone, and "mark everything as seen" became a timestamp per human and project (`project_seen`). This record is kept for its reasoning, which ADR 0025 builds on.

## Context

After [ADR 0021](0021-inbox-only-for-questions.md) the inbox "Waiting for you" held only a handful of real questions, while hundreds of runs with an agent favorite and hundreds of versions "In review" had no view at all. The human felt lost: there was no place that answered "what has arrived that nobody has looked at yet". The search filter knew no field for decision, pick or favorite, so the list could not be filtered together either. The fallback ADR 0021 had named (the project filter "Status: In review") was only a sentence in the empty state, without a link.

ADR 0021 was right to narrow "Waiting for you"; the mistake was that the second list was missing. "Waiting for you" answers "what cannot go on without me". The other question is "what has arrived". The inbox machinery (list and detail, keyboard navigation, auto-advance, filters, undo, a decision bar for assets) was finished but fed with almost nothing.

## Decision

- A third inbox side `pile`, shown as **"Submitted"**: what an agent has submitted and nobody has looked at yet. Two reasons:
  - `set_open`: a set without decision, **with** a favorite, at least one candidate, not superseded, active, role editor or higher (the same query as `candidates`, with `set_favorite_id IS NOT NULL`).
  - `review`: the current version of an asset is "In review" and was not created by the caller; it drops out when the caller has an open root thread on that version (`open_thread`).
- **The list waits for nobody.** Its counter is quiet, nothing in it is due. "Waiting for you" stays the short mandatory list with the reasons of ADR 0021. An asset is never in both lists; "Waiting for you" wins.
- The decision bar for assets also works in "Submitted", so one key approves a version and moves on.
- No badge such as "Suggestion" on each entry; the line says what is there ("favorite among 6 candidates", "In review").
- Drafts stay out: a draft is by definition not submitted. The agent instructions say that finished work goes to `review`, also each motif of a series; `draft` is only for work in progress.

## Rejected

- **Reverting ADR 0021** (review requests and sets with a favorite back in "Waiting for you"): the mandatory list would overflow again.
- **An "open" filter in the search instead of a third side:** the backlog would sit in the library without decision bar, auto-advance or keyboard.
- **A "seen" flag per human and entry in the database:** new column, route and terms; "undecided" already means "not looked at".
- **Mixing "Submitted" into "Waiting for you":** a new question would drown among hundreds of entries.
- **Counts per project on a start page:** would rebuild the overflowing inbox in several copies.
- **Oldest first:** no ascending sort exists, and the backlog is not ordered by urgency.

## Consequences

- The backlog became visible and could be worked through with one key per entry.
- "Submitted" grew with every agent run. The next step named here, "mark everything as seen" with a stated count, was taken in [ADR 0025](0025-cast-and-pass.md), together with switching the unit from events (runs, versions) to assets.

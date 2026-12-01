# ADR 0012: Web UI with workshop and library (concept "control room")

- Status: accepted; large parts replaced by later ADRs (see below)
- Date: 2026-10-20
- Replaced by [ADR 0020](0020-choice-with-agent-favorite.md): the flow of a run (review → finale → outcome) and the inline decision on sets.
- Amended by [ADR 0021](0021-inbox-only-for-questions.md): what waits for a human (only sets without a favorite, mentions and reported fixes).
- Amended by [ADR 0022](0022-review.md) and [ADR 0025](0025-cast-and-pass.md): the project page is its own view again (the cast), and the "Candidate sets" tab is gone.
- Replaced by [ADR 0029](0029-ui-kasten-with-stage.md): the workshop with the inbox, the sidebar, colours, radii and fonts. The start page `/` (project wall, "Questions for you", "With Claude") takes the inbox's place.

## Context

The first web UI was a standard grey layout: header, project list on the left, and per project the tabs "Assets" and "Candidate sets". Sets and assets were separate worlds, although promoting turns one into the other. Nothing showed whose turn it was, human or agent. Agents could only be found under administration. The result was dull and confusing.

Kiste does two jobs that are only loosely connected:

1. **Library:** manage all assets, look at them quickly and pick one. "Do I already have something that fits?", "What did that look like?", "Which background music fits, or does something new have to be made?", for humans and agents.
2. **Generation:** agents deliver drafts (candidate sets). A human picks one and refines it further or takes it as is. "None fits" must be possible too. Comments can be pinned to a spot of the asset (ADR 0013).

Three concepts were designed and compared: A "control room", B "light table" and C "two tracks". A was chosen.

## Decision

What still holds today:

- **Library as its own area** next to the generation work, reachable from the sidebar at `/bibliothek`. Search by need, with filters and the sort orders relevance and "approved first" (`approved`, F-46). Hits show a preview (image, 3D, text excerpt, audio). Quick Look with the space bar. Selection: copy the reference (`project/asset`), compare, download (F-47). An "Agent view" line shows the equivalent `kiste search` command. "Nothing suitable?" only produces a brief to copy; Kiste starts nothing and assigns nothing. The current filter set and layout of the library are in ADR 0029, section 6.
- **What waits for whom is derived, not assigned.** Lists of what waits for a human and what waits for agents are computed from data that exists anyway (status, decisions on sets, threads, mentions). The view for agents mirrors what `list_open_feedback` shows them. There is no assignment and no due date (requirements, section 7). The queries are `GET /inbox` and `GET /inbox/counts`; since ADR 0029 they feed "Questions for you" and "With Claude" on the start page.
- **Agents are visible:** agents are rounded squares with a robot icon, humans are circles. The shape carries the difference, not the colour. "Active … ago" comes from the last token use (F-73); since ADR 0029 only global admins see it, under administration.
- **Keyboard first:** the main actions have single-key shortcuts and a help overlay. The concrete keys have changed since: approve and reject on the asset page are `A` and `R`, the library uses `J`/`K`, `X` and the space bar, and `⌘K` focuses the library search (ADR 0029). The pass and the set page have their own keys (ADR 0025, ADR 0029).

What was decided here and is replaced:

- Two sidebar areas "Workshop" (inbox, waiting for agents) and "Library", with projects only as filters: replaced by the start page, the project pages of ADR 0025 and the sidebar of ADR 0029. Addresses under `/p/<project>/…` stayed valid throughout.
- The flow of a run (contact sheet → finale with favourites side by side → outcome "take", "take & refine", "new run" or "none fits"): replaced by ADR 0020.
- Light palette, radii and the font Instrument Sans: replaced by the tokens and fonts of ADR 0029. JetBrains Mono for numbers, seeds and commands stays. Fonts are self-hosted via `@fontsource` (N-5). Dark mode (F-111) exists.

### Reasons

- Concept A answered "confusing" most directly: the entry point says what needs attention now, and the cycle of generating and judging (requirements, section 1) becomes the structure.
- Both jobs get their own space instead of sharing tabs.

## Rejected

- **B "light table"** (dark wall of images): best for judging images, but whose turn it is only showed as small markers, and text, audio and JSON fit poorly on a wall. Taken over later: dark mode and a dark, neutral stage for judging (ADR 0029).
- **C "two tracks"** (history as a dialogue): makes the cycle itself visible, but needs long pages and shows images small; the highest effort. Taken over later: the history of an asset.

## Consequences

- The lists of what waits for a human must never become task management: no "assigned to" field, no due date.
- Search must handle "need": partial word matches (OR) with ranking and "approved first" (F-46); the API default stays AND. Agents need tags and a description when they create assets (CLI and MCP).
- Requirements touched: F-46 (search by need), F-47 (selection in the library), F-53 (anchored comments), F-115 (lists of what waits). F-25 and F-26 were changed later by ADR 0020.

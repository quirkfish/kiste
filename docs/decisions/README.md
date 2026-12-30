# Architecture decision records

Each record explains one decision: the context, what was decided, the alternatives that were rejected and the
consequences. They are the "why" behind the code; what Kiste does today is described in [features.md](../features.md)
and [agents.md](../agents.md).

## How records change

- Records are numbered in sequence and never renumbered or deleted. A new decision gets the next free number, with the
  sections Context, Decision, Rejected and Consequences.
- A record that a later one changes says so in its header: "Amended by" (parts changed) or "Superseded by" (replaced as a
  whole; the text stays for its reasoning). The newer record names what it amends or supersedes.
- A narrow change to one record, such as a decision on a single question, can instead be a dated section
  "Amendment YYYY-MM-DD" at the end of that record, with a line in its header.

## Index

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-tech-stack.md) | Tech stack | accepted |
| [0002](0002-typescript-without-build.md) | TypeScript without a build step for Node packages | accepted |
| [0003](0003-distroless-runtime-image.md) | Distroless runtime image | accepted, amended |
| [0004](0004-sessions-for-web-tokens-for-agents.md) | Sessions for the web UI, tokens for scripts and agents | accepted, amended |
| [0005](0005-text-viewer.md) | Text viewer with Shiki and react-markdown | accepted |
| [0006](0006-candidate-sets-as-special-assets.md) | Candidate sets as special assets | accepted, amended |
| [0007](0007-csp-of-the-app-shell.md) | Content Security Policy and security headers of the app shell | accepted |
| [0008](0008-api-tokens-scopes-and-project-restriction.md) | API tokens, scopes and project restriction | accepted, amended |
| [0009](0009-presigned-urls.md) | Presigned upload and download URLs | accepted, amended |
| [0010](0010-cli-as-bundle.md) | The CLI as a bundled file, served by the server | accepted, amended |
| [0011](0011-idempotency-and-robustness.md) | Idempotency of creating requests, robustness of uploads and jobs | accepted, amended |
| [0012](0012-web-ui-workshop-and-library.md) | Web UI with workshop and library | accepted; large parts replaced |
| [0013](0013-anchored-comments.md) | Anchored comments | accepted |
| [0014](0014-outcome-of-a-run.md) | Outcome of a run and provenance chain | superseded by [0020](0020-choice-with-agent-favorite.md) |
| [0015](0015-phone-layout.md) | Phone layout of the web UI | accepted |
| [0016](0016-project-roles-and-membership.md) | Project roles and membership | accepted, amended |
| [0017](0017-accounts-invitation-and-reset.md) | Accounts, invitations and password reset | accepted, amended |
| [0018](0018-audit-log.md) | Audit log | accepted, amended |
| [0019](0019-guest-links.md) | Guest links | accepted, amended |
| [0020](0020-choice-with-agent-favorite.md) | Choice with the agent's favorite, projects created by agents | accepted, amended |
| [0021](0021-inbox-only-for-questions.md) | Inbox only for questions, the favorite counts, raw sets | accepted, amended |
| [0022](0022-review.md) | Review as a third inbox list | superseded by [0025](0025-cast-and-pass.md) |
| [0023](0023-in-game.md) | "In game" from a list in the consumer's repo | accepted, amended |
| [0024](0024-trash-and-deletion-suggestions.md) | Trash with a deadline, deletion suggestions from agents | accepted, extended, amended |
| [0025](0025-cast-and-pass.md) | Cast and pass | accepted, amended |
| [0026](0026-consumers-per-project.md) | Named lists per consumer for "in game" | accepted, amended |
| [0027](0027-cleanup-per-state.md) | Cleanup per state; runs go to the trash with their asset | accepted |
| [0028](0028-needed-for.md) | "Needed for …": keeping assets outside the game | accepted |
| [0029](0029-ui-kasten-with-stage.md) | "Kasten" UI with a stage ([mockup](0029-mockup.html)) | accepted, amended |
| [0030](0030-license.md) | License: AGPL-3.0 for the application, MIT for the API client | accepted |
| [0031](0031-cli-tokens-per-server.md) | The CLI keeps one token per server | accepted |
| [0032](0032-npm-package-names.md) | Package names `@quirkfish/kiste` and `@quirkfish/kiste-api` | accepted |
| [0033](0033-blob-access-and-judged-versions.md) | Blobs only with access; agents keep judged versions as they are | accepted, amended |
| [0034](0034-model-thumbnails-from-the-viewer.md) | Model thumbnails from the 3D viewer | accepted |
| [0035](0035-deleting-archived-projects.md) | Deleting archived projects for good | accepted, amended |
| [0036](0036-storage-usage.md) | Storage usage per project and in total | accepted |
| [0037](0037-media-duration-from-container-headers.md) | Duration of audio and video from container headers | accepted |
| [0038](0038-setup-and-connecting-an-agent.md) | Setup by an agent or by hand, connecting an agent in one step | accepted |

The header of each record names the records that amend it.

# ADR 0035: Deleting archived projects for good

- Status: accepted
- Date: 2026-12-21
- Amends [ADR 0016](0016-project-roles-and-membership.md) (a new project-admin action, never with a token) and [ADR 0024](0024-trash-and-deletion-suggestions.md) (something besides a trashed asset is deleted for good, without a trash period)
- Issue: #83
- Amended 2026-12-21: the web UI confirms with a plain "Are you sure?" and offers the action in the archived list too (last section)

## Context

Projects could only be archived ([ADR 0016](0016-project-roles-and-membership.md), [ADR 0029](0029-ui-kasten-with-stage.md)):
reversible, nothing deleted. A project that is over keeps its files in the store forever. Assets have a trash with a
deadline and permanent deletion ([ADR 0024](0024-trash-and-deletion-suggestions.md), [ADR 0027](0027-cleanup-per-state.md)),
but trashing every asset of a project one by one is tedious, assets in game or needed cannot be trashed at all, and the
project row, its members and its "in game" lists stay anyway. Rainer wants archived projects, including their assets,
to be deletable.

## Decision

1. **Only archived projects, at once.** `DELETE /projects/{project}` deletes a project only if it is archived (otherwise
   409 `project_not_archived`). Archiving stays the reversible step; deleting is final and immediate, without a trash
   period on top: the archive already is the waiting room. The body must confirm the slug (`{"confirm": "<slug>"}`,
   otherwise 422 `confirm_mismatch`), so a script or a misclick with the wrong ID deletes nothing.
2. **Who.** Project admins of that project and global admins, by session, plus the admin token (`noToken` in
   `ROUTE_ACCESS`; a token gets 403 `token_not_allowed`, an editor 403 `insufficient_role`). Agents never: there is no
   MCP tool and no CLI command, as for permanent deletion of assets.
3. **Preview.** `GET /projects/{project}/deletion-preview` (same access) returns what goes with the project: assets
   (trash included), candidate sets, versions, comments, guest links, members, assets in game and needed (count and the
   first 20 names), and the files only this project references with their size. The size is approximate: an upload of
   the same content in the meantime keeps a file.
4. **In game and needed do not block.** The project was archived on purpose, and the consumer's repository keeps its
   files; the dialog names those assets with a warning instead. Afterwards `kiste sync` and `kiste pull` of that
   game answer 404: the project no longer exists.
5. **What goes, in one transaction** (`deleteProject` in `packages/core/src/db/project-deletion.ts`): assets and
   candidate sets with versions, file and rendition references, candidates, comments with mentions, status history, tag
   links, "in game" rows (all consumers), guest links, search index and jobs; members and passes; the project in the
   memberships of invitations; references from other projects (a set's target there, kept candidates) are cleared as
   in `purgeAsset`. Set-based statements with subqueries, not a loop over `purgeAsset`.
6. **Token project lists.** The project is removed from every token's list. A list that becomes empty would mean "all
   projects" ([ADR 0008](0008-api-tokens-scopes-and-project-restriction.md)), so such a token is **revoked** instead and
   keeps its (now dangling) list; it is shown as revoked. Tokens without a list (all projects) are unchanged.
7. **Files.** Blobs the project referenced and nothing references afterwards lose their row in the same transaction,
   together with their rows in `blob_uploaders` and `blob_token_uploaders` ([ADR 0033](0033-blob-access-and-judged-versions.md));
   blobs another project still references keep row and uploader rows. After the commit the server deletes the files,
   each only if no upload registered the blob again in the meantime, as after `purgeAsset`. A file that cannot be
   deleted stays as an orphan; the database is already consistent.
8. **No job.** Measured with a project of 2,000 assets, 6,000 versions and 2,000 comments next to another project of
   the same size: the preview takes 15 ms, the transaction 100 ms. That needed indexes for the foreign-key lookups on
   deleted versions and comments (migration 0043: `comments.version_id`, `comments.resolved_in_version_id`,
   `assets.set_favorite_id`, `set_pick_id`, `set_pick_thread_id`, `candidates.promoted_version_id`,
   `usage.version_id`, `share_links.version_id`, `upload_intents.version_id`); without them every deleted version
   scanned those tables and the same deletion took 2.6 s. Deleting the files is asynchronous I/O after the commit and
   does not block the event loop, so the request does it before answering instead of a background job.
9. **The slug is free again** right away.
10. **Audit.** One row `project.deleted` with name and slug as they were and the counts (assets, sets, versions,
    comments, guest links, members, in game, needed, files, bytes, revoked and narrowed tokens, invitations). The
    project's earlier rows stay: `audit_events` has no foreign keys, and the audit view shows a project that no longer
    exists with `slug: null`.
11. **Web UI.** In the settings of an archived project, project admins and global admins get a "Delete project" danger
    action. The dialog loads the preview, lists the counts, warns about assets in game and needed with their names, and
    enables "Delete for good" only once the slug is typed; afterwards the start page. (Changed by the amendment below:
    a plain confirmation, also from the archived list.)

## Rejected

- **Deleting active projects:** one click away from losing everything; the archive is the cheap safety step.
- **A trash period for projects:** a second waiting room after the archive; restoring would need a project-level trash
  with its own deadline and cleanup for little gain.
- **Blocking on assets in game or needed:** the human would have to unarchive, untick every mark and sync first, only
  to delete it all anyway.
- **Leaving tokens with an empty list:** it would turn a token for one project into one for all projects.
- **Deleting in a background job:** measured at 100 ms with indexes, so the extra state (pending deletion, half-deleted
  projects, retries) is not worth it.
- **`ON DELETE CASCADE` foreign keys:** SQLite can only add them by rebuilding the tables, and the explicit order keeps
  the cross-project references (targets, kept candidates) visible in one place.

## Consequences

- A deleted project cannot be restored except from a backup ([operations](../operations.md#restore)).
- A game's `kiste.json` may still point to a deleted project; its files stay in the repository, but `kiste sync` and
  `kiste pull` answer 404.
- Revoked tokens keep the deleted project's ID in their list; the token list shows the ID instead of a name.

## Amendment 2026-12-21: a plain confirmation, also from the archived list

Decided by the owner on 2026-12-21 after using the first version.

**Context.** Typing the slug made deleting clunky: when it cannot be copied it is tedious, and when it can be copied it
protects nothing. Whoever archived a project and then deletes it has already decided twice.

**Decision.**

1. **Plain confirmation.** The dialog is the app's normal confirmation (`ConfirmDialog`): title "Delete project
   <name>?", a short summary from the deletion preview (loaded when the dialog opens: one line of counts, zeros left
   out, and the warnings for assets in game or needed with their names), Cancel and Delete. Nothing is typed. Archiving
   is the first step and the real safety; the confirmation catches a misclick.
2. **From the archived list.** Each row of "Archived (n)" on the start page has "Delete" next to "Restore", for the same
   people (project admins of that project and global admins). After deleting, the list stays and the project
   disappears from it; from the settings, the start page follows as before.
3. **API unchanged.** `DELETE /projects/{project}` still requires `{"confirm": "<slug>"}`: it guards scripts and
   accidental calls with the wrong ID. The web UI sends the project's slug itself.

**Rejected.** Keeping the typed slug for projects with assets in game: the warning names them, and the archive already
took them out of view on purpose.

# ADR 0036: Storage usage per project and in total

- Status: accepted
- Date: 2026-12-21
- Amends [ADR 0016](0016-project-roles-and-membership.md) (a project-admin read route, never with a token)
- Builds on [ADR 0035](0035-deleting-archived-projects.md) (which files go with a project)

## Context

Rainer wants to see how much space each project takes and how much Kiste takes in total, for example to decide which
archived project to delete (ADR 0035). Files are stored once per content (SHA-256) and shared between versions, assets
and projects, so "the size of a project" needs a definition, and the sum of the projects is not the disk usage.

## Decision

1. **Per project:** the bytes of the **distinct** blobs the project's versions reference (main and extra files,
   renditions, candidates; every version, archived assets and candidate sets included), each blob once within the
   project. Split into **in use** (an asset outside the trash references it) and **in the trash** (only assets in the
   trash reference it; it goes after `KISTE_TRASH_DAYS` unless another project uses it). A blob two projects share
   counts in **both**; the UI says so. Also the number of normal assets outside the trash and of distinct files.
2. **Total:** what the data directory holds, each part once: every row of `blobs` (split into referenced by a version
   and unreferenced, i.e. uploaded but never attached), unfinished resumable uploads (`uploads/`) and interrupted writes
   (`blobs/.tmp`), and the database (`kiste.db`, `-wal`, `-shm`). Plus free and total space of the volume via
   `fs.statfs` (cheap, one system call), `null` where the system does not tell. Files on disk whose row is gone (a
   failed delete) are not found without walking the whole store and are not counted.
3. **Routes:** `GET /storage` returns all projects and the total, for global admins (session or admin token;
   `no-token`, other sessions 403 `admin_required`). `GET /projects/{project}/storage` returns one project, for its
   project admins and global admins (`project_admin`, `noToken`), like the member list: administration, not content.
   Both are read-only, so the admin token reads them as well; agents never.
4. **SQL aggregates on request, no cache.** Measured on a store with 20 projects, 50,000 versions and 100,000 blobs
   (a main file and a rendition per version): all projects 160 ms, the blob total 70 ms, one project 8 ms. Under the
   300 ms budget; a cache would need invalidation on every upload, trash and deletion.
5. **Web UI:** Administration → Storage with the total at the top and a table of all projects (name, archived, in use,
   in the trash, assets), sortable by each column, largest first; the project settings show the project's numbers to
   project admins. Sizes in base 1024 with locale formatting.

## Rejected

- **Splitting a shared blob between projects** (fractions): numbers nobody can check with `du`, and deleting one project
  frees nothing of a shared blob anyway.
- **Walking the blob store on disk for the total:** exact, but one `stat` per file; on a NAS with 100,000 files that
  takes seconds. The database knows the sizes.
- **Exposing it to tokens and agents:** not needed for their work.

## Consequences

- The projects add up to more than the total whenever files are shared; [operations](../operations.md#storage-usage)
  explains how the numbers compare to `du` on the volume.
- The sizes are the stored bytes; the file system's block size makes `du` report a little more.

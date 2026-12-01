// Generating migrations (never write them by hand):
//
//   pnpm --filter @kiste/core db:generate --name <name>
//
// - This creates three files: `drizzle/00NN_<name>.sql`, `drizzle/meta/00NN_snapshot.json` and an entry in
//   `drizzle/meta/_journal.json`. All three are committed. `_journal.json` is never edited by hand.
// - The SQL file gets a header comment by hand, like 0019 and 0020: requirement, ADR and what NULL means
//   ("NULL means …, there is no backfill").
// - Then generate once more: it must report "No schema changes, nothing to migrate" and write nothing.
// - For an ambiguous change (column renamed?) drizzle-kit asks interactively. That needs a terminal; without one it
//   aborts, writes nothing and still exits with code 0.
// - The number is the next free one at generation time; only the name is fixed.
// - Migration PRs merge one after another. Whoever comes second rebases on `main` and regenerates their migration
//   before the PR is merged. To do so, discard your own migration (SQL file, snapshot and the entry in
//   `_journal.json`; on conflicts in `_journal.json` and the snapshot during the rebase, take the files from `main`):
//     git checkout origin/main -- packages/core/drizzle
//     git rm -f packages/core/drizzle/00NN_<name>.sql        (only your own SQL file)
//   and run `db:generate` as above again (and re-add the header comment of the SQL file). Do not rewrite the entry or
//   `when`: the migrator only runs a migration if its `when` is greater than that of the last applied one. A migration
//   merged later with a smaller `when` (or an old migration with a changed entry) is silently skipped on existing
//   databases.
//
// CI checks this (.github/workflows/ci.yml, job `check`): "Migrations match the schema" (`drizzle-kit check` and
// `generate` without changes), "Journal against the base branch" (old entries unchanged) and the test
// src/db/migrations-journal.test.ts (idx, `when`, tags, files).
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});

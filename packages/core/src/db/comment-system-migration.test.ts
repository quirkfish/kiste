// Migration 0037: `comments.system` (S-15). The test follows an update: a database in the state before gets a set whose
// pick thread is linked in `set_pick_thread_id`, an older pick thread it no longer links and a user comment with the
// same words; then `openDb` opens it with all migrations. Only the linked thread is marked: words alone prove nothing.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { openDb, schema } from "./index.ts";

const MIGRATION = "0037_comment_system";
const SHA = "a".repeat(64);

test("the pick thread a set links becomes `pick`; unlinked look-alikes stay user comments", {
  // Own test timeout: all migrations of a fresh database, twice, on a slow runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-comment-system-migration-"));
  try {
    const dataDir = join(root, "data");
    mkdirSync(dataDir);
    migrationsBefore(MIGRATION, join(root, "before"));
    const sqlite = new Database(join(dataDir, "kiste.db"));
    migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });

    const now = 1_000_000;
    const comment = (id: string, body: string) =>
      `INSERT INTO comments (id, asset_id, version_id, author_id, body, state, created_at)
         VALUES ('${id}', 's1', 's1-1', 'u1', '${body}', 'open', ${now});`;
    sqlite.exec(`
      INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'harbor', 'Harbor', ${now}, ${now});
      INSERT INTO users (id, handle, name, kind, created_at) VALUES ('u1', 'alex', 'Alex', 'human', ${now});
      INSERT INTO blobs (sha256, size, mime, created_at) VALUES ('${SHA}', 1, 'image/png', ${now});
      INSERT INTO assets (id, project_id, slug, name, type, kind, created_at, updated_at)
        VALUES ('s1', 'p1', 'set', 'Set', 'image', 'candidate_set', ${now}, ${now});
      INSERT INTO versions (id, asset_id, number, status, metadata, provenance, created_at)
        VALUES ('s1-1', 's1', 1, 'draft', '{}', '{}', ${now});
      ${comment("linked", "Picked: #1. Build a new version from it.")}
      ${comment("older", "Picked: #1 instead of your favorite #2.")}
      ${comment("forged", "Picked: #1. Build a new version from it.")}
      UPDATE assets SET set_pick_thread_id = 'linked' WHERE id = 's1';
    `);
    sqlite.close();

    const db = openDb(dataDir);
    const marks = Object.fromEntries(
      db
        .select({ id: schema.comments.id, system: schema.comments.system })
        .from(schema.comments)
        .all()
        .map((c) => [c.id, c.system]),
    );
    db.$client.close();
    expect(marks).toEqual({ linked: "pick", older: null, forged: null });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

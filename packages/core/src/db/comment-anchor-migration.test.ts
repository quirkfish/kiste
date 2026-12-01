// Migration 0019: `comments.anchor` for anchored comments (ADR 0013). Tested is the update path: a
// database in the state before gets comments, then `openDb` opens it with all migrations.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { createComment, getComment, listComments, openDb, schema } from "./index.ts";

const MIGRATION = "0019_comment_anchor";

test("existing comments have no anchor afterwards and keep everything else; new ones can be anchored", {
  // Own test timeout: all migrations of a fresh database, twice, on a slow runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-anchor-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  expect(
    (sqlite.prepare("PRAGMA table_info(comments)").all() as { name: string }[]).map((c) => c.name),
  ).not.toContain("anchor");

  // The state before the migration, via SQL (today's functions assume today's schema).
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO blobs (sha256, size, mime, created_at) VALUES ('${"a".repeat(64)}', 1, 'image/png', ${now});
    INSERT INTO assets (id, project_id, slug, name, type, created_at, updated_at)
      VALUES ('a1', 'p1', 'image', 'Image', 'image', ${now}, ${now});
    INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
      VALUES ('v1', 'a1', 1, '{"auto":{"image":{"width":200,"height":100}}}', '{}', ${now});
    INSERT INTO version_files (version_id, path, blob_sha256, role)
      VALUES ('v1', 'image.png', '${"a".repeat(64)}', 'main');
    UPDATE assets SET current_version_id = 'v1' WHERE id = 'a1';
    INSERT INTO comments (id, asset_id, version_id, parent_id, body, state, created_at)
      VALUES ('c1', 'a1', 'v1', NULL, 'Too dark', 'open', ${now});
    INSERT INTO comments (id, asset_id, version_id, parent_id, body, state, created_at)
      VALUES ('c2', 'a1', 'v1', 'c1', 'Getting brighter', NULL, ${now + 1});
  `);
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const columns = db.$client.prepare("PRAGMA table_info(comments)").all() as {
      name: string;
      notnull: number;
    }[];
    expect(columns.find((c) => c.name === "anchor")).toMatchObject({ notnull: 0 });
    expect(db.$client.prepare("SELECT id, anchor FROM comments ORDER BY id").all()).toEqual([
      { id: "c1", anchor: null },
      { id: "c2", anchor: null },
    ]);

    const old = listComments(db, "a1").items;
    expect(old.map((c) => [c.body, c.state, c.anchor, c.anchorPx])).toEqual([
      ["Too dark", "open", null, null],
      ["Getting brighter", null, null, null],
    ]);

    // A new comment on the old version can be anchored, with pixels from its metadata.
    const placed = createComment(
      db,
      { userId: null, mayModerate: true },
      { assetId: "a1", body: "Here", anchor: { kind: "point", x: 0.5, y: 0.5 } },
    );
    expect(getComment(db, placed.id)).toMatchObject({
      anchor: { kind: "point", x: 0.5, y: 0.5 },
      anchorPx: { x: 100, y: 50 },
    });
    expect(getComment(db, "c1").anchor).toBeNull();
  } finally {
    db.$client.close();
  }
});

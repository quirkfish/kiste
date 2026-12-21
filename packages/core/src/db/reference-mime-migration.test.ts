// Migration 0038: `version_files.mime` and `renditions.mime` (#31). The test follows an update: a database in the state
// before gets file and rendition rows, then `openDb` opens it with all migrations. Every row takes the type of its blob,
// so nothing changes for existing versions.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { openDb, schema } from "./index.ts";

const MIGRATION = "0038_reference_mime";
const sha = (c: string) => c.repeat(64);

test("existing file and rendition rows take the type of their blob", { timeout: 20_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-reference-mime-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });

  // Only the rows that matter here; versions and assets are not needed for the backfill.
  sqlite.pragma("foreign_keys = OFF");
  const blob = sqlite.prepare(
    "INSERT INTO blobs (sha256, size, mime, created_at) VALUES (?, 1, ?, 0)",
  );
  blob.run(sha("1"), "image/png");
  blob.run(sha("2"), "model/gltf-binary");
  blob.run(sha("3"), "image/webp");
  const file = sqlite.prepare(
    "INSERT INTO version_files (version_id, path, blob_sha256, role) VALUES (?, ?, ?, ?)",
  );
  file.run("v1", "a.png", sha("1"), "main");
  file.run("v1", "b.glb", sha("2"), "extra");
  file.run("v2", "a.png", sha("1"), "main");
  const rendition = sqlite.prepare(
    "INSERT INTO renditions (version_id, kind, blob_sha256, source, created_at) VALUES (?, ?, ?, ?, 0)",
  );
  rendition.run("v1", "thumb-256", sha("3"), "generated");
  rendition.run("v1", "preview-glb", sha("2"), "uploaded");
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    expect(
      sql.prepare("SELECT version_id, path, mime FROM version_files ORDER BY 1, 2").all(),
    ).toEqual([
      { version_id: "v1", path: "a.png", mime: "image/png" },
      { version_id: "v1", path: "b.glb", mime: "model/gltf-binary" },
      { version_id: "v2", path: "a.png", mime: "image/png" },
    ]);
    expect(sql.prepare("SELECT kind, mime FROM renditions ORDER BY 1").all()).toEqual([
      { kind: "preview-glb", mime: "model/gltf-binary" },
      { kind: "thumb-256", mime: "image/webp" },
    ]);
  } finally {
    db.$client.close();
  }
});

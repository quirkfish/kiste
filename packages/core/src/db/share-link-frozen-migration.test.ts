// Migration 0039: frozen guest view (#22). The test follows an update: a database in the state before gets two links
// (one with supplied and generated renditions of all kinds, one without any), then `openDb` opens it with all
// migrations. Existing links take the asset's name and type and the supplied renditions of the allowed kinds, so they
// keep showing what they showed.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { openDb, schema } from "./index.ts";

const MIGRATION = "0039_share_link_frozen";
const sha = (c: string) => c.repeat(64);

test("existing links take name, type and the supplied renditions of the allowed kinds", {
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-share-link-frozen-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });

  // Only the rows the backfill reads; the other tables do not matter here.
  sqlite.pragma("foreign_keys = OFF");
  const asset = sqlite.prepare(
    "INSERT INTO assets (id, project_id, slug, name, type, created_at, updated_at) VALUES (?, 'p', ?, ?, ?, 0, 0)",
  );
  asset.run("a1", "ship", "Ship", "model");
  asset.run("a2", "note", "Note", "text");
  const rendition = sqlite.prepare(
    "INSERT INTO renditions (version_id, kind, blob_sha256, source, mime, created_at) VALUES (?, ?, ?, ?, ?, 0)",
  );
  rendition.run("v1", "preview-glb", sha("1"), "uploaded", "model/gltf-binary");
  rendition.run("v1", "thumb-1024", sha("2"), "generated", "image/webp");
  rendition.run("v1", "thumb-256", sha("3"), "uploaded", "image/png");
  rendition.run("v1", "prompt-txt", sha("4"), "uploaded", "text/plain");
  const link = sqlite.prepare(
    "INSERT INTO share_links (id, token_sha256, asset_id, version_id, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, 'u', 0, 0)",
  );
  link.run("l1", sha("a"), "a1", "v1");
  link.run("l2", sha("b"), "a2", "v2");
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const rows = db.$client
      .prepare("SELECT id, asset_name, asset_type, renditions FROM share_links ORDER BY id")
      .all() as { id: string; asset_name: string; asset_type: string; renditions: string }[];
    expect(rows.map((r) => ({ ...r, renditions: JSON.parse(r.renditions) }))).toEqual([
      {
        id: "l1",
        asset_name: "Ship",
        asset_type: "model",
        renditions: { "preview-glb": { sha256: sha("1"), mime: "model/gltf-binary" } },
      },
      { id: "l2", asset_name: "Note", asset_type: "text", renditions: {} },
    ]);
  } finally {
    db.$client.close();
  }
});

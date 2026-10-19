// Migration 0017: `blobs.mime` wird normalisiert. Getestet wird der Weg eines Updates: Eine Datenbank im Stand davor
// bekommt alte Zeilen, dann öffnet `openDb` sie mit allen Migrationen.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, test } from "vitest";
import {
  createWorker,
  regenerateRenditions,
  renditionStatus,
  versionJobHandlers,
} from "../jobs.ts";
import { createLocalBlobStore } from "../storage.ts";
import { createAsset, createProject, createVersion, getBlob, openDb, schema } from "./index.ts";

const MIGRATION = "0017_normalize_blob_mime";
const drizzleDir = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** Eine Kopie der Migrationen ohne `MIGRATION` und alles danach: der Stand, den ein Update vorfindet. */
function migrationsBefore(tag: string, into: string) {
  cpSync(drizzleDir, into, { recursive: true });
  const journalPath = join(into, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  const at = journal.entries.find((e) => e.tag === tag)?.idx;
  if (at === undefined) throw new Error(`Migration ${tag} fehlt im Journal`);
  journal.entries = journal.entries.filter((e) => e.idx < at);
  writeFileSync(journalPath, JSON.stringify(journal));
}

const sha = (c: string) => c.repeat(64);

describe("Migration: MIME-Typen in `blobs` angleichen", () => {
  // Eigenes Test-Timeout: Die Migrationen einer frischen Datenbank und sharp für die Thumbnails brauchen auf dem
  // langsamen NAS-Runner womöglich mehr als die 5 s des Standards.
  test("alte Zeilen werden normalisiert, nichts geht verloren, und „Renditions neu erzeugen“ liefert die Thumbnails", {
    timeout: 20_000,
  }, async () => {
    const root = mkdtempSync(join(tmpdir(), "kiste-mime-migration-"));
    const dataDir = join(root, "data");
    const blobs = createLocalBlobStore(join(dataDir, "blobs"));
    const png = readFileSync(new URL("../../test/fixtures/comfyui.png", import.meta.url));
    const stored = await blobs.put(Readable.from([png]));

    // Der Stand vor der Migration, mit Zeilen, wie ältere Versionen sie schrieben (am Helfer vorbei).
    migrationsBefore(MIGRATION, join(root, "before"));
    const sqlite = new Database(join(dataDir, "kiste.db"));
    const old = drizzle(sqlite, { schema });
    migrate(old, { migrationsFolder: join(root, "before") });
    /** Alte Zeile und was nach der Migration dort steht. */
    const rows: { sha256: string; before: string; after: string }[] = [
      { sha256: stored.sha256, before: "image/png; charset=binary", after: "image/png" },
      { sha256: sha("1"), before: "image/png", after: "image/png" }, // schon in Ordnung
      { sha256: sha("2"), before: "IMAGE/PNG", after: "image/png" }, // nur die Schreibweise unterscheidet sich vom vorigen
      { sha256: sha("3"), before: " Text/Markdown ; charset=utf-8", after: "text/markdown" },
      { sha256: sha("4"), before: "image/svg+xml;charset=UTF-8", after: "image/svg+xml" },
      { sha256: sha("5"), before: "application/octet-stream", after: "application/octet-stream" },
      { sha256: sha("6"), before: "model/gltf-binary\t; q=1", after: "model/gltf-binary" },
      { sha256: sha("7"), before: "", after: "application/octet-stream" },
      { sha256: sha("8"), before: "unsinn", after: "application/octet-stream" },
    ];
    for (const { sha256, before } of rows) {
      old.insert(schema.blobs).values({ sha256, size: 1, mime: before }).run();
    }
    const asset = createAsset(old, { project: createProject(old, { name: "P" }).id, name: "Bild" });
    const version = createVersion(old, {
      assetId: asset.id,
      files: [{ path: "bild.png", sha256: stored.sha256, role: "main" }],
    });
    expect(
      old
        .select()
        .from(schema.blobs)
        .all()
        .map((b) => b.mime),
    ).toContain("image/png; charset=binary");
    sqlite.close();

    // Das Update: `openDb` wendet die ausstehende Migration an.
    const db = openDb(dataDir);
    try {
      expect(rows.map(({ sha256 }) => getBlob(db, sha256)?.mime)).toEqual(rows.map((r) => r.after));
      // Nichts ist verloren oder doppelt: dieselben Zeilen mit unveränderter Größe.
      const after = db.select().from(schema.blobs).all();
      expect(after).toHaveLength(rows.length);
      expect(after.filter((b) => b.sha256 !== stored.sha256).every((b) => b.size === 1)).toBe(true);
      expect(
        (
          db.$client.prepare("select count(*) as n from __drizzle_migrations").get() as {
            n: number;
          }
        ).n,
      ).toBeGreaterThan(17);

      // Die Version hat noch keine Thumbnails; „Renditions neu erzeugen“ legt sie an.
      expect(renditionStatus(db, version.id).items).toEqual([]);
      regenerateRenditions(db, version.id);
      await createWorker({ db, handlers: versionJobHandlers(db, blobs) }).drain();
      expect(renditionStatus(db, version.id)).toMatchObject({ status: "done" });
      expect(renditionStatus(db, version.id).items.map((r) => r.kind)).toEqual([
        "thumb-1024",
        "thumb-256",
      ]);
    } finally {
      db.$client.close();
    }
  });
});

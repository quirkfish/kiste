import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database, { type RunResult } from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import * as schema from "./schema.ts";
import { ensureSearchIndex } from "./search.ts";

export * from "./account-links.ts";
export * from "./audit.ts";
export * from "./candidates.ts";
export * from "./cast.ts";
export * from "./catalog.ts";
export * from "./comments.ts";
export * from "./feedback.ts";
export * from "./idempotency.ts";
export * from "./inbox.ts";
export * from "./jobs.ts";
export * from "./members.ts";
export * from "./password-hash.ts";
export * from "./project-deletion.ts";
export * from "./search.ts";
export * from "./setup.ts";
export * from "./share-links.ts";
export * from "./status.ts";
export * from "./storage-usage.ts";
export * from "./tokens.ts";
export * from "./trash.ts";
export * from "./uploads.ts";
export * from "./usage.ts";
export * from "./users.ts";
export { schema };

export type Db = ReturnType<typeof openDb>;
/** Database or running transaction; services accept both so they can be combined. */
export type Conn = BaseSQLiteDatabase<"sync", RunResult, typeof schema>;

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

/**
 * Opens or creates `<dataDir>/kiste.db` and applies pending migrations. `migrate: false` is for a second process next to
 * a running server, which has already applied them.
 */
export function openDb(dataDir: string, options: { migrate: boolean } = { migrate: true }) {
  // Only the server's user may read the data (S-07): sessions, token hashes and files. `mode` applies to directories
  // and files created here, so to new installs; an existing install keeps its permissions (docs/features.md).
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, "kiste.db");
  // SQLite creates `-wal` and `-shm` with the permissions of the database file.
  closeSync(openSync(file, "a", 0o600));
  const sqlite = new Database(file);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = drizzle(sqlite, { schema });
  if (options.migrate) {
    migrate(db, { migrationsFolder });
    ensureSearchIndex(db);
  }
  return db;
}

export function getSetting(db: Conn, key: string): string | undefined {
  return db.select().from(schema.settings).where(eq(schema.settings.key, key)).get()?.value;
}

/** Deletes a setting; whether there was one. */
export function deleteSetting(db: Conn, key: string): boolean {
  return db.delete(schema.settings).where(eq(schema.settings.key, key)).run().changes > 0;
}

export function setSetting(db: Conn, key: string, value: string) {
  db.insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
    .run();
}

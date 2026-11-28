import { mkdirSync } from "node:fs";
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
export * from "./search.ts";
export * from "./share-links.ts";
export * from "./status.ts";
export * from "./tokens.ts";
export * from "./trash.ts";
export * from "./uploads.ts";
export * from "./usage.ts";
export * from "./users.ts";
export { schema };

export type Db = ReturnType<typeof openDb>;
/** Datenbank oder laufende Transaktion; Services nehmen beides, damit sie sich kombinieren lassen. */
export type Conn = BaseSQLiteDatabase<"sync", RunResult, typeof schema>;

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** Öffnet bzw. erzeugt `<dataDir>/kiste.db` und wendet ausstehende Migrationen an. */
export function openDb(dataDir: string) {
  mkdirSync(dataDir, { recursive: true });
  const sqlite = new Database(join(dataDir, "kiste.db"));
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder });
  ensureSearchIndex(db);
  return db;
}

export function getSetting(db: Conn, key: string): string | undefined {
  return db.select().from(schema.settings).where(eq(schema.settings.key, key)).get()?.value;
}

export function setSetting(db: Conn, key: string, value: string) {
  db.insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
    .run();
}

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "./schema.ts";

export * from "./catalog.ts";
export { schema };

export type Db = ReturnType<typeof openDb>;

const migrationsFolder = new URL("../../drizzle", import.meta.url).pathname;

/** Öffnet bzw. erzeugt `<dataDir>/kiste.db` und wendet ausstehende Migrationen an. */
export function openDb(dataDir: string) {
  mkdirSync(dataDir, { recursive: true });
  const sqlite = new Database(join(dataDir, "kiste.db"));
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder });
  return db;
}

// For migration tests: the state of a database before a given migration, as an update finds it.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const drizzleDir = fileURLToPath(new URL("../drizzle", import.meta.url));

/** Copies the migrations to `into`, without `tag` and everything after it. */
export function migrationsBefore(tag: string, into: string) {
  cpSync(drizzleDir, into, { recursive: true });
  const journalPath = join(into, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  const at = journal.entries.find((e) => e.tag === tag)?.idx;
  if (at === undefined) throw new Error(`Migration ${tag} is missing from the journal`);
  journal.entries = journal.entries.filter((e) => e.idx < at);
  writeFileSync(journalPath, JSON.stringify(journal));
}

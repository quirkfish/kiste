// Migrationen erzeugen (nie von Hand schreiben):
//
//   pnpm --filter @kiste/core db:generate --name <name>
//
// - Das erzeugt drei Dateien: `drizzle/00NN_<name>.sql`, `drizzle/meta/00NN_snapshot.json` und einen Eintrag in
//   `drizzle/meta/_journal.json`. Alle drei werden committet. `_journal.json` wird nie von Hand geändert.
// - Die SQL-Datei bekommt von Hand einen Kopfkommentar wie 0019 und 0020: Anforderung, ADR und was NULL bedeutet
//   („NULL heißt …, ein Backfill gibt es nicht“).
// - Danach noch einmal erzeugen: Es muss „No schema changes, nothing to migrate“ melden und nichts schreiben.
// - Bei einer mehrdeutigen Änderung (Spalte umbenannt?) fragt drizzle-kit nach. Dafür braucht es ein Terminal; ohne
//   bricht es ab, schreibt nichts und endet trotzdem mit Exit-Code 0.
// - Die Nummer ist die nächste freie beim Erzeugen. Die Nummern 0023 bis 0025 in den M5-Issues sind Richtwerte, fest
//   sind die Namen.
// - Migrations-PRs mergen nacheinander. Wer als Zweiter dran ist, rebased auf `main` und erzeugt seine Migration neu,
//   bevor das Label `automerge` an den PR kommt. Dazu die eigene Migration verwerfen (SQL-Datei, Snapshot und der Eintrag
//   in `_journal.json`; bei Konflikten in `_journal.json` und im Snapshot beim Rebase die Dateien von `main` nehmen):
//     git checkout origin/main -- packages/core/drizzle
//     git rm -f packages/core/drizzle/00NN_<name>.sql        (nur die eigene SQL-Datei)
//   und `db:generate` wie oben noch einmal laufen lassen (den Kopfkommentar der SQL-Datei neu setzen). Nicht den
//   Eintrag oder `when` umschreiben: Der Migrator führt eine Migration nur aus, wenn ihr `when` größer ist als das der
//   zuletzt angewandten. Eine später gemergte Migration mit kleinerem `when` (oder eine Alt-Migration mit geändertem
//   Eintrag) wird auf bestehenden Datenbanken stillschweigend übersprungen.
//
// Die CI prüft das (.github/workflows/ci.yml, Job `check`): „Migrationen passen zum Schema“ (`drizzle-kit check` und
// `generate` ohne Änderung), „Journal gegen die Basis“ (Alt-Einträge unverändert) und der Test
// src/db/migrations-journal.test.ts (idx, `when`, Tags, Dateien).
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});

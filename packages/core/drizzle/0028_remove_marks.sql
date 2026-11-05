-- Das alte Modell der Auswahl entfällt (ADR 0020, Abschnitt „Datenmodell und API“, #295): Markierungen der Kandidaten
-- (`mark`, `marked_by`, `marked_at`, Index `candidates_marked`) und die Basis des Ausgangs (`assets.set_outcome_basis`).
-- Mit der Sichtung im offenen Feedback entfällt auch der Index `candidates_promoted`; `promoted_at` und `promoted_by`
-- bleiben („behalten als“). SQLite löscht `marked_by` nicht per DROP COLUMN (Fremdschlüssel auf Tabellenebene), daher
-- baut drizzle-kit `candidates` neu; es verweist keine Tabelle auf sie. Ein Ausgang `refine`, den die alte Route
-- `PUT /candidate-sets/{id}/outcome` nach Migration 0027 noch setzen konnte, wird wie dort `none` (Gründe, Notiz,
-- Urheber und Zeit bleiben); `set_outcome` ist danach nur noch `picked`, `none` oder NULL.
--
-- Die beiden PRAGMA von drizzle-kit wirken hier nicht: Der Migrator (`migrate` aus drizzle-orm) führt alle offenen
-- Migrationen in einer Transaktion aus, und darin ändert SQLite `foreign_keys` nicht; `openDb` hat es eingeschaltet.
-- Die Kopie nach `__new_candidates` prüft also jeden Fremdschlüssel, und ein verwaister Verweis brächte das Update und
-- damit den Start des Servers zum Scheitern. Die App erzeugt keine (Versionen und Benutzer werden nie hart gelöscht),
-- wohl aber ein Eingriff an den Fremdschlüsseln vorbei (sqlite3-Shell). Darum vorher aufräumen, was ohnehin ins Leere
-- zeigt und nirgends gelesen wird: Zeilen ohne Version entfallen (Lesen geht immer über `versions`), ein fehlendes
-- behaltenes Asset oder Ziel und ein fehlender Urheber werden NULL (ohne behaltene Version alle drei Spalten des
-- Behaltens).
UPDATE `assets` SET `set_outcome` = 'none' WHERE `kind` = 'candidate_set' AND `set_outcome` = 'refine';--> statement-breakpoint
DELETE FROM `candidates` WHERE `version_id` NOT IN (SELECT `id` FROM `versions`);--> statement-breakpoint
UPDATE `candidates` SET `promoted_version_id` = NULL, `promoted_at` = NULL, `promoted_by` = NULL WHERE `promoted_version_id` IS NOT NULL AND `promoted_version_id` NOT IN (SELECT `id` FROM `versions`);--> statement-breakpoint
UPDATE `candidates` SET `promoted_by` = NULL WHERE `promoted_by` IS NOT NULL AND `promoted_by` NOT IN (SELECT `id` FROM `users`);--> statement-breakpoint
UPDATE `candidates` SET `target_version_id` = NULL WHERE `target_version_id` IS NOT NULL AND `target_version_id` NOT IN (SELECT `id` FROM `versions`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_candidates` (
	`version_id` text PRIMARY KEY NOT NULL,
	`promoted_version_id` text,
	`promoted_at` integer,
	`promoted_by` text,
	`target_version_id` text,
	FOREIGN KEY (`version_id`) REFERENCES `versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`promoted_version_id`) REFERENCES `versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`promoted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_version_id`) REFERENCES `versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_candidates`("version_id", "promoted_version_id", "promoted_at", "promoted_by", "target_version_id") SELECT "version_id", "promoted_version_id", "promoted_at", "promoted_by", "target_version_id" FROM `candidates`;--> statement-breakpoint
DROP TABLE `candidates`;--> statement-breakpoint
ALTER TABLE `__new_candidates` RENAME TO `candidates`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
ALTER TABLE `assets` DROP COLUMN `set_outcome_basis`;
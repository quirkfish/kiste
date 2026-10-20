-- Ausgang eines Laufs (F-25, ADR 0014): `set_outcome` (`refine` | `none`) mit Gründen, Notiz, Basis (Nummern der Favoriten),
-- Urheber und Zeit, nur bei Kandidaten-Sets. NULL heißt ohne Ausgang; so verhalten sich alle bisherigen Sets wie vorher,
-- ein Backfill gibt es nicht. Der Index enthält nur Sets mit Ausgang.
ALTER TABLE `assets` ADD `set_outcome` text;--> statement-breakpoint
ALTER TABLE `assets` ADD `set_outcome_reasons` text;--> statement-breakpoint
ALTER TABLE `assets` ADD `set_outcome_note` text;--> statement-breakpoint
ALTER TABLE `assets` ADD `set_outcome_basis` text;--> statement-breakpoint
ALTER TABLE `assets` ADD `set_outcome_by` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `assets` ADD `set_outcome_at` integer;--> statement-breakpoint
CREATE INDEX `assets_set_outcome` ON `assets` (`set_outcome_at`) WHERE "assets"."set_outcome" IS NOT NULL;
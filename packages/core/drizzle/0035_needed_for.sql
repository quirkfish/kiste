-- „Gebraucht für“ (ADR 0028): Zweck außerhalb des Spiels; `needed_for` NULL heißt „nicht markiert“. Kein Backfill.
ALTER TABLE `assets` ADD `needed_for` text;--> statement-breakpoint
ALTER TABLE `assets` ADD `needed_at` integer;--> statement-breakpoint
ALTER TABLE `assets` ADD `needed_by` text REFERENCES users(id);
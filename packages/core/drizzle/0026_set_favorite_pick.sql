-- Favorit, Wahl und Ziel eines Kandidaten-Sets (ADR 0020, #296), nur bei Sets: `set_favorite_id` (Favorit des Agenten) und
-- `set_pick_id` (die Wahl, die gilt) zeigen auf Kandidaten des Sets, `set_target_id` auf das normale Asset, in dem die
-- Wahl als Version liegt, `set_pick_thread_id` auf den zuletzt angelegten Thread „Gewählt: … statt …“. Je Kandidat
-- `target_version_id`: seine Version im Ziel, seit er zum ersten Mal Favorit oder Wahl war. NULL heißt jeweils: noch
-- nicht (kein Favorit, keine Wahl, kein Ziel, kein Thread, nie im Ziel); so verhalten sich alle bisherigen Sets wie
-- vorher. Ein Backfill gibt es hier nicht, die Altdaten übernimmt #294.
ALTER TABLE `assets` ADD `set_favorite_id` text REFERENCES versions(id);--> statement-breakpoint
ALTER TABLE `assets` ADD `set_pick_id` text REFERENCES versions(id);--> statement-breakpoint
ALTER TABLE `assets` ADD `set_target_id` text REFERENCES assets(id);--> statement-breakpoint
ALTER TABLE `assets` ADD `set_pick_thread_id` text REFERENCES comments(id);--> statement-breakpoint
ALTER TABLE `candidates` ADD `target_version_id` text REFERENCES versions(id);
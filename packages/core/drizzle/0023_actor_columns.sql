-- Urheber von Bearbeiten, Wiederöffnen und Übernehmen (#185, Teil von #91): `comments.edited_by`, `comments.reopened_by`
-- und `candidates.promoted_by`. NULL heißt unbekannt (ältere Zeilen) oder Admin-Token; ein Backfill gibt es nicht. Im
-- offenen Feedback zählt NULL wie bisher als Änderung durch andere.
ALTER TABLE `candidates` ADD `promoted_by` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `comments` ADD `reopened_by` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `comments` ADD `edited_by` text REFERENCES users(id);
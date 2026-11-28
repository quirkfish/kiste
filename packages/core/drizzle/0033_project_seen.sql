-- Letzter Durchgang je Mensch und Projekt (ADR 0025, Abschnitt 2, #346). `project_seen`: eine Zeile je Mensch und Projekt;
-- keine Zeile heißt „noch nie durchgegangen“, dann gilt alles nicht Beurteilte als neu. Ein Backfill gibt es nicht.
CREATE TABLE `project_seen` (
	`user_id` text NOT NULL,
	`project_id` text NOT NULL,
	`seen_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `project_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);

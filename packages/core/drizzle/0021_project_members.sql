-- Mitgliedschaft in Projekten mit Rolle (F-72, ADR 0016): eine Zeile je Mensch und Projekt, `role` aus `PROJECT_ROLES`
-- (geprüft im Code, kein CHECK). Keine Zeile heißt kein Zugriff; die Tabelle beginnt leer, ein Backfill gibt es nicht
-- (heute gibt es nur den ersten Admin, und ein globaler Admin sieht alles).
CREATE TABLE `project_members` (
	`project_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `user_id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `project_members_user` ON `project_members` (`user_id`);
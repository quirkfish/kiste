-- Project membership with a role (F-72, ADR 0016): one row per human and project, `role` from `PROJECT_ROLES`
-- (checked in code, no CHECK). No row means no access; the table starts empty, there is no backfill (today there is
-- only the first admin, and a global admin sees everything).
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
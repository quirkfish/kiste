-- Last pass per human and project (ADR 0025, section 2). `project_seen`: one row per human and project; no row means
-- "never passed through", then everything not judged counts as new. There is no backfill.
CREATE TABLE `project_seen` (
	`user_id` text NOT NULL,
	`project_id` text NOT NULL,
	`seen_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `project_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);

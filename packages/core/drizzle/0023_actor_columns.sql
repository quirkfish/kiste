-- Authors of editing, reopening and promoting: `comments.edited_by`, `comments.reopened_by` and
-- `candidates.promoted_by`. NULL means unknown (older rows) or admin token; there is no backfill. In open feedback NULL
-- still counts as a change by others.
ALTER TABLE `candidates` ADD `promoted_by` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `comments` ADD `reopened_by` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `comments` ADD `edited_by` text REFERENCES users(id);
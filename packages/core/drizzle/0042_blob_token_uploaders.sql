-- The API token a blob was uploaded with (security review of #66/#71, ADR 0033): a token restricted to projects reads,
-- of its user's uploads, only those made with itself. Sessions and the admin token write no row. There is no backfill:
-- a restricted token no longer reads what it uploaded before this table existed, unless a version in one of its projects
-- references it (upload it again to attach it).
CREATE TABLE `blob_token_uploaders` (
	`sha256` text NOT NULL,
	`token_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`token_id`, `sha256`),
	FOREIGN KEY (`sha256`) REFERENCES `blobs`(`sha256`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`token_id`) REFERENCES `api_tokens`(`id`) ON UPDATE no action ON DELETE no action
);

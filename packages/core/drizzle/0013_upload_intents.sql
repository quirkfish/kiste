CREATE TABLE `upload_intents` (
	`id` text PRIMARY KEY NOT NULL,
	`target` text NOT NULL,
	`path` text NOT NULL,
	`mime` text,
	`note` text DEFAULT '' NOT NULL,
	`metadata` text NOT NULL,
	`provenance` text NOT NULL,
	`renditions` text NOT NULL,
	`issuer_kind` text NOT NULL,
	`issued_by` text,
	`token_id` text,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`issued_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`token_id`) REFERENCES `api_tokens`(`id`) ON UPDATE no action ON DELETE no action
);

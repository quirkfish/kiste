-- Audit-Log (F-75, ADR 0018): nur anhängend und ohne Fremdschlüssel (das Protokoll überlebt das Löschen seiner Ziele,
-- F-94). Akteur, Token und Ziel sind Schnappschüsse. NULL heißt bei `project_id` ohne Projekt, bei `actor_id` Admin-Token
-- oder System, bei `expires_at` unbegrenzt aufbewahrt; `last_at` und `dedupe_key` gibt es nur bei verdichteten Zugriffen.
-- Kein Index auf `created_at`: Zeitfilter laufen über UUIDv7-Grenzen der ID. Die Tabelle beginnt leer, ein Backfill gibt
-- es nicht.
CREATE TABLE `audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`action` text NOT NULL,
	`auth` text NOT NULL,
	`actor_id` text,
	`actor_handle` text,
	`token_id` text,
	`token_prefix` text,
	`via` text DEFAULT 'direct' NOT NULL,
	`project_id` text,
	`target_type` text,
	`target_id` text,
	`target_ref` text,
	`details` text NOT NULL,
	`request_id` text,
	`count` integer DEFAULT 1 NOT NULL,
	`last_at` integer,
	`dedupe_key` text,
	`expires_at` integer
);
--> statement-breakpoint
CREATE INDEX `audit_project` ON `audit_events` (`project_id`,`id`);--> statement-breakpoint
CREATE INDEX `audit_actor` ON `audit_events` (`actor_id`,`id`);--> statement-breakpoint
CREATE INDEX `audit_target` ON `audit_events` (`target_type`,`target_id`,`id`);--> statement-breakpoint
CREATE INDEX `audit_action` ON `audit_events` (`action`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `audit_dedupe` ON `audit_events` (`dedupe_key`) WHERE "audit_events"."dedupe_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `audit_expires` ON `audit_events` (`expires_at`) WHERE "audit_events"."expires_at" IS NOT NULL;
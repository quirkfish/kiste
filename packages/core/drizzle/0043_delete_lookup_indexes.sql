-- Indexes for foreign-key lookups when versions and comments are deleted (ADR 0035): deleting an archived project with
-- thousands of versions otherwise scans each referencing table once per deleted row (2.2 s for 6,000 versions).
CREATE INDEX `assets_set_favorite` ON `assets` (`set_favorite_id`) WHERE "assets"."set_favorite_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `assets_set_pick` ON `assets` (`set_pick_id`) WHERE "assets"."set_pick_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `assets_set_pick_thread` ON `assets` (`set_pick_thread_id`) WHERE "assets"."set_pick_thread_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `candidates_promoted_version` ON `candidates` (`promoted_version_id`) WHERE "candidates"."promoted_version_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `comments_version` ON `comments` (`version_id`);--> statement-breakpoint
CREATE INDEX `comments_resolved_in` ON `comments` (`resolved_in_version_id`) WHERE "comments"."resolved_in_version_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `share_links_version` ON `share_links` (`version_id`);--> statement-breakpoint
CREATE INDEX `upload_intents_version` ON `upload_intents` (`version_id`) WHERE "upload_intents"."version_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `usage_version` ON `usage` (`version_id`);
ALTER TABLE `candidates` ADD `promoted_at` integer;--> statement-breakpoint
CREATE INDEX `candidates_marked` ON `candidates` (`marked_at`);--> statement-breakpoint
CREATE INDEX `candidates_promoted` ON `candidates` (`promoted_at`);--> statement-breakpoint
ALTER TABLE `comments` ADD `reopened_at` integer;--> statement-breakpoint
CREATE INDEX `assets_current_version` ON `assets` (`current_version_id`);--> statement-breakpoint
CREATE INDEX `versions_created_by` ON `versions` (`created_by`,`status`);--> statement-breakpoint
-- Schon übernommene Kandidaten: Übernommen wurde, als die neue Version entstand.
UPDATE `candidates` SET `promoted_at` = (SELECT `created_at` FROM `versions` WHERE `versions`.`id` = `candidates`.`promoted_version_id`) WHERE `promoted_version_id` IS NOT NULL;

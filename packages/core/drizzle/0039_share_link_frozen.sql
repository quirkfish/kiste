-- Frozen guest view (#22, security review finding S-13; ADR 0019). A guest link shows what existed when a human created
-- it: `asset_name` and `asset_type` are the asset's name and type at that moment, `renditions` the supplied (`uploaded`)
-- renditions of the allowed kinds (`thumb-1024`, `preview-glb`) of the link's version as a JSON object
-- `{"<kind>": {"sha256": "…", "mime": "…"}}`. Generated renditions stay live: the server makes them from the frozen
-- main file. SQLite requires a default for `ADD COLUMN … NOT NULL`; the defaults only serve this migration,
-- `createShareLink` always sets all three. Existing links take the current state, so they keep showing what they showed.
-- The list of kinds is a copy here: a migration never changes, `SHARED_RENDITION_KINDS` in code can.
ALTER TABLE `share_links` ADD `asset_name` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `share_links` ADD `asset_type` text DEFAULT 'other' NOT NULL;--> statement-breakpoint
ALTER TABLE `share_links` ADD `renditions` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
UPDATE `share_links`
SET `asset_name` = (SELECT a.`name` FROM `assets` a WHERE a.`id` = `share_links`.`asset_id`),
	`asset_type` = (SELECT a.`type` FROM `assets` a WHERE a.`id` = `share_links`.`asset_id`)
WHERE EXISTS (SELECT 1 FROM `assets` a WHERE a.`id` = `share_links`.`asset_id`);--> statement-breakpoint
UPDATE `share_links`
SET `renditions` = (
	SELECT json_group_object(r.`kind`, json_object('sha256', r.`blob_sha256`, 'mime', r.`mime`))
	FROM `renditions` r
	WHERE r.`version_id` = `share_links`.`version_id`
		AND r.`source` = 'uploaded'
		AND r.`kind` IN ('thumb-1024', 'preview-glb')
)
WHERE EXISTS (
	SELECT 1 FROM `renditions` r
	WHERE r.`version_id` = `share_links`.`version_id`
		AND r.`source` = 'uploaded'
		AND r.`kind` IN ('thumb-1024', 'preview-glb')
);

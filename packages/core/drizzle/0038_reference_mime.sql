-- MIME type per file reference (#31, security review finding S-22). `blobs` is deduplicated, and `registerBlob` keeps
-- the type of whoever uploaded the bytes first; from now on `version_files.mime` and `renditions.mime` hold the type
-- declared for that reference, and `blobs.mime` is only the fallback when none is declared. SQLite requires a default
-- for `ADD COLUMN … NOT NULL`: `application/octet-stream` only serves this migration, every insert sets the type.
-- Existing rows take the type of their blob (`blobs.mime`, normalized since 0017), so nothing changes for them.
ALTER TABLE `renditions` ADD `mime` text DEFAULT 'application/octet-stream' NOT NULL;--> statement-breakpoint
ALTER TABLE `version_files` ADD `mime` text DEFAULT 'application/octet-stream' NOT NULL;--> statement-breakpoint
UPDATE `renditions`
SET `mime` = (SELECT b.`mime` FROM `blobs` b WHERE b.`sha256` = `renditions`.`blob_sha256`)
WHERE EXISTS (SELECT 1 FROM `blobs` b WHERE b.`sha256` = `renditions`.`blob_sha256`);--> statement-breakpoint
UPDATE `version_files`
SET `mime` = (SELECT b.`mime` FROM `blobs` b WHERE b.`sha256` = `version_files`.`blob_sha256`)
WHERE EXISTS (SELECT 1 FROM `blobs` b WHERE b.`sha256` = `version_files`.`blob_sha256`);

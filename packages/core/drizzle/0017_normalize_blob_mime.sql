-- Aligns `blobs.mime` with `normalizeMime` (@kiste/core): without parameters, lowercase, without whitespace
-- (`Image/PNG; charset=binary` -> `image/png`). Older uploads stored the Content-Type including parameters, and then
-- no thumbnails were created for them (`canThumbnail`); the server normalizes new uploads on save.
-- `blobs` is unique by `sha256`: rows that differ only in the MIME type cannot exist, nothing collapses. The
-- thumbnails of the affected versions are created with "Regenerate renditions".
-- SQL is coarser than the helper here: it trims only space, tab, CR and LF (the helper any whitespace), and "no
-- type/subtype" here only means "no `/` with one character before and after it" (the helper also checks characters
-- and length). Whatever slips through, every consumer normalizes again on reading (`normalizeMime`, `canThumbnail`,
-- `deriveAssetType`); the rows older uploads wrote already had the form `type/subtype`, with at most parameters and
-- uppercase letters added.
UPDATE `blobs`
SET `mime` = lower(trim(substr(`mime` || ';', 1, instr(`mime` || ';', ';') - 1), ' ' || char(9) || char(10) || char(13)))
WHERE `mime` LIKE '%;%'
	OR `mime` <> lower(`mime`)
	OR `mime` <> trim(`mime`, ' ' || char(9) || char(10) || char(13));
--> statement-breakpoint
-- Without a `/` with characters on both sides (empty or garbage) only the generic type remains, in principle as in
-- `normalizeMime`.
UPDATE `blobs` SET `mime` = 'application/octet-stream' WHERE `mime` NOT LIKE '_%/_%';

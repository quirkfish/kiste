-- Prompt per version for the full-text index: the index used to read it via `json_extract` from the whole metadata,
-- including `auto.raw` (with ComfyUI the whole workflow), and that for every candidate of a set for every new candidate.
-- Now it is stored here, derived like `searchPromptOf` (packages/core/src/db/catalog.ts): `metadata.auto.generator.prompt`
-- and `provenance.prompt`, text only, with a space in between, without surrounding spaces. The index stays correct
-- afterwards: it had the same prompts (numbers instead of text as a prompt used to be included, now they count as none).
ALTER TABLE `versions` ADD `search_prompt` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `versions` SET `search_prompt` = trim(
	coalesce(CASE WHEN json_type(`metadata`, '$.auto.generator.prompt') = 'text'
		THEN json_extract(`metadata`, '$.auto.generator.prompt') END, '')
	|| ' ' ||
	coalesce(CASE WHEN json_type(`provenance`, '$.prompt') = 'text'
		THEN json_extract(`provenance`, '$.prompt') END, ''),
	' ');--> statement-breakpoint
CREATE INDEX `versions_asset_prompt` ON `versions` (`asset_id`,`search_prompt`);

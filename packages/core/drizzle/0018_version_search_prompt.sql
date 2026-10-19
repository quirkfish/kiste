-- Prompt je Version für den Volltextindex (#90): Der Index las ihn bisher per `json_extract` aus den ganzen Metadaten,
-- samt `auto.raw` (bei ComfyUI der ganze Workflow), und das bei jedem Kandidaten eines Sets für jeden neuen Kandidaten.
-- Jetzt steht er hier, abgeleitet wie `searchPromptOf` (packages/core/src/db/catalog.ts): `metadata.auto.generator.prompt`
-- und `provenance.prompt`, nur Text, mit Leerzeichen dazwischen, außen ohne Leerzeichen. Der Index stimmt danach weiter:
-- Er hatte dieselben Prompts (Zahlen statt Text als Prompt fielen bisher mit hinein, sie gelten jetzt als keiner).
ALTER TABLE `versions` ADD `search_prompt` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `versions` SET `search_prompt` = trim(
	coalesce(CASE WHEN json_type(`metadata`, '$.auto.generator.prompt') = 'text'
		THEN json_extract(`metadata`, '$.auto.generator.prompt') END, '')
	|| ' ' ||
	coalesce(CASE WHEN json_type(`provenance`, '$.prompt') = 'text'
		THEN json_extract(`provenance`, '$.prompt') END, ''),
	' ');--> statement-breakpoint
CREATE INDEX `versions_asset_prompt` ON `versions` (`asset_id`,`search_prompt`);

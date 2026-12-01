-- Full-text index (F-42) additionally over the texts of all comments of an asset.
-- FTS5 has no ALTER for columns, so recreate it. The new table is empty; `ensureSearchIndex`
-- (packages/core/src/db/search.ts) sees fewer rows than assets on opening and rebuilds the index.
DROP TABLE `asset_fts`;--> statement-breakpoint
CREATE VIRTUAL TABLE `asset_fts` USING fts5(name, description, tags, prompt, comments, tokenize = 'unicode61 remove_diacritics 2');

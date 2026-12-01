-- Full-text index (F-42) over name, description, tags and prompt of the current version.
-- rowid = search_docs.id; filled by packages/core/src/db/search.ts.
CREATE VIRTUAL TABLE `asset_fts` USING fts5(name, description, tags, prompt, tokenize = 'unicode61 remove_diacritics 2');

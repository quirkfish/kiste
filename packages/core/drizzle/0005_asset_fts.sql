-- Volltextindex (F-42) über Name, Beschreibung, Tags und Prompt der aktuellen Version.
-- rowid = search_docs.id; befüllt von packages/core/src/db/search.ts.
CREATE VIRTUAL TABLE `asset_fts` USING fts5(name, description, tags, prompt, tokenize = 'unicode61 remove_diacritics 2');

-- Volltextindex (F-42) zusätzlich über die Texte aller Kommentare eines Assets (#44).
-- FTS5 kennt kein ALTER für Spalten, daher neu anlegen. Die neue Tabelle ist leer; `ensureSearchIndex`
-- (packages/core/src/db/search.ts) sieht beim Öffnen weniger Zeilen als Assets und baut den Index neu auf.
DROP TABLE `asset_fts`;--> statement-breakpoint
CREATE VIRTUAL TABLE `asset_fts` USING fts5(name, description, tags, prompt, comments, tokenize = 'unicode61 remove_diacritics 2');

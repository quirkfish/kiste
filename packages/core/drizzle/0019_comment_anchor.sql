-- Verortete Kommentare (F-53, ADR 0013): `anchor` ist der Ort an der Version als JSON nach `AnchorSchema`
-- (packages/core/src/anchors.ts). NULL heißt ohne Ort; so bleiben alle bisherigen Kommentare gültig, ein Backfill gibt es nicht.
ALTER TABLE `comments` ADD `anchor` text;

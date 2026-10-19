-- Gleicht `blobs.mime` an `normalizeMime` (@kiste/core) an: ohne Parameter, klein geschrieben, ohne Leerraum
-- (`Image/PNG; charset=binary` -> `image/png`). Ältere Uploads haben den Content-Type samt Parametern gespeichert, dann
-- entstanden für sie keine Thumbnails (`canThumbnail`); neue Uploads normalisiert der Server beim Speichern.
-- `blobs` ist über `sha256` eindeutig: Zeilen, die sich nur im MIME-Typ unterscheiden, kann es nicht geben, nichts
-- fällt zusammen. Die Thumbnails der betroffenen Versionen entstehen mit „Renditions neu erzeugen“.
-- SQL ist dabei gröber als der Helfer: Es trimmt nur Leerzeichen, Tab, CR und LF (der Helfer jeden Leerraum), und
-- „kein type/subtype“ heißt hier nur „kein `/` mit je einem Zeichen davor und danach“ (der Helfer prüft auch Zeichen
-- und Länge). Was durchrutscht, normalisiert jeder Verbraucher beim Lesen erneut (`normalizeMime`, `canThumbnail`,
-- `deriveAssetType`); die Zeilen, die ältere Uploads schrieben, hatten schon die Form `type/subtype` und höchstens
-- Parameter und Großbuchstaben dazu.
UPDATE `blobs`
SET `mime` = lower(trim(substr(`mime` || ';', 1, instr(`mime` || ';', ';') - 1), ' ' || char(9) || char(10) || char(13)))
WHERE `mime` LIKE '%;%'
	OR `mime` <> lower(`mime`)
	OR `mime` <> trim(`mime`, ' ' || char(9) || char(10) || char(13));
--> statement-breakpoint
-- Ohne ein `/` mit Zeichen auf beiden Seiten (leer oder Müll) bleibt nur der allgemeine Typ, im Grundsatz wie bei
-- `normalizeMime`.
UPDATE `blobs` SET `mime` = 'application/octet-stream' WHERE `mime` NOT LIKE '_%/_%';

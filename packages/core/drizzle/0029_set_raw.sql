-- Rohmaterial-Sets (ADR 0021, F-22, F-25, #307). `assets.set_raw`, nur bei Sets: Die Kandidaten sind Rohmaterial, aus dem
-- der Agent das Asset erst baut; Kiste kopiert dann nie einen Kandidaten ins Ziel, und der Agent meldet jede gebaute
-- Version mit `set_built`. Bestehende Sets (und alle Assets) bekommen 0, verhalten sich also wie vorher; die Nachtragung
-- aus `provenance.sources` kommt mit #309. Der eindeutige Teilindex auf `candidates.target_version_id` sorgt dafür,
-- dass eine Version höchstens einem Kandidaten gehört; NULL heißt wie bisher „nie im Ziel“ und zählt nicht. Bisher
-- legte jede Kopie in ein Ziel eine eigene Version an, Dubletten gibt es also nicht.
ALTER TABLE `assets` ADD `set_raw` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `candidates_target_version` ON `candidates` (`target_version_id`) WHERE "candidates"."target_version_id" IS NOT NULL;
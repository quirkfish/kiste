-- Anchored comments (F-53, ADR 0013): `anchor` is the place on the version as JSON per `AnchorSchema`
-- (packages/core/src/anchors.ts). NULL means without a place; so all existing comments stay valid, there is no backfill.
ALTER TABLE `comments` ADD `anchor` text;

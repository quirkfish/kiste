-- Server-written threads (S-15): `system` NULL means "written by a user". Backfill: the pick thread each set still
-- links (`set_pick_thread_id`) is marked `pick`; older pick threads that a later decision resolved and replaced are not
-- linked anywhere and stay unmarked, since their words alone could also come from a user.
ALTER TABLE `comments` ADD `system` text;--> statement-breakpoint
UPDATE `comments` SET `system` = 'pick' WHERE `id` IN (SELECT `set_pick_thread_id` FROM `assets` WHERE `set_pick_thread_id` IS NOT NULL);

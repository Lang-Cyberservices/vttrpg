ALTER TABLE `campaign_members` ADD `seat_actor_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `scenes` ADD `kind` enum('map','theater') DEFAULT 'map' NOT NULL;--> statement-breakpoint
ALTER TABLE `scenes` ADD `background` enum('wood','felt','leather','stone');--> statement-breakpoint
ALTER TABLE `scenes` ADD `mood` enum('none','day','dusk','night','candle') DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE `scenes` ADD `spotlight` json;--> statement-breakpoint
ALTER TABLE `tokens` ADD `kind` enum('token','handout') DEFAULT 'token' NOT NULL;--> statement-breakpoint
ALTER TABLE `campaign_members` ADD CONSTRAINT `campaign_members_seat_actor_id_actors_id_fk` FOREIGN KEY (`seat_actor_id`) REFERENCES `actors`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Toda campanha existente ganha a mesa (cena de teatro) no topo da lista.
UPDATE `scenes` SET `sort` = `sort` + 1;--> statement-breakpoint
INSERT INTO `scenes` (`campaign_id`, `name`, `kind`, `sort`, `width`, `height`, `grid_size`, `grid_type`, `background`)
  SELECT `id`, 'Mesa', 'theater', 0, 1920, 1080, 100, 'none', 'wood' FROM `campaigns`;--> statement-breakpoint
INSERT INTO `scene_floors` (`scene_id`, `name`, `sort`)
  SELECT `id`, 'Mesa', 0 FROM `scenes` WHERE `kind` = 'theater';--> statement-breakpoint
UPDATE `campaigns` AS c SET `active_scene_id` = (
  SELECT s.`id` FROM `scenes` AS s WHERE s.`campaign_id` = c.`id` AND s.`kind` = 'theater' LIMIT 1
) WHERE c.`active_scene_id` IS NULL;

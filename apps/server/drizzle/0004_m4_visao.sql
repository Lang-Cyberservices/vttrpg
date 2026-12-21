CREATE TABLE `lights` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`scene_id` bigint unsigned NOT NULL,
	`floor_id` bigint unsigned NOT NULL,
	`x` double NOT NULL,
	`y` double NOT NULL,
	`bright` double NOT NULL DEFAULT 6,
	`dim` double NOT NULL DEFAULT 12,
	`color` varchar(7) NOT NULL DEFAULT '#ffd28a',
	`alpha` double NOT NULL DEFAULT 0.25,
	`enabled` boolean NOT NULL DEFAULT true,
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `lights_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `scene_floors` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`scene_id` bigint unsigned NOT NULL,
	`name` varchar(60) NOT NULL,
	`sort` int unsigned NOT NULL DEFAULT 0,
	`map_asset_id` bigint unsigned,
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `scene_floors_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `walls` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`scene_id` bigint unsigned NOT NULL,
	`floor_id` bigint unsigned NOT NULL,
	`x1` double NOT NULL,
	`y1` double NOT NULL,
	`x2` double NOT NULL,
	`y2` double NOT NULL,
	`sight` boolean NOT NULL DEFAULT true,
	`move` boolean NOT NULL DEFAULT true,
	`door` enum('none','door','secret') NOT NULL DEFAULT 'none',
	`door_state` enum('closed','open','locked') NOT NULL DEFAULT 'closed',
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `walls_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `scenes` ADD `vision` json DEFAULT (JSON_OBJECT('enabled', false, 'ambient', 'bright', 'exploration', false)) NOT NULL;--> statement-breakpoint
ALTER TABLE `scenes` ADD `movement` enum('free','locked') DEFAULT 'free' NOT NULL;--> statement-breakpoint
ALTER TABLE `tokens` ADD `floor_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `tokens` ADD `vision` json DEFAULT (JSON_OBJECT('enabled', false, 'range', NULL)) NOT NULL;--> statement-breakpoint
ALTER TABLE `tokens` ADD `light` json;--> statement-breakpoint
ALTER TABLE `tokens` ADD `display_name` enum('always','hover','owner','gm') DEFAULT 'always' NOT NULL;--> statement-breakpoint
ALTER TABLE `tokens` ADD `display_bars` enum('always','hover','owner','gm') DEFAULT 'always' NOT NULL;--> statement-breakpoint
ALTER TABLE `lights` ADD CONSTRAINT `lights_scene_id_scenes_id_fk` FOREIGN KEY (`scene_id`) REFERENCES `scenes`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lights` ADD CONSTRAINT `lights_floor_id_scene_floors_id_fk` FOREIGN KEY (`floor_id`) REFERENCES `scene_floors`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `scene_floors` ADD CONSTRAINT `scene_floors_scene_id_scenes_id_fk` FOREIGN KEY (`scene_id`) REFERENCES `scenes`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `scene_floors` ADD CONSTRAINT `scene_floors_map_asset_id_assets_id_fk` FOREIGN KEY (`map_asset_id`) REFERENCES `assets`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `walls` ADD CONSTRAINT `walls_scene_id_scenes_id_fk` FOREIGN KEY (`scene_id`) REFERENCES `scenes`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `walls` ADD CONSTRAINT `walls_floor_id_scene_floors_id_fk` FOREIGN KEY (`floor_id`) REFERENCES `scene_floors`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `lights_scene_idx` ON `lights` (`scene_id`);--> statement-breakpoint
CREATE INDEX `scene_floors_scene_idx` ON `scene_floors` (`scene_id`,`sort`);--> statement-breakpoint
CREATE INDEX `walls_scene_idx` ON `walls` (`scene_id`);--> statement-breakpoint
-- Dados existentes: um andar por cena com o mapa atual, e os tokens nele.
INSERT INTO `scene_floors` (`scene_id`, `name`, `sort`, `map_asset_id`) SELECT `id`, 'Térreo', 0, `map_asset_id` FROM `scenes`;--> statement-breakpoint
UPDATE `tokens` `t` JOIN `scene_floors` `f` ON `f`.`scene_id` = `t`.`scene_id` SET `t`.`floor_id` = `f`.`id`;--> statement-breakpoint
ALTER TABLE `tokens` MODIFY `floor_id` bigint unsigned NOT NULL;--> statement-breakpoint
ALTER TABLE `tokens` ADD CONSTRAINT `tokens_floor_id_scene_floors_id_fk` FOREIGN KEY (`floor_id`) REFERENCES `scene_floors`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `tokens_floor_idx` ON `tokens` (`floor_id`);
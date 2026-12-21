CREATE TABLE `combatants` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`combat_id` bigint unsigned NOT NULL,
	`token_id` bigint unsigned NOT NULL,
	`initiative` double,
	`tiebreak` double,
	`hidden` boolean NOT NULL DEFAULT false,
	`defeated` boolean NOT NULL DEFAULT false,
	`sort` int NOT NULL DEFAULT 0,
	CONSTRAINT `combatants_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `combats` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`campaign_id` bigint unsigned NOT NULL,
	`scene_id` bigint unsigned NOT NULL,
	`started` boolean NOT NULL DEFAULT false,
	`round` int NOT NULL DEFAULT 0,
	`active_combatant_id` bigint unsigned,
	`high_round` int NOT NULL DEFAULT 0,
	`high_ordinal` int NOT NULL DEFAULT -1,
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `combats_id` PRIMARY KEY(`id`),
	CONSTRAINT `combats_scene_id_unique` UNIQUE(`scene_id`)
);
--> statement-breakpoint
CREATE TABLE `effects` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`campaign_id` bigint unsigned NOT NULL,
	`actor_id` bigint unsigned NOT NULL,
	`token_id` bigint unsigned,
	`condition_id` varchar(32),
	`name` varchar(60) NOT NULL,
	`icon` varchar(16) NOT NULL,
	`modifiers` json NOT NULL DEFAULT (JSON_ARRAY()),
	`unit` enum('rounds','turns','seconds','unlimited') NOT NULL DEFAULT 'unlimited',
	`remaining` int,
	`expires_at` datetime(3),
	`combat_id` bigint unsigned,
	`anchor_combatant_id` bigint unsigned,
	`applied_round` int,
	`applied_turn_id` bigint unsigned,
	`hidden` boolean NOT NULL DEFAULT false,
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `effects_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `items` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`campaign_id` bigint unsigned NOT NULL,
	`actor_id` bigint unsigned NOT NULL,
	`type` varchar(32) NOT NULL,
	`name` varchar(100) NOT NULL,
	`image_asset_id` bigint unsigned,
	`data` json NOT NULL DEFAULT (JSON_OBJECT()),
	`quantity` int NOT NULL DEFAULT 1,
	`slot` varchar(32),
	`sort` int NOT NULL DEFAULT 0,
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `tokens` ADD `display_effects` enum('always','hover','owner','gm') DEFAULT 'always' NOT NULL;--> statement-breakpoint
ALTER TABLE `combatants` ADD CONSTRAINT `combatants_combat_id_combats_id_fk` FOREIGN KEY (`combat_id`) REFERENCES `combats`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `combatants` ADD CONSTRAINT `combatants_token_id_tokens_id_fk` FOREIGN KEY (`token_id`) REFERENCES `tokens`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `combats` ADD CONSTRAINT `combats_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `combats` ADD CONSTRAINT `combats_scene_id_scenes_id_fk` FOREIGN KEY (`scene_id`) REFERENCES `scenes`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `effects` ADD CONSTRAINT `effects_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `effects` ADD CONSTRAINT `effects_actor_id_actors_id_fk` FOREIGN KEY (`actor_id`) REFERENCES `actors`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `effects` ADD CONSTRAINT `effects_token_id_tokens_id_fk` FOREIGN KEY (`token_id`) REFERENCES `tokens`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `effects` ADD CONSTRAINT `effects_combat_id_combats_id_fk` FOREIGN KEY (`combat_id`) REFERENCES `combats`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `items` ADD CONSTRAINT `items_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `items` ADD CONSTRAINT `items_actor_id_actors_id_fk` FOREIGN KEY (`actor_id`) REFERENCES `actors`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `items` ADD CONSTRAINT `items_image_asset_id_assets_id_fk` FOREIGN KEY (`image_asset_id`) REFERENCES `assets`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `combatants_combat_idx` ON `combatants` (`combat_id`);--> statement-breakpoint
CREATE INDEX `combatants_token_idx` ON `combatants` (`token_id`);--> statement-breakpoint
CREATE INDEX `effects_actor_idx` ON `effects` (`actor_id`);--> statement-breakpoint
CREATE INDEX `effects_token_idx` ON `effects` (`token_id`);--> statement-breakpoint
CREATE INDEX `effects_expires_idx` ON `effects` (`expires_at`);--> statement-breakpoint
CREATE INDEX `items_actor_idx` ON `items` (`actor_id`,`sort`);
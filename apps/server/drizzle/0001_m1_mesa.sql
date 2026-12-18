CREATE TABLE `assets` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`campaign_id` bigint unsigned NOT NULL,
	`owner_id` bigint unsigned NOT NULL,
	`storage_key` varchar(255) NOT NULL,
	`name` varchar(255) NOT NULL,
	`mime` varchar(100) NOT NULL,
	`size` int unsigned NOT NULL,
	`width` int unsigned,
	`height` int unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `assets_id` PRIMARY KEY(`id`),
	CONSTRAINT `assets_storage_key_unique` UNIQUE(`storage_key`)
);
--> statement-breakpoint
CREATE TABLE `campaign_invites` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`campaign_id` bigint unsigned NOT NULL,
	`code` varchar(32) NOT NULL,
	`role` enum('player','observer') NOT NULL DEFAULT 'player',
	`max_uses` int unsigned,
	`uses` int unsigned NOT NULL DEFAULT 0,
	`expires_at` datetime(3),
	`revoked_at` datetime(3),
	`created_by` bigint unsigned NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `campaign_invites_id` PRIMARY KEY(`id`),
	CONSTRAINT `campaign_invites_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `chat_messages` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`campaign_id` bigint unsigned NOT NULL,
	`author_id` bigint unsigned NOT NULL,
	`kind` enum('text','roll') NOT NULL,
	`text` text,
	`roll` json,
	`visibility` enum('public','gm','blind','whisper') NOT NULL DEFAULT 'public',
	`recipients` json NOT NULL DEFAULT (JSON_ARRAY()),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `chat_messages_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `scenes` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`campaign_id` bigint unsigned NOT NULL,
	`name` varchar(120) NOT NULL,
	`sort` int unsigned NOT NULL DEFAULT 0,
	`map_asset_id` bigint unsigned,
	`width` int unsigned NOT NULL DEFAULT 2100,
	`height` int unsigned NOT NULL DEFAULT 1400,
	`grid_size` int unsigned NOT NULL DEFAULT 70,
	`grid_type` enum('square','none') NOT NULL DEFAULT 'square',
	`grid_color` varchar(7) NOT NULL DEFAULT '#000000',
	`grid_distance` double NOT NULL DEFAULT 1.5,
	`grid_units` varchar(16) NOT NULL DEFAULT 'm',
	`background_color` varchar(7) NOT NULL DEFAULT '#1f1d24',
	`fog` json NOT NULL DEFAULT (JSON_OBJECT('enabled', false, 'ops', JSON_ARRAY())),
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `scenes_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `tokens` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`scene_id` bigint unsigned NOT NULL,
	`name` varchar(100) NOT NULL,
	`image_asset_id` bigint unsigned,
	`x` double NOT NULL DEFAULT 0,
	`y` double NOT NULL DEFAULT 0,
	`width` double NOT NULL DEFAULT 1,
	`height` double NOT NULL DEFAULT 1,
	`layer` enum('map','tokens','gm') NOT NULL DEFAULT 'tokens',
	`color` varchar(7) NOT NULL DEFAULT '#7c3aed',
	`controlled_by` json NOT NULL DEFAULT (JSON_ARRAY()),
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `tokens_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `campaigns` ADD `active_scene_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `assets` ADD CONSTRAINT `assets_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `assets` ADD CONSTRAINT `assets_owner_id_users_id_fk` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `campaign_invites` ADD CONSTRAINT `campaign_invites_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `campaign_invites` ADD CONSTRAINT `campaign_invites_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `chat_messages` ADD CONSTRAINT `chat_messages_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `chat_messages` ADD CONSTRAINT `chat_messages_author_id_users_id_fk` FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `scenes` ADD CONSTRAINT `scenes_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `scenes` ADD CONSTRAINT `scenes_map_asset_id_assets_id_fk` FOREIGN KEY (`map_asset_id`) REFERENCES `assets`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tokens` ADD CONSTRAINT `tokens_scene_id_scenes_id_fk` FOREIGN KEY (`scene_id`) REFERENCES `scenes`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tokens` ADD CONSTRAINT `tokens_image_asset_id_assets_id_fk` FOREIGN KEY (`image_asset_id`) REFERENCES `assets`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `assets_campaign_idx` ON `assets` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `campaign_invites_campaign_idx` ON `campaign_invites` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `chat_messages_campaign_idx` ON `chat_messages` (`campaign_id`,`id`);--> statement-breakpoint
CREATE INDEX `scenes_campaign_idx` ON `scenes` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `tokens_scene_idx` ON `tokens` (`scene_id`);
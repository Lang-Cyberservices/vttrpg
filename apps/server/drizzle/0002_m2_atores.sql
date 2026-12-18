CREATE TABLE `actor_ownership` (
	`actor_id` bigint unsigned NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`level` enum('none','limited','observer','owner') NOT NULL,
	CONSTRAINT `actor_ownership_actor_id_user_id_pk` PRIMARY KEY(`actor_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `actors` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`campaign_id` bigint unsigned NOT NULL,
	`name` varchar(100) NOT NULL,
	`type` varchar(32) NOT NULL DEFAULT 'pc',
	`image_asset_id` bigint unsigned,
	`default_ownership` enum('none','limited','observer','owner') NOT NULL DEFAULT 'none',
	`data` json NOT NULL DEFAULT (JSON_OBJECT()),
	`created_by` bigint unsigned,
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `actors_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `change_log` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`campaign_id` bigint unsigned NOT NULL,
	`entity` enum('actor','token') NOT NULL,
	`entity_id` bigint unsigned NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`changes` json NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `change_log_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `system_configs` (
	`campaign_id` bigint unsigned NOT NULL,
	`config` json NOT NULL,
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `system_configs_campaign_id` PRIMARY KEY(`campaign_id`)
);
--> statement-breakpoint
ALTER TABLE `tokens` ADD `actor_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `tokens` ADD `actor_link` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `tokens` ADD `delta` json DEFAULT (JSON_OBJECT()) NOT NULL;--> statement-breakpoint
ALTER TABLE `tokens` ADD `bar1` varchar(32);--> statement-breakpoint
ALTER TABLE `tokens` ADD `bar2` varchar(32);--> statement-breakpoint
ALTER TABLE `actor_ownership` ADD CONSTRAINT `actor_ownership_actor_id_actors_id_fk` FOREIGN KEY (`actor_id`) REFERENCES `actors`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `actor_ownership` ADD CONSTRAINT `actor_ownership_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `actors` ADD CONSTRAINT `actors_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `actors` ADD CONSTRAINT `actors_image_asset_id_assets_id_fk` FOREIGN KEY (`image_asset_id`) REFERENCES `assets`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `actors` ADD CONSTRAINT `actors_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `change_log` ADD CONSTRAINT `change_log_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `change_log` ADD CONSTRAINT `change_log_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `system_configs` ADD CONSTRAINT `system_configs_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `actor_ownership_user_idx` ON `actor_ownership` (`user_id`);--> statement-breakpoint
CREATE INDEX `actors_campaign_idx` ON `actors` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `change_log_entity_idx` ON `change_log` (`entity`,`entity_id`,`id`);--> statement-breakpoint
ALTER TABLE `tokens` ADD CONSTRAINT `tokens_actor_id_actors_id_fk` FOREIGN KEY (`actor_id`) REFERENCES `actors`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `tokens_actor_idx` ON `tokens` (`actor_id`);
CREATE TABLE `compendium_entries` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`compendium_id` bigint unsigned NOT NULL,
	`kind` enum('actor','item','document') NOT NULL,
	`type` varchar(32),
	`name` varchar(100) NOT NULL,
	`folder` varchar(60),
	`image_asset_id` bigint unsigned,
	`content` json NOT NULL,
	`content_hash` varchar(64) NOT NULL,
	`sort` int NOT NULL DEFAULT 0,
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `compendium_entries_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `compendiums` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`scope` enum('campaign','user') NOT NULL,
	`campaign_id` bigint unsigned,
	`owner_id` bigint unsigned NOT NULL,
	`name` varchar(100) NOT NULL,
	`description` text,
	`system_id` varchar(64),
	`player_visible` boolean NOT NULL DEFAULT false,
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `compendiums_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `document_links` (
	`document_id` bigint unsigned NOT NULL,
	`target_type` enum('actor','scene','token','doc') NOT NULL,
	`target_id` bigint unsigned NOT NULL,
	CONSTRAINT `document_links_document_id_target_type_target_id_pk` PRIMARY KEY(`document_id`,`target_type`,`target_id`)
);
--> statement-breakpoint
CREATE TABLE `document_shares` (
	`document_id` bigint unsigned NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	CONSTRAINT `document_shares_document_id_user_id_pk` PRIMARY KEY(`document_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `document_versions` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`document_id` bigint unsigned NOT NULL,
	`n` int NOT NULL,
	`title` varchar(150) NOT NULL,
	`content` mediumtext NOT NULL,
	`session` json,
	`user_id` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `document_versions_id` PRIMARY KEY(`id`),
	CONSTRAINT `document_versions_n_idx` UNIQUE(`document_id`,`n`)
);
--> statement-breakpoint
CREATE TABLE `documents` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`campaign_id` bigint unsigned NOT NULL,
	`owner_id` bigint unsigned NOT NULL,
	`kind` enum('page','session') NOT NULL DEFAULT 'page',
	`folder` varchar(60) NOT NULL DEFAULT '',
	`title` varchar(150) NOT NULL,
	`content` mediumtext NOT NULL,
	`visibility` enum('gm','all','users') NOT NULL DEFAULT 'gm',
	`session` json,
	`sort` int NOT NULL DEFAULT 0,
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `documents_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `assets` MODIFY COLUMN `campaign_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `actors` ADD `source` json;--> statement-breakpoint
ALTER TABLE `items` ADD `source` json;--> statement-breakpoint
ALTER TABLE `compendium_entries` ADD CONSTRAINT `compendium_entries_compendium_id_compendiums_id_fk` FOREIGN KEY (`compendium_id`) REFERENCES `compendiums`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `compendium_entries` ADD CONSTRAINT `compendium_entries_image_asset_id_assets_id_fk` FOREIGN KEY (`image_asset_id`) REFERENCES `assets`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `compendiums` ADD CONSTRAINT `compendiums_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `compendiums` ADD CONSTRAINT `compendiums_owner_id_users_id_fk` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document_links` ADD CONSTRAINT `document_links_document_id_documents_id_fk` FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document_shares` ADD CONSTRAINT `document_shares_document_id_documents_id_fk` FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document_shares` ADD CONSTRAINT `document_shares_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document_versions` ADD CONSTRAINT `document_versions_document_id_documents_id_fk` FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document_versions` ADD CONSTRAINT `document_versions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `documents` ADD CONSTRAINT `documents_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `documents` ADD CONSTRAINT `documents_owner_id_users_id_fk` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `compendium_entries_idx` ON `compendium_entries` (`compendium_id`,`kind`,`name`);--> statement-breakpoint
CREATE INDEX `compendiums_campaign_idx` ON `compendiums` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `compendiums_owner_idx` ON `compendiums` (`owner_id`,`scope`);--> statement-breakpoint
CREATE INDEX `document_links_target_idx` ON `document_links` (`target_type`,`target_id`);--> statement-breakpoint
CREATE INDEX `document_shares_user_idx` ON `document_shares` (`user_id`);--> statement-breakpoint
CREATE INDEX `documents_campaign_idx` ON `documents` (`campaign_id`,`folder`,`sort`);
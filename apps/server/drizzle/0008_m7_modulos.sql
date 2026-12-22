CREATE TABLE `api_tokens` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`name` varchar(60) NOT NULL,
	`prefix` varchar(16) NOT NULL,
	`token_hash` varchar(64) NOT NULL,
	`scopes` json NOT NULL,
	`campaign_id` bigint unsigned,
	`expires_at` datetime(3),
	`last_used_at` datetime(3),
	`revoked_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `api_tokens_id` PRIMARY KEY(`id`),
	CONSTRAINT `api_tokens_prefix_unique` UNIQUE(`prefix`)
);
--> statement-breakpoint
CREATE TABLE `campaign_modules` (
	`campaign_id` bigint unsigned NOT NULL,
	`module_id` varchar(64) NOT NULL,
	`enabled` boolean NOT NULL DEFAULT false,
	`granted` json NOT NULL DEFAULT (JSON_ARRAY()),
	`approved_version` varchar(32),
	`settings` json NOT NULL DEFAULT (JSON_OBJECT()),
	`enabled_by` bigint unsigned,
	`paused_reason` varchar(300),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `campaign_modules_campaign_id_module_id_pk` PRIMARY KEY(`campaign_id`,`module_id`)
);
--> statement-breakpoint
CREATE TABLE `macro_slots` (
	`campaign_id` bigint unsigned NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`slot` int NOT NULL,
	`macro_id` bigint unsigned NOT NULL,
	CONSTRAINT `macro_slots_campaign_id_user_id_slot_pk` PRIMARY KEY(`campaign_id`,`user_id`,`slot`)
);
--> statement-breakpoint
CREATE TABLE `macros` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`campaign_id` bigint unsigned NOT NULL,
	`owner_id` bigint unsigned NOT NULL,
	`name` varchar(60) NOT NULL,
	`icon` varchar(16) NOT NULL DEFAULT '⚡',
	`kind` enum('steps','script') NOT NULL,
	`steps` json NOT NULL DEFAULT (JSON_ARRAY()),
	`script` mediumtext NOT NULL,
	`shared` boolean NOT NULL DEFAULT false,
	`version` bigint unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `macros_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `module_store` (
	`campaign_id` bigint unsigned NOT NULL,
	`module_id` varchar(64) NOT NULL,
	`key` varchar(100) NOT NULL,
	`value` json NOT NULL,
	`size` int unsigned NOT NULL DEFAULT 0,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `module_store_campaign_id_module_id_key_pk` PRIMARY KEY(`campaign_id`,`module_id`,`key`)
);
--> statement-breakpoint
ALTER TABLE `api_tokens` ADD CONSTRAINT `api_tokens_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `api_tokens` ADD CONSTRAINT `api_tokens_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `campaign_modules` ADD CONSTRAINT `campaign_modules_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `campaign_modules` ADD CONSTRAINT `campaign_modules_enabled_by_users_id_fk` FOREIGN KEY (`enabled_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `macro_slots` ADD CONSTRAINT `macro_slots_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `macro_slots` ADD CONSTRAINT `macro_slots_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `macro_slots` ADD CONSTRAINT `macro_slots_macro_id_macros_id_fk` FOREIGN KEY (`macro_id`) REFERENCES `macros`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `macros` ADD CONSTRAINT `macros_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `macros` ADD CONSTRAINT `macros_owner_id_users_id_fk` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `module_store` ADD CONSTRAINT `module_store_campaign_id_campaigns_id_fk` FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `api_tokens_user_idx` ON `api_tokens` (`user_id`);--> statement-breakpoint
CREATE INDEX `macros_campaign_idx` ON `macros` (`campaign_id`,`owner_id`);
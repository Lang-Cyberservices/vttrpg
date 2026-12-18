ALTER TABLE `campaigns` ADD `system_version` varchar(32);--> statement-breakpoint
ALTER TABLE `system_configs` ADD `system_id` varchar(64) DEFAULT 'simple' NOT NULL;--> statement-breakpoint
ALTER TABLE `system_configs` DROP PRIMARY KEY, ADD PRIMARY KEY(`campaign_id`,`system_id`);

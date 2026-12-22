CREATE TABLE `installed_packages` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`kind` enum('system','module','pack') NOT NULL,
	`package_id` varchar(64) NOT NULL,
	`version` varchar(32) NOT NULL,
	`sha256` varchar(64) NOT NULL,
	`size` int NOT NULL,
	`storage_key` varchar(200) NOT NULL,
	`source` varchar(1000) NOT NULL,
	`installed_by` bigint unsigned,
	`installed_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `installed_packages_id` PRIMARY KEY(`id`),
	CONSTRAINT `installed_packages_kind_id` UNIQUE(`kind`,`package_id`)
);
--> statement-breakpoint
ALTER TABLE `installed_packages` ADD CONSTRAINT `installed_packages_installed_by_users_id_fk` FOREIGN KEY (`installed_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;
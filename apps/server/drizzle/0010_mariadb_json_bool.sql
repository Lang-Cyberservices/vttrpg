ALTER TABLE `scenes` MODIFY COLUMN `fog` json NOT NULL DEFAULT ('{"enabled": false, "ops": []}');--> statement-breakpoint
ALTER TABLE `scenes` MODIFY COLUMN `vision` json NOT NULL DEFAULT ('{"enabled": false, "ambient": "bright", "exploration": false}');--> statement-breakpoint
ALTER TABLE `tokens` MODIFY COLUMN `vision` json NOT NULL DEFAULT ('{"enabled": false, "range": null}');
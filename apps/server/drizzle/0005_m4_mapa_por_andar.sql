ALTER TABLE `scenes` DROP FOREIGN KEY `scenes_map_asset_id_assets_id_fk`;
--> statement-breakpoint
ALTER TABLE `scenes` DROP COLUMN `map_asset_id`;
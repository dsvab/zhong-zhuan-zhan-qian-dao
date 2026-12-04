ALTER TABLE `accounts` ADD COLUMN `invite_url` text;
--> statement-breakpoint
ALTER TABLE `accounts` ADD COLUMN `invite_code` text;
--> statement-breakpoint
ALTER TABLE `accounts` ADD COLUMN `balance_updated_at` integer;
--> statement-breakpoint
ALTER TABLE `accounts` ADD COLUMN `balance_refresh_requested_at` integer;

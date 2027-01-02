-- WebAppSuite User Profiles & Cloud Sync Database Schema
-- Compatible with MySQL 5.7+ and MariaDB 10.x (Standard InfinityFree phpMyAdmin)

-- Ensure utf8mb4 encoding for full unicode and emoji support
SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

-- 1. Central Users table: stores user profiles with optional password hash across the entire suite
CREATE TABLE IF NOT EXISTS `suite_users` (
    `id` INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    `username` VARCHAR(64) NOT NULL UNIQUE,
    `password_hash` VARCHAR(255) DEFAULT NULL, -- NULL indicates an open/unprotected profile
    `auth_token` VARCHAR(64) DEFAULT NULL,     -- Session token for sync authentication
    `token_expires` DATETIME DEFAULT NULL,
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `last_login` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX `idx_username` (`username`),
    INDEX `idx_auth_token` (`auth_token`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. User App Data table: stores key-value JSON configurations per app per user
CREATE TABLE IF NOT EXISTS `suite_user_data` (
    `id` INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    `user_id` INT UNSIGNED NOT NULL,
    `app_id` VARCHAR(32) NOT NULL,              -- e.g. 'scoreboard', 'bingo', 'bagscore', 'driverscore'
    `data_json` LONGTEXT NOT NULL,              -- Serialized JSON containing user settings & history
    `version` INT UNSIGNED DEFAULT 1,           -- Incremental revision counter for sync resolution
    `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY `uq_user_app` (`user_id`, `app_id`),
    INDEX `idx_user_app` (`user_id`, `app_id`),
    CONSTRAINT `fk_suite_user_data_user` 
        FOREIGN KEY (`user_id`) 
        REFERENCES `suite_users` (`id`) 
        ON DELETE CASCADE 
        ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Per-device sessions: stores hashed auth tokens and sliding expirations
CREATE TABLE IF NOT EXISTS `suite_sessions` (
    `id` INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    `user_id` INT UNSIGNED NOT NULL,
    `token_hash` CHAR(64) NOT NULL UNIQUE,      -- sha256 of client session token
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `last_used_at` DATETIME DEFAULT NULL,
    `expires_at` DATETIME NOT NULL,             -- default 90 days, sliding
    INDEX `idx_sessions_user` (`user_id`),
    CONSTRAINT `fk_sessions_user` FOREIGN KEY (`user_id`)
        REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3b. User Groups table: named access tiers. A higher rank includes the access of lower ranks.
CREATE TABLE IF NOT EXISTS `suite_groups` (
    `id` INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    `slug` VARCHAR(32) NOT NULL UNIQUE,         -- value checked by code: general, special, admin
    `name` VARCHAR(64) NOT NULL,                -- display name
    `rank` TINYINT UNSIGNED NOT NULL,           -- access check is user_max_rank >= required_rank
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed fixed-id groups so foreign keys and seeds stay stable
INSERT IGNORE INTO `suite_groups` (`id`, `slug`, `name`, `rank`) VALUES
(1, 'general', 'General', 0),
(2, 'special', 'Special', 10),
(3, 'admin', 'Admin', 100);

-- 3c. User Group Membership table: only special/admin rows are stored (General is implicit for signed-in users)
CREATE TABLE IF NOT EXISTS `suite_user_groups` (
    `user_id` INT UNSIGNED NOT NULL,
    `group_id` INT UNSIGNED NOT NULL,
    `granted_by` INT UNSIGNED NULL,             -- admin who added the member; NULL = seeded or set by hand
    `granted_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`user_id`, `group_id`),
    INDEX `idx_user_groups_group` (`group_id`),
    CONSTRAINT `fk_user_groups_user` FOREIGN KEY (`user_id`)
        REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `fk_user_groups_group` FOREIGN KEY (`group_id`)
        REFERENCES `suite_groups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `fk_user_groups_granted_by` FOREIGN KEY (`granted_by`)
        REFERENCES `suite_users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3d. App Access table: lowest group allowed to see an app. Apps without a row are open to everyone.
CREATE TABLE IF NOT EXISTS `suite_app_access` (
    `app_id` VARCHAR(32) NOT NULL PRIMARY KEY,  -- matches suite_user_data.app_id and the launcher data-app-id
    `min_group_id` INT UNSIGNED NOT NULL,
    CONSTRAINT `fk_app_access_group` FOREIGN KEY (`min_group_id`)
        REFERENCES `suite_groups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed default access restriction for the toys app (restricted to Special group and above)
INSERT IGNORE INTO `suite_app_access` (`app_id`, `min_group_id`) VALUES
('toys', 2);

-- 4. Scoreboard Games table: stores match records, snapshots, and denormalized scores
CREATE TABLE IF NOT EXISTS `scoreboard_games` (
    `id` INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    `game_id` CHAR(36) NOT NULL UNIQUE,         -- client-generated UUIDv4
    `app_id` VARCHAR(32) NOT NULL DEFAULT 'scoreboard',
    `owner_id` INT UNSIGNED NULL,               -- NULL = guest game
    `write_token_hash` CHAR(64) NOT NULL,       -- sha256 of client-generated per-game secret
    `visibility` ENUM('public','private') NOT NULL DEFAULT 'public',
    `status` ENUM('live','final') NOT NULL DEFAULT 'live',
    `ended_by` ENUM('user','new_game','timeout','abandoned') NULL,
    `rev` INT UNSIGNED NOT NULL DEFAULT 0,
    -- Denormalized columns for fast list views
    `home_name` VARCHAR(60) NOT NULL DEFAULT 'Home',
    `away_name` VARCHAR(60) NOT NULL DEFAULT 'Away',
    `home_score` INT NOT NULL DEFAULT 0,
    `away_score` INT NOT NULL DEFAULT 0,
    `current_period` TINYINT UNSIGNED NOT NULL DEFAULT 1,
    `timer_running` TINYINT(1) NOT NULL DEFAULT 0,
    `is_paused` TINYINT(1) NOT NULL DEFAULT 0,
    `elapsed_ms` BIGINT UNSIGNED NOT NULL DEFAULT 0,
    -- Full snapshot: configuration, colors, time limit, score history log
    `state_json` LONGTEXT NOT NULL,
    `started_at` DATETIME NOT NULL,
    `ended_at` DATETIME NULL,
    `last_activity_at` DATETIME NOT NULL,
    `expires_at` DATETIME NULL,                 -- set for guest games only; NULL = keep until deleted
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX `idx_scoreboard_games_owner` (`owner_id`, `started_at`),
    INDEX `idx_scoreboard_games_owner_team` (`owner_id`, `home_name`),
    INDEX `idx_scoreboard_games_public` (`visibility`, `status`, `last_activity_at`),
    INDEX `idx_scoreboard_games_expires` (`expires_at`),
    CONSTRAINT `fk_scoreboard_games_owner` FOREIGN KEY (`owner_id`)
        REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4b. Scoreboard Game Tombstones table: stores IDs of permanently deleted games to prevent sync resurrection
CREATE TABLE IF NOT EXISTS `scoreboard_game_tombstones` (
    `game_id` VARCHAR(36) NOT NULL PRIMARY KEY,
    `deleted_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Bingo Cards table: stores shared global card library
CREATE TABLE IF NOT EXISTS `bingo_cards` (
    `id`          VARCHAR(36)   NOT NULL,
    `label`       VARCHAR(100)  NOT NULL DEFAULT '',
    `serial`      VARCHAR(50)   NOT NULL DEFAULT '',
    `squares`     LONGTEXT      NOT NULL,
    `created_by`  VARCHAR(100)  DEFAULT NULL,
    `created_at`  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at`  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    `deleted_at`  DATETIME      DEFAULT NULL,
    PRIMARY KEY (`id`),
    INDEX `idx_bingo_cards_updated` (`updated_at`),
    INDEX `idx_bingo_cards_created_by` (`created_by`),
    INDEX `idx_bingo_cards_deleted` (`deleted_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Bingo Card Favorites table: per-user favorites
CREATE TABLE IF NOT EXISTS `bingo_card_favorites` (
    `user_id`       VARCHAR(100)  NOT NULL,
    `card_id`       VARCHAR(36)   NOT NULL,
    `favorited_at`  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`user_id`, `card_id`),
    INDEX `idx_bingo_favorites_user` (`user_id`),
    CONSTRAINT `fk_bingo_favorites_card`
        FOREIGN KEY (`card_id`) REFERENCES `bingo_cards` (`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Bingo Games table: game mode definitions
CREATE TABLE IF NOT EXISTS `bingo_games` (
    `id`          VARCHAR(36)   NOT NULL,
    `name`        VARCHAR(100)  NOT NULL,
    `builtin`     TINYINT(1)    NOT NULL DEFAULT 0,
    `created_at`  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `updated_at`  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    `deleted_at`  DATETIME      DEFAULT NULL,
    PRIMARY KEY (`id`),
    INDEX `idx_bingo_games_builtin` (`builtin`),
    INDEX `idx_bingo_games_deleted` (`deleted_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Bingo Win Patterns table: win patterns belonging to a bingo game
CREATE TABLE IF NOT EXISTS `bingo_patterns` (
    `id`          VARCHAR(36)   NOT NULL,
    `game_id`     VARCHAR(36)   NOT NULL,
    `name`        VARCHAR(100)  NOT NULL,
    `cells`       LONGTEXT      NOT NULL,
    `sort_order`  INT           NOT NULL DEFAULT 0,
    PRIMARY KEY (`id`),
    INDEX `idx_bingo_patterns_game` (`game_id`),
    CONSTRAINT `fk_bingo_patterns_game`
        FOREIGN KEY (`game_id`) REFERENCES `bingo_games` (`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed built-in Bingo games if table is empty
INSERT IGNORE INTO `bingo_games` (`id`, `name`, `builtin`) VALUES
('00000000-0000-4000-8000-000000000001', 'Regular Bingo', 1),
('00000000-0000-4000-8000-000000000002', 'Four Corners', 1),
('00000000-0000-4000-8000-000000000003', 'Blackout', 1),
('00000000-0000-4000-8000-000000000004', 'X Pattern', 1),
('00000000-0000-4000-8000-000000000005', 'T-Shape', 1),
('00000000-0000-4000-8000-000000000006', 'L-Shape', 1);

-- Seed built-in game patterns
INSERT IGNORE INTO `bingo_patterns` (`id`, `game_id`, `name`, `cells`, `sort_order`) VALUES
('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'Row 1', '[0,1,2,3,4]', 0),
('10000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'Row 2', '[5,6,7,8,9]', 1),
('10000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001', 'Row 3', '[10,11,12,13,14]', 2),
('10000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000001', 'Row 4', '[15,16,17,18,19]', 3),
('10000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000001', 'Row 5', '[20,21,22,23,24]', 4),
('10000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000001', 'Col B', '[0,5,10,15,20]', 5),
('10000000-0000-4000-8000-000000000007', '00000000-0000-4000-8000-000000000001', 'Col I', '[1,6,11,16,21]', 6),
('10000000-0000-4000-8000-000000000008', '00000000-0000-4000-8000-000000000001', 'Col N', '[2,7,12,17,22]', 7),
('10000000-0000-4000-8000-000000000009', '00000000-0000-4000-8000-000000000001', 'Col G', '[3,8,13,18,23]', 8),
('10000000-0000-4000-8000-000000000010', '00000000-0000-4000-8000-000000000001', 'Col O', '[4,9,14,19,24]', 9),
('10000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000001', 'Diagonal \\', '[0,6,12,18,24]', 10),
('10000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000001', 'Diagonal /', '[4,8,12,16,20]', 11),
('20000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'Four Corners', '[0,4,20,24]', 0),
('30000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003', 'Blackout', '[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24]', 0),
('40000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000004', 'X Pattern', '[0,4,6,8,12,16,18,20,24]', 0),
('50000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000005', 'T-Shape', '[0,1,2,3,4,7,12,17,22]', 0),
('60000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000006', 'L-Shape', '[0,5,10,15,20,21,22,23,24]', 0);

SET FOREIGN_KEY_CHECKS = 1;

-- Bingo scan training samples: one row per confirmed card scan uploaded by a phone (see Bingo/bingo-scan-redesign-spec.md, section 9).
-- Rows live here only until a training run has used them; training.php (trainingEnsureTable) holds the same definition.
CREATE TABLE IF NOT EXISTS `bingo_scan_samples` (
    `id`          VARCHAR(36)  NOT NULL,          -- client-generated UUID, makes uploads idempotent
    `schema_ver`  TINYINT      NOT NULL,
    `created_at`  DATETIME     NOT NULL,          -- client capture time (UTC)
    `received_at` DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `app_version` VARCHAR(10)  NOT NULL,
    `profile`     VARCHAR(20)  NOT NULL,
    `reader`      VARCHAR(40)  NOT NULL,          -- id@version
    `device`      VARCHAR(100) NOT NULL DEFAULT '',
    `uploaded_by` VARCHAR(100) DEFAULT NULL,      -- SuiteProfile username; NULL = guest
    `ip_hash`     CHAR(64)     NOT NULL,          -- salted SHA-256, used only for rate limiting
    `cells`       JSON         NOT NULL,
    `meta`        JSON         NOT NULL,
    `sheet`       MEDIUMBLOB   NOT NULL,          -- JPEG, at most 100 KB
    `photo`       MEDIUMBLOB   DEFAULT NULL,      -- JPEG, at most 300 KB
    `status`      VARCHAR(10)  NOT NULL DEFAULT 'new',
    PRIMARY KEY (`id`),
    INDEX `idx_scan_samples_received` (`received_at`),
    INDEX `idx_scan_samples_status` (`status`),
    INDEX `idx_scan_samples_ip` (`ip_hash`, `received_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Period tracker server backup (optional, per user). One row in period_sync_state means the user has
-- turned backup on. period_records holds one row per record (JSON), synced last-write-wins by updated_at.
-- change_seq is a per-user counter used as the pull cursor so device clocks never matter.
CREATE TABLE IF NOT EXISTS `period_sync_state` (
    `user_id` INT UNSIGNED NOT NULL PRIMARY KEY,
    `enabled_at` DATETIME NOT NULL,
    `last_seq` BIGINT UNSIGNED NOT NULL DEFAULT 0,
    CONSTRAINT `fk_period_sync_state_user`
        FOREIGN KEY (`user_id`)
        REFERENCES `suite_users` (`id`)
        ON DELETE CASCADE
        ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `period_records` (
    `user_id` INT UNSIGNED NOT NULL,
    `store` VARCHAR(32) NOT NULL,               -- period_entries, cycle_flags, settings, health_note_dismissals, daily_logs
    `record_id` VARCHAR(36) NOT NULL,           -- client UUID, or 'settings'
    `data_json` MEDIUMTEXT NOT NULL,            -- the full client record
    `client_updated_at` CHAR(24) NOT NULL,      -- record updated_at, fixed-format ISO UTC (compares as text)
    `deleted` TINYINT(1) NOT NULL DEFAULT 0,
    `change_seq` BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (`user_id`, `store`, `record_id`),
    INDEX `idx_period_records_seq` (`user_id`, `change_seq`),
    CONSTRAINT `fk_period_records_user`
        FOREIGN KEY (`user_id`)
        REFERENCES `suite_users` (`id`)
        ON DELETE CASCADE
        ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Cycle partner sharing: who may see a filtered, read-only view of a profile's period_records
-- (api/cycle-share-lib.php creates it too). Ending sharing deletes the row.
CREATE TABLE IF NOT EXISTS `period_shares` (
    `owner_id` INT UNSIGNED NOT NULL,
    `partner_id` INT UNSIGNED NOT NULL,
    `status` VARCHAR(10) NOT NULL,              -- pending or active
    `shows_json` VARCHAR(255) NOT NULL,         -- switches: phases, intimacy, declines, decline_reasons, notes
    `created_at` DATETIME NOT NULL,
    PRIMARY KEY (`owner_id`, `partner_id`),
    INDEX `idx_period_shares_partner` (`partner_id`),
    CONSTRAINT `fk_period_shares_owner` FOREIGN KEY (`owner_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `fk_period_shares_partner` FOREIGN KEY (`partner_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Plate sync (per user, any signed-in profile). One row in plate_sync_state means the user's Plate
-- records sync to the server. plate_records holds one row per record (JSON), last-write-wins by updated_at.
-- change_seq is a per-user counter used as the pull cursor so device clocks never matter.
CREATE TABLE IF NOT EXISTS `plate_sync_state` (
    `user_id` INT UNSIGNED NOT NULL PRIMARY KEY,
    `enabled_at` DATETIME NOT NULL,
    `last_seq` BIGINT UNSIGNED NOT NULL DEFAULT 0,
    CONSTRAINT `fk_plate_sync_state_user`
        FOREIGN KEY (`user_id`)
        REFERENCES `suite_users` (`id`)
        ON DELETE CASCADE
        ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `plate_records` (
    `user_id` INT UNSIGNED NOT NULL,
    `store` VARCHAR(32) NOT NULL,               -- settings, log_entries, recipes, goals, water
    `record_id` VARCHAR(36) NOT NULL,           -- client UUID, or 'settings', or the day for water
    `data_json` MEDIUMTEXT NOT NULL,            -- the full client record
    `client_updated_at` CHAR(24) NOT NULL,      -- record updated_at, fixed-format ISO UTC (compares as text)
    `deleted` TINYINT(1) NOT NULL DEFAULT 0,
    `change_seq` BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (`user_id`, `store`, `record_id`),
    INDEX `idx_plate_records_seq` (`user_id`, `change_seq`),
    CONSTRAINT `fk_plate_records_user`
        FOREIGN KEY (`user_id`)
        REFERENCES `suite_users` (`id`)
        ON DELETE CASCADE
        ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Recipes: each profile's own records (recipes, tags, tag groups, settings), one row per record, the later updated_at
-- wins. change_seq is a per-user counter used as the pull cursor. Photos are kept as rows because the host caps files.
CREATE TABLE IF NOT EXISTS `recipes_sync_state` (
    `user_id` INT UNSIGNED NOT NULL PRIMARY KEY,
    `last_seq` BIGINT UNSIGNED NOT NULL DEFAULT 0,
    CONSTRAINT `fk_recipes_sync_state_user` FOREIGN KEY (`user_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `recipes_records` (
    `user_id` INT UNSIGNED NOT NULL,
    `store` VARCHAR(16) NOT NULL,                -- recipes, tags, tag_groups, settings
    `record_id` VARCHAR(64) NOT NULL,
    `data_json` MEDIUMTEXT NOT NULL,             -- the full client record
    `client_updated_at` CHAR(24) NOT NULL,       -- fixed-format ISO UTC (compares as text)
    `deleted` TINYINT(1) NOT NULL DEFAULT 0,
    `change_seq` BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (`user_id`, `store`, `record_id`),
    INDEX `idx_recipes_records_seq` (`user_id`, `change_seq`),
    CONSTRAINT `fk_recipes_records_user` FOREIGN KEY (`user_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `recipes_photos` (
    `user_id` INT UNSIGNED NOT NULL,
    `id` VARCHAR(36) NOT NULL,
    `thumb_img` MEDIUMBLOB NOT NULL,             -- JPEG, about 30 KB
    `full_img` MEDIUMBLOB NOT NULL,              -- JPEG, about 300 KB
    `bytes` INT UNSIGNED NOT NULL,
    `created_at` DATETIME NOT NULL,
    PRIMARY KEY (`user_id`, `id`),
    CONSTRAINT `fk_recipes_photos_user` FOREIGN KEY (`user_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Website imports in the last hour, for the rate limit (api/recipes-import.php creates it too).
CREATE TABLE IF NOT EXISTS `recipes_fetch_log` (
    `user_id` INT UNSIGNED NOT NULL,
    `fetched_at` INT UNSIGNED NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Read-only links to one recipe (api/recipes-public.php). Turning a link off keeps the row.
CREATE TABLE IF NOT EXISTS `recipes_links` (
    `token` CHAR(32) NOT NULL PRIMARY KEY,       -- 128 random bits
    `user_id` INT UNSIGNED NOT NULL,
    `recipe_id` VARCHAR(36) NOT NULL,
    `created_at` DATETIME NOT NULL,
    `revoked` TINYINT(1) NOT NULL DEFAULT 0,
    INDEX `idx_recipes_links_recipe` (`user_id`, `recipe_id`),
    CONSTRAINT `fk_recipes_links_user` FOREIGN KEY (`user_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Recipes sent to another user, waiting to be accepted or declined (api/recipes-social-lib.php).
CREATE TABLE IF NOT EXISTS `recipes_inbox` (
    `id` CHAR(36) NOT NULL PRIMARY KEY,
    `sender_id` INT UNSIGNED NOT NULL,
    `recipient_id` INT UNSIGNED NOT NULL,
    `recipe_id` VARCHAR(36) NOT NULL,
    `data_json` MEDIUMTEXT NOT NULL,             -- the recipe as it was sent, with its tags by name
    `created_at` DATETIME NOT NULL,
    INDEX `idx_recipes_inbox_recipient` (`recipient_id`),
    INDEX `idx_recipes_inbox_sender` (`sender_id`),
    CONSTRAINT `fk_recipes_inbox_sender` FOREIGN KEY (`sender_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `fk_recipes_inbox_recipient` FOREIGN KEY (`recipient_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Who a cookbook is shared with.
CREATE TABLE IF NOT EXISTS `recipes_cookbook_members` (
    `owner_id` INT UNSIGNED NOT NULL,
    `cookbook_id` VARCHAR(36) NOT NULL,
    `member_id` INT UNSIGNED NOT NULL,
    `role` VARCHAR(12) NOT NULL,                 -- viewer or contributor
    `status` VARCHAR(10) NOT NULL,               -- pending or accepted
    `created_at` DATETIME NOT NULL,
    PRIMARY KEY (`owner_id`, `cookbook_id`, `member_id`),
    INDEX `idx_recipes_members_member` (`member_id`),
    CONSTRAINT `fk_recipes_members_owner` FOREIGN KEY (`owner_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `fk_recipes_members_member` FOREIGN KEY (`member_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Recipes that members added to a shared cookbook. The recipe stays the contributor's.
CREATE TABLE IF NOT EXISTS `recipes_cookbook_items` (
    `owner_id` INT UNSIGNED NOT NULL,
    `cookbook_id` VARCHAR(36) NOT NULL,
    `contributor_id` INT UNSIGNED NOT NULL,
    `recipe_id` VARCHAR(36) NOT NULL,
    PRIMARY KEY (`owner_id`, `cookbook_id`, `contributor_id`, `recipe_id`),
    CONSTRAINT `fk_recipes_items_contributor` FOREIGN KEY (`contributor_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Movies: details looked up in TMDB, shared by all profiles and dropped after 150 days (api/movies-tmdb-lib.php creates
-- both tables too).
CREATE TABLE IF NOT EXISTS `movies_tmdb_cache` (
    `tmdb_id` INT UNSIGNED NOT NULL PRIMARY KEY,
    `data_json` TEXT NOT NULL,
    `fetched_at` INT UNSIGNED NOT NULL           -- Unix time
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- TMDB requests in the last hour, for the rate limit.
CREATE TABLE IF NOT EXISTS `movies_fetch_log` (
    `user_id` INT UNSIGNED NOT NULL,
    `fetched_at` INT UNSIGNED NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Movies: each profile's own records, one row per record, the later updated_at wins. change_seq is a per-user counter
-- used as the pull cursor.
CREATE TABLE IF NOT EXISTS `movies_sync_state` (
    `user_id` INT UNSIGNED NOT NULL PRIMARY KEY,
    `last_seq` BIGINT UNSIGNED NOT NULL DEFAULT 0,
    CONSTRAINT `fk_movies_sync_state_user` FOREIGN KEY (`user_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `movies_records` (
    `user_id` INT UNSIGNED NOT NULL,
    `store` VARCHAR(16) NOT NULL,                -- movies, lists, settings
    `record_id` VARCHAR(36) NOT NULL,
    `data_json` MEDIUMTEXT NOT NULL,             -- the full client record
    `client_updated_at` CHAR(24) NOT NULL,       -- fixed-format ISO UTC (compares as text)
    `deleted` TINYINT(1) NOT NULL DEFAULT 0,
    `change_seq` BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (`user_id`, `store`, `record_id`),
    INDEX `idx_movies_records_seq` (`user_id`, `change_seq`),
    CONSTRAINT `fk_movies_records_user` FOREIGN KEY (`user_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Movies sent to another user, waiting to be added or turned down (api/movies-social-lib.php).
CREATE TABLE IF NOT EXISTS `movies_inbox` (
    `sender_id` INT UNSIGNED NOT NULL,
    `recipient_id` INT UNSIGNED NOT NULL,
    `movie_id` VARCHAR(36) NOT NULL,             -- the sender's record
    `data_json` MEDIUMTEXT NOT NULL,             -- the movie as it was sent
    `created_at` DATETIME NOT NULL,
    PRIMARY KEY (`recipient_id`, `sender_id`, `movie_id`),
    INDEX `idx_movies_inbox_sender` (`sender_id`),
    CONSTRAINT `fk_movies_inbox_sender` FOREIGN KEY (`sender_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `fk_movies_inbox_recipient` FOREIGN KEY (`recipient_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Who a movie list is shared with (view only).
CREATE TABLE IF NOT EXISTS `movies_list_members` (
    `owner_id` INT UNSIGNED NOT NULL,
    `list_id` VARCHAR(36) NOT NULL,
    `member_id` INT UNSIGNED NOT NULL,
    `status` VARCHAR(10) NOT NULL,               -- pending or accepted
    `include_notes` TINYINT(1) NOT NULL DEFAULT 0,
    `created_at` DATETIME NOT NULL,
    PRIMARY KEY (`owner_id`, `list_id`, `member_id`),
    INDEX `idx_movies_members_member` (`member_id`),
    CONSTRAINT `fk_movies_members_owner` FOREIGN KEY (`owner_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `fk_movies_members_member` FOREIGN KEY (`member_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Read-only web links to one movie list (api/movies-public.php). Turning a link off keeps the row.
CREATE TABLE IF NOT EXISTS `movies_links` (
    `token` CHAR(32) NOT NULL PRIMARY KEY,       -- 128 random bits
    `user_id` INT UNSIGNED NOT NULL,
    `list_id` VARCHAR(36) NOT NULL,
    `include_notes` TINYINT(1) NOT NULL DEFAULT 0,
    `created_at` DATETIME NOT NULL,
    `revoked` TINYINT(1) NOT NULL DEFAULT 0,
    INDEX `idx_movies_links_list` (`user_id`, `list_id`),
    CONSTRAINT `fk_movies_links_user` FOREIGN KEY (`user_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

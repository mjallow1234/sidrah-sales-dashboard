CREATE TABLE IF NOT EXISTS user_vendor_activity_preferences (
  user_id VARCHAR(32) NOT NULL,
  mode ENUM('stock','payment','overall') NOT NULL DEFAULT 'overall',
  threshold_days INT UNSIGNED NOT NULL DEFAULT 14,
  include_free_stock BOOLEAN NOT NULL DEFAULT FALSE,
  include_incoming_transfers BOOLEAN NOT NULL DEFAULT FALSE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id),
  CONSTRAINT fk_user_vendor_activity_preferences_user FOREIGN KEY (user_id) REFERENCES app_users(user_id) ON UPDATE CASCADE ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

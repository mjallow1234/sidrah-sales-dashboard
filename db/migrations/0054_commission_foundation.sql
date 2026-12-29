-- Upgrade 8C: neutral obligation, commission-rate and activation foundation.
-- Additive only. No existing operational workflow writes these tables.

CREATE TABLE product_obligations (
  obligation_id CHAR(36) NOT NULL,
  source_operation_id VARCHAR(128) NOT NULL,
  source_type ENUM('visit','supply','opening','adjustment') NOT NULL,
  source_visit_id VARCHAR(32) NULL,
  source_reference VARCHAR(255) NULL,
  vendor_id VARCHAR(32) NOT NULL,
  product_id VARCHAR(32) NOT NULL,
  supplied_quantity INT UNSIGNED NOT NULL,
  chargeable_quantity INT UNSIGNED NOT NULL,
  free_quantity INT UNSIGNED NOT NULL,
  original_unit_price DECIMAL(18,2) NOT NULL,
  original_chargeable_value DECIMAL(18,2) NOT NULL,
  supplied_at DATETIME(6) NOT NULL,
  accountable_agent_user_id VARCHAR(32) NULL,
  rate_snapshot_id CHAR(36) NULL,
  is_historical BOOLEAN NOT NULL DEFAULT FALSE,
  created_by VARCHAR(32) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (obligation_id),
  UNIQUE KEY ux_product_obligation_source_operation (source_operation_id),
  KEY idx_product_obligation_vendor_product (vendor_id, product_id, supplied_at, obligation_id),
  KEY idx_product_obligation_source_visit (source_visit_id),
  KEY idx_product_obligation_agent (accountable_agent_user_id, supplied_at),
  CONSTRAINT fk_product_obligation_visit FOREIGN KEY (source_visit_id) REFERENCES visit_logs (visit_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_obligation_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (vendor_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_obligation_product FOREIGN KEY (product_id) REFERENCES products (product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_obligation_agent FOREIGN KEY (accountable_agent_user_id) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_obligation_creator FOREIGN KEY (created_by) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE SET NULL,
  CONSTRAINT chk_product_obligation_quantities CHECK (
    supplied_quantity = chargeable_quantity + free_quantity
    AND supplied_quantity >= 0
    AND chargeable_quantity >= 0
    AND free_quantity >= 0
  ),
  CONSTRAINT chk_product_obligation_values CHECK (
    original_unit_price >= 0
    AND original_chargeable_value >= 0
    AND original_chargeable_value = original_unit_price * chargeable_quantity
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE product_commission_rates (
  rate_id CHAR(36) NOT NULL,
  product_id VARCHAR(32) NOT NULL,
  commission_amount DECIMAL(18,2) NOT NULL,
  effective_from DATETIME(6) NOT NULL,
  effective_to DATETIME(6) NULL,
  status ENUM('draft','published','retired') NOT NULL DEFAULT 'draft',
  configured_by VARCHAR(32) NOT NULL,
  configuration_reason VARCHAR(500) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (rate_id),
  KEY idx_product_commission_rate_lookup (product_id, status, effective_from, effective_to),
  KEY idx_product_commission_rate_actor (configured_by, created_at),
  CONSTRAINT fk_product_commission_rate_product FOREIGN KEY (product_id) REFERENCES products (product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_commission_rate_actor FOREIGN KEY (configured_by) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_product_commission_rate_amount CHECK (commission_amount >= 0),
  CONSTRAINT chk_product_commission_rate_window CHECK (effective_to IS NULL OR effective_to > effective_from),
  CONSTRAINT chk_product_commission_rate_reason CHECK (CHAR_LENGTH(TRIM(configuration_reason)) >= 3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE agent_product_commission_overrides (
  override_id CHAR(36) NOT NULL,
  agent_user_id VARCHAR(32) NOT NULL,
  product_id VARCHAR(32) NOT NULL,
  commission_amount DECIMAL(18,2) NOT NULL,
  effective_from DATETIME(6) NOT NULL,
  effective_to DATETIME(6) NULL,
  status ENUM('draft','published','retired') NOT NULL DEFAULT 'draft',
  configured_by VARCHAR(32) NOT NULL,
  configuration_reason VARCHAR(500) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (override_id),
  KEY idx_agent_product_override_lookup (agent_user_id, product_id, status, effective_from, effective_to),
  KEY idx_agent_product_override_product (product_id, status, effective_from),
  CONSTRAINT fk_agent_product_override_agent FOREIGN KEY (agent_user_id) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_agent_product_override_product FOREIGN KEY (product_id) REFERENCES products (product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_agent_product_override_actor FOREIGN KEY (configured_by) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_agent_product_override_amount CHECK (commission_amount >= 0),
  CONSTRAINT chk_agent_product_override_window CHECK (effective_to IS NULL OR effective_to > effective_from),
  CONSTRAINT chk_agent_product_override_reason CHECK (CHAR_LENGTH(TRIM(configuration_reason)) >= 3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE commission_rate_snapshots (
  snapshot_id CHAR(36) NOT NULL,
  obligation_id CHAR(36) NULL,
  product_id VARCHAR(32) NOT NULL,
  accountable_agent_user_id VARCHAR(32) NULL,
  resolved_amount DECIMAL(18,2) NULL,
  rate_source ENUM('product_default','agent_override','undefined') NOT NULL,
  rate_status ENUM('configured','undefined','ownership_unresolved') NOT NULL,
  product_rate_id CHAR(36) NULL,
  override_id CHAR(36) NULL,
  applicable_at DATETIME(6) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (snapshot_id),
  UNIQUE KEY ux_commission_rate_snapshot_obligation (obligation_id),
  KEY idx_commission_rate_snapshot_product (product_id, applicable_at),
  CONSTRAINT fk_commission_rate_snapshot_obligation FOREIGN KEY (obligation_id) REFERENCES product_obligations (obligation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_rate_snapshot_product FOREIGN KEY (product_id) REFERENCES products (product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_rate_snapshot_agent FOREIGN KEY (accountable_agent_user_id) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_rate_snapshot_rate FOREIGN KEY (product_rate_id) REFERENCES product_commission_rates (rate_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_rate_snapshot_override FOREIGN KEY (override_id) REFERENCES agent_product_commission_overrides (override_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_commission_rate_snapshot_amount CHECK (resolved_amount IS NULL OR resolved_amount >= 0),
  CONSTRAINT chk_commission_rate_snapshot_source CHECK (
    (rate_source = 'product_default' AND product_rate_id IS NOT NULL AND override_id IS NULL AND rate_status = 'configured')
    OR (rate_source = 'agent_override' AND override_id IS NOT NULL AND product_rate_id IS NULL AND rate_status = 'configured')
    OR (rate_source = 'undefined' AND product_rate_id IS NULL AND override_id IS NULL AND resolved_amount IS NULL AND rate_status IN ('undefined','ownership_unresolved'))
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE product_obligations
  ADD CONSTRAINT fk_product_obligation_rate_snapshot FOREIGN KEY (rate_snapshot_id) REFERENCES commission_rate_snapshots (snapshot_id) ON UPDATE RESTRICT ON DELETE RESTRICT;

CREATE TABLE commission_activation_states (
  system_id ENUM('product_tracking','commission_management') NOT NULL,
  current_mode ENUM('DISABLED','PREPARATION','CAPTURING','SUSPENDED','INACTIVE','ACTIVE') NOT NULL,
  state_version BIGINT UNSIGNED NOT NULL DEFAULT 1,
  activated_at DATETIME(6) NULL,
  suspended_at DATETIME(6) NULL,
  last_actor VARCHAR(32) NULL,
  last_operation_id VARCHAR(128) NULL,
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (system_id),
  CONSTRAINT fk_commission_activation_actor FOREIGN KEY (last_actor) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE SET NULL,
  CONSTRAINT chk_commission_activation_mode CHECK (
    (system_id = 'product_tracking' AND current_mode IN ('DISABLED','PREPARATION','CAPTURING','SUSPENDED'))
    OR (system_id = 'commission_management' AND current_mode IN ('INACTIVE','PREPARATION','ACTIVE','SUSPENDED'))
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO commission_activation_states (system_id, current_mode)
VALUES ('product_tracking', 'DISABLED'), ('commission_management', 'INACTIVE')
ON DUPLICATE KEY UPDATE system_id = system_id;

CREATE TABLE commission_activation_transitions (
  transition_id CHAR(36) NOT NULL,
  system_id ENUM('product_tracking','commission_management') NOT NULL,
  previous_mode VARCHAR(32) NOT NULL,
  new_mode VARCHAR(32) NOT NULL,
  state_version BIGINT UNSIGNED NOT NULL,
  operation_id VARCHAR(128) NOT NULL,
  actor_user_id VARCHAR(32) NOT NULL,
  transition_reason VARCHAR(500) NOT NULL,
  readiness_fingerprint CHAR(64) NULL,
  occurred_at DATETIME(6) NOT NULL,
  PRIMARY KEY (transition_id),
  UNIQUE KEY ux_commission_activation_transition_operation (operation_id),
  KEY idx_commission_activation_transition_system_time (system_id, occurred_at),
  CONSTRAINT fk_commission_activation_transition_actor FOREIGN KEY (actor_user_id) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Upgrade 8I: administrator-reviewed historical commission opening preparation.
-- Preparation is append-only; approval never fabricates or overwrites vendor accounting.
CREATE TABLE commission_opening_batches (
  batch_id CHAR(36) NOT NULL,
  operation_id VARCHAR(160) NOT NULL,
  status ENUM('draft','approved','reversed') NOT NULL DEFAULT 'draft',
  activation_boundary DATETIME(6) NOT NULL,
  source_fingerprint CHAR(64) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  approved_by VARCHAR(32) NULL,
  approved_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (batch_id),
  UNIQUE KEY ux_commission_opening_batch_operation (operation_id),
  KEY idx_commission_opening_batch_status (status, created_at),
  CONSTRAINT fk_commission_opening_batch_creator FOREIGN KEY (created_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_opening_batch_approver FOREIGN KEY (approved_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE commission_opening_items (
  item_id CHAR(36) NOT NULL,
  batch_id CHAR(36) NOT NULL,
  vendor_id VARCHAR(32) NOT NULL,
  product_id VARCHAR(32) NOT NULL,
  supplied_quantity INT UNSIGNED NOT NULL,
  original_unit_price DECIMAL(18,2) NOT NULL,
  recovered_value DECIMAL(18,2) NOT NULL DEFAULT 0,
  remaining_recoverable_value DECIMAL(18,2) NOT NULL,
  accountable_agent_user_id VARCHAR(32) NULL,
  commission_rate DECIMAL(18,2) NULL,
  rate_status ENUM('configured','undefined','ownership_unresolved') NOT NULL,
  source_reference VARCHAR(255) NULL,
  data_quality_status ENUM('verified','excluded','needs_review') NOT NULL,
  exclusion_reason VARCHAR(500) NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (item_id),
  UNIQUE KEY ux_commission_opening_item_batch_source (batch_id, vendor_id, product_id, source_reference),
  KEY idx_commission_opening_item_batch (batch_id, data_quality_status),
  KEY idx_commission_opening_item_vendor_product (vendor_id, product_id),
  CONSTRAINT fk_commission_opening_item_batch FOREIGN KEY (batch_id) REFERENCES commission_opening_batches(batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_opening_item_vendor FOREIGN KEY (vendor_id) REFERENCES vendors(vendor_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_opening_item_product FOREIGN KEY (product_id) REFERENCES products(product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_opening_item_agent FOREIGN KEY (accountable_agent_user_id) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_opening_item_creator FOREIGN KEY (created_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_commission_opening_item_values CHECK (original_unit_price >= 0 AND recovered_value >= 0 AND remaining_recoverable_value >= 0),
  CONSTRAINT chk_commission_opening_item_quality CHECK (data_quality_status <> 'excluded' OR exclusion_reason IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE commission_opening_events (
  event_id CHAR(36) NOT NULL,
  operation_id VARCHAR(160) NOT NULL,
  batch_id CHAR(36) NOT NULL,
  event_type ENUM('approved','reversed') NOT NULL,
  reason VARCHAR(500) NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (event_id),
  UNIQUE KEY ux_commission_opening_event_operation (operation_id),
  KEY idx_commission_opening_event_batch (batch_id, created_at),
  CONSTRAINT fk_commission_opening_event_batch FOREIGN KEY (batch_id) REFERENCES commission_opening_batches(batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_opening_event_creator FOREIGN KEY (created_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TRIGGER trg_commission_opening_batch_no_update BEFORE UPDATE ON commission_opening_batches
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission opening batches are append-only';
CREATE TRIGGER trg_commission_opening_batch_no_delete BEFORE DELETE ON commission_opening_batches
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission opening batches are append-only';
CREATE TRIGGER trg_commission_opening_item_no_update BEFORE UPDATE ON commission_opening_items
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission opening items are append-only';
CREATE TRIGGER trg_commission_opening_item_no_delete BEFORE DELETE ON commission_opening_items
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission opening items are append-only';
CREATE TRIGGER trg_commission_opening_event_no_update BEFORE UPDATE ON commission_opening_events
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission opening events are append-only';
CREATE TRIGGER trg_commission_opening_event_no_delete BEFORE DELETE ON commission_opening_events
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission opening events are append-only';

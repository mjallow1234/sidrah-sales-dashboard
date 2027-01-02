-- Upgrade 10: append-only physical inventory and historical movement corrections.
-- These ledgers never create sales, payments, obligations, accountability, or commission.
CREATE TABLE IF NOT EXISTS inventory_reconciliation_adjustments (
  adjustment_id CHAR(36) NOT NULL,
  adjustment_reference VARCHAR(64) NOT NULL,
  scope ENUM('vendor','company') NOT NULL,
  vendor_id VARCHAR(32) NULL,
  product_id VARCHAR(32) NOT NULL,
  original_quantity DECIMAL(18,3) NOT NULL,
  corrected_quantity DECIMAL(18,3) NOT NULL,
  quantity_difference DECIMAL(18,3) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  correction_type ENUM('correction','reversal') NOT NULL DEFAULT 'correction',
  reversal_of_id CHAR(36) NULL,
  operation_id VARCHAR(128) NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  related_effects JSON NULL,
  PRIMARY KEY (adjustment_id),
  UNIQUE KEY ux_inventory_reconciliation_reference (adjustment_reference),
  UNIQUE KEY ux_inventory_reconciliation_operation (operation_id),
  UNIQUE KEY ux_inventory_reconciliation_reversal (reversal_of_id),
  KEY idx_inventory_reconciliation_vendor_product (vendor_id, product_id, created_at),
  CONSTRAINT fk_inventory_reconciliation_vendor FOREIGN KEY (vendor_id) REFERENCES vendors(vendor_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_inventory_reconciliation_product FOREIGN KEY (product_id) REFERENCES products(product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_inventory_reconciliation_creator FOREIGN KEY (created_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_inventory_reconciliation_reversal FOREIGN KEY (reversal_of_id) REFERENCES inventory_reconciliation_adjustments(adjustment_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_inventory_reconciliation_reason CHECK (CHAR_LENGTH(TRIM(reason)) >= 3),
  CONSTRAINT chk_inventory_reconciliation_scope CHECK ((scope='vendor' AND vendor_id IS NOT NULL) OR scope='company'),
  CONSTRAINT chk_inventory_reconciliation_quantity CHECK (original_quantity >= 0 AND corrected_quantity >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS historical_stock_movement_corrections (
  correction_id CHAR(36) NOT NULL,
  correction_reference VARCHAR(64) NOT NULL,
  original_movement_id VARCHAR(32) NOT NULL,
  operation_id VARCHAR(128) NOT NULL,
  vendor_id VARCHAR(32) NOT NULL,
  product_id VARCHAR(32) NOT NULL,
  original_quantity DECIMAL(18,3) NOT NULL,
  current_effective_quantity DECIMAL(18,3) NOT NULL,
  corrected_quantity DECIMAL(18,3) NOT NULL,
  original_unit_value DECIMAL(18,2) NOT NULL,
  quantity_difference DECIMAL(18,3) NOT NULL,
  financial_difference DECIMAL(20,2) NOT NULL,
  current_vendor_balance DECIMAL(20,2) NULL,
  expected_vendor_balance DECIMAL(20,2) NULL,
  reason VARCHAR(500) NOT NULL,
  correction_type ENUM('correction','reversal') NOT NULL DEFAULT 'correction',
  reversal_of_id CHAR(36) NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  related_effects JSON NULL,
  PRIMARY KEY (correction_id),
  UNIQUE KEY ux_stock_correction_reference (correction_reference),
  UNIQUE KEY ux_stock_correction_operation (operation_id),
  UNIQUE KEY ux_stock_correction_reversal (reversal_of_id),
  KEY idx_stock_correction_movement (original_movement_id, created_at),
  KEY idx_stock_correction_vendor_product (vendor_id, product_id, created_at),
  CONSTRAINT fk_stock_correction_vendor FOREIGN KEY (vendor_id) REFERENCES vendors(vendor_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_stock_correction_product FOREIGN KEY (product_id) REFERENCES products(product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_stock_correction_creator FOREIGN KEY (created_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_stock_correction_reversal FOREIGN KEY (reversal_of_id) REFERENCES historical_stock_movement_corrections(correction_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_stock_correction_reason CHECK (CHAR_LENGTH(TRIM(reason)) >= 3),
  CONSTRAINT chk_stock_correction_quantity CHECK (original_quantity >= 0 AND current_effective_quantity >= 0 AND corrected_quantity >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DELIMITER $$
CREATE TRIGGER IF NOT EXISTS trg_inventory_reconciliation_no_update BEFORE UPDATE ON inventory_reconciliation_adjustments
FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Inventory reconciliation adjustments are append-only'; END$$
CREATE TRIGGER IF NOT EXISTS trg_inventory_reconciliation_no_delete BEFORE DELETE ON inventory_reconciliation_adjustments
FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Inventory reconciliation adjustments are append-only'; END$$
CREATE TRIGGER IF NOT EXISTS trg_stock_correction_no_update BEFORE UPDATE ON historical_stock_movement_corrections
FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Historical stock movement corrections are append-only'; END$$
CREATE TRIGGER IF NOT EXISTS trg_stock_correction_no_delete BEFORE DELETE ON historical_stock_movement_corrections
FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Historical stock movement corrections are append-only'; END$$
DELIMITER ;

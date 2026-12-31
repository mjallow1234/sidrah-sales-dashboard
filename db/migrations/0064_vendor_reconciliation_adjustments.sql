-- Upgrade 9: append-only administrative vendor reconciliation ledger.
-- These records are historical corrections, not sales, supplies, collections or stock movements.
CREATE TABLE vendor_reconciliation_adjustments (
  adjustment_id CHAR(36) NOT NULL,
  adjustment_reference VARCHAR(64) NOT NULL,
  batch_reference VARCHAR(64) NULL,
  vendor_id VARCHAR(32) NOT NULL,
  product_id VARCHAR(32) NULL,
  scope ENUM('vendor','product') NOT NULL,
  field_name VARCHAR(64) NOT NULL,
  correction_type ENUM('correction','reversal') NOT NULL DEFAULT 'correction',
  original_value DECIMAL(20,2) NOT NULL,
  corrected_value DECIMAL(20,2) NOT NULL,
  adjustment_difference DECIMAL(20,2) NOT NULL,
  apply_vendor_balance BOOLEAN NOT NULL DEFAULT FALSE,
  reason VARCHAR(500) NOT NULL,
  related_effects JSON NULL,
  reversal_of_id CHAR(36) NULL,
  status ENUM('applied') NOT NULL DEFAULT 'applied',
  operation_id VARCHAR(128) NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (adjustment_id),
  UNIQUE KEY ux_vendor_reconciliation_reference (adjustment_reference),
  UNIQUE KEY ux_vendor_reconciliation_operation (operation_id),
  UNIQUE KEY ux_vendor_reconciliation_reversal (reversal_of_id),
  KEY idx_vendor_reconciliation_vendor (vendor_id, created_at, adjustment_id),
  KEY idx_vendor_reconciliation_product (product_id, created_at, adjustment_id),
  KEY idx_vendor_reconciliation_field (field_name, created_at),
  CONSTRAINT fk_vendor_reconciliation_vendor FOREIGN KEY (vendor_id) REFERENCES vendors(vendor_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_vendor_reconciliation_product FOREIGN KEY (product_id) REFERENCES products(product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_vendor_reconciliation_reversal FOREIGN KEY (reversal_of_id) REFERENCES vendor_reconciliation_adjustments(adjustment_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_vendor_reconciliation_creator FOREIGN KEY (created_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_vendor_reconciliation_reason CHECK (CHAR_LENGTH(TRIM(reason)) >= 3),
  CONSTRAINT chk_vendor_reconciliation_scope CHECK ((scope='vendor' AND product_id IS NULL) OR (scope='product' AND product_id IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DELIMITER $$
CREATE TRIGGER trg_vendor_reconciliation_no_update BEFORE UPDATE ON vendor_reconciliation_adjustments
FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Vendor reconciliation adjustments are append-only'; END$$
CREATE TRIGGER trg_vendor_reconciliation_no_delete BEFORE DELETE ON vendor_reconciliation_adjustments
FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Vendor reconciliation adjustments are append-only'; END$$
DELIMITER ;

-- Upgrade 8F/8G: append-only commission earnings ledger.
-- Commission remains INACTIVE until an administrator explicitly activates it.
CREATE TABLE commission_entries (
  entry_id CHAR(36) NOT NULL,
  operation_id VARCHAR(160) NOT NULL,
  entry_type ENUM('earned','reversal','adjustment') NOT NULL,
  status ENUM('eligible','approved','paid','reversed') NOT NULL DEFAULT 'eligible',
  obligation_id CHAR(36) NULL,
  product_id VARCHAR(32) NOT NULL,
  agent_user_id VARCHAR(32) NULL,
  payment_id CHAR(36) NULL,
  quantity INT UNSIGNED NOT NULL DEFAULT 0,
  commission_rate DECIMAL(18,2) NULL,
  amount DECIMAL(18,2) NOT NULL,
  related_entry_id CHAR(36) NULL,
  reason VARCHAR(500) NULL,
  created_by VARCHAR(32) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (entry_id),
  UNIQUE KEY ux_commission_entry_operation (operation_id),
  KEY idx_commission_entry_agent_time (agent_user_id, created_at),
  KEY idx_commission_entry_product_time (product_id, created_at),
  KEY idx_commission_entry_obligation (obligation_id),
  CONSTRAINT fk_commission_entry_obligation FOREIGN KEY (obligation_id) REFERENCES product_obligations (obligation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_entry_product FOREIGN KEY (product_id) REFERENCES products (product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_entry_agent FOREIGN KEY (agent_user_id) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_entry_payment FOREIGN KEY (payment_id) REFERENCES product_payment_sources (payment_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_entry_related FOREIGN KEY (related_entry_id) REFERENCES commission_entries (entry_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_entry_creator FOREIGN KEY (created_by) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE SET NULL,
  CONSTRAINT chk_commission_entry_amount CHECK (amount >= 0),
  CONSTRAINT chk_commission_entry_rate CHECK (commission_rate IS NULL OR commission_rate >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TRIGGER trg_commission_entries_no_update BEFORE UPDATE ON commission_entries
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission entries are append-only';
CREATE TRIGGER trg_commission_entries_no_delete BEFORE DELETE ON commission_entries
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission entries are append-only';

CREATE TABLE IF NOT EXISTS product_obligation_accountability_transfers (
  transfer_id CHAR(36) NOT NULL,
  operation_id VARCHAR(128) NOT NULL,
  obligation_id CHAR(36) NOT NULL,
  from_agent_user_id VARCHAR(32) NULL,
  to_agent_user_id VARCHAR(32) NOT NULL,
  value_amount DECIMAL(18,2) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (transfer_id),
  UNIQUE KEY ux_product_obligation_transfer_operation (operation_id),
  KEY idx_product_obligation_transfer_obligation (obligation_id, created_at),
  CONSTRAINT fk_product_obligation_transfer_obligation FOREIGN KEY (obligation_id) REFERENCES product_obligations (obligation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_obligation_transfer_from_agent FOREIGN KEY (from_agent_user_id) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_obligation_transfer_to_agent FOREIGN KEY (to_agent_user_id) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_obligation_transfer_creator FOREIGN KEY (created_by) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_product_obligation_transfer_value CHECK (value_amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TRIGGER trg_product_obligation_transfer_no_update BEFORE UPDATE ON product_obligation_accountability_transfers
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Product obligation accountability transfers are immutable';

CREATE TRIGGER trg_product_obligation_transfer_no_delete BEFORE DELETE ON product_obligation_accountability_transfers
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Product obligation accountability transfers are immutable';

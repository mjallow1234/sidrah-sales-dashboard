-- Reversible, append-only corrections for administrator stock retrievals.
ALTER TABLE product_obligation_events
  MODIFY COLUMN event_type ENUM('retrieval','retrieval_reversal','transfer_out','transfer_in','adjustment','reversal') NOT NULL;

CREATE TABLE admin_stock_retrieval_reversals (
  reversal_id VARCHAR(32) NOT NULL,
  original_admin_stock_movement_id VARCHAR(32) NOT NULL,
  reversal_operation_id VARCHAR(128) NOT NULL,
  admin_id VARCHAR(32) NOT NULL,
  reason TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (reversal_id),
  UNIQUE KEY ux_retrieval_reversal_original (original_admin_stock_movement_id),
  UNIQUE KEY ux_retrieval_reversal_operation (reversal_operation_id),
  CONSTRAINT fk_retrieval_reversal_movement FOREIGN KEY (original_admin_stock_movement_id) REFERENCES admin_stock_movements (admin_stock_movement_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_retrieval_reversal_admin FOREIGN KEY (admin_id) REFERENCES app_users (user_id) ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_product_obligation_events_retrieval_reversal
  ON product_obligation_events (event_type, operation_id);

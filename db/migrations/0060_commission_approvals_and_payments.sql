-- Upgrade 8H: append-only commission approval and payment controls.
-- Commission remains inactive until an administrator explicitly activates it.
CREATE TABLE commission_entry_state_events (
  event_id CHAR(36) NOT NULL,
  operation_id VARCHAR(160) NOT NULL,
  entry_id CHAR(36) NOT NULL,
  from_status ENUM('eligible','approved','paid','reversed') NOT NULL,
  to_status ENUM('eligible','approved','paid','reversed') NOT NULL,
  reason VARCHAR(500) NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (event_id),
  UNIQUE KEY ux_commission_entry_state_operation (operation_id),
  KEY idx_commission_entry_state_entry_time (entry_id, created_at, event_id),
  CONSTRAINT fk_commission_entry_state_entry FOREIGN KEY (entry_id) REFERENCES commission_entries(entry_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_entry_state_creator FOREIGN KEY (created_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE commission_payment_batches (
  payment_id CHAR(36) NOT NULL,
  operation_id VARCHAR(160) NOT NULL,
  payment_type ENUM('payment','reversal') NOT NULL DEFAULT 'payment',
  related_payment_id CHAR(36) NULL,
  agent_user_id VARCHAR(32) NOT NULL,
  amount DECIMAL(18,2) NOT NULL,
  payment_method VARCHAR(64) NOT NULL,
  payment_reference VARCHAR(255) NULL,
  paid_at DATETIME(6) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  authorized_by VARCHAR(32) NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (payment_id),
  UNIQUE KEY ux_commission_payment_operation (operation_id),
  KEY idx_commission_payment_agent_date (agent_user_id, paid_at, payment_id),
  CONSTRAINT fk_commission_payment_agent FOREIGN KEY (agent_user_id) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_payment_authorizer FOREIGN KEY (authorized_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_payment_creator FOREIGN KEY (created_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_payment_related FOREIGN KEY (related_payment_id) REFERENCES commission_payment_batches(payment_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_commission_payment_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE commission_payment_allocations (
  allocation_id CHAR(36) NOT NULL,
  operation_id VARCHAR(160) NOT NULL,
  payment_id CHAR(36) NOT NULL,
  entry_id CHAR(36) NOT NULL,
  entry_sign ENUM('positive','negative') NOT NULL,
  amount DECIMAL(18,2) NOT NULL,
  related_allocation_id CHAR(36) NULL,
  reason VARCHAR(500) NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (allocation_id),
  UNIQUE KEY ux_commission_payment_allocation_operation (operation_id),
  KEY idx_commission_payment_allocation_payment (payment_id, created_at, allocation_id),
  KEY idx_commission_payment_allocation_entry (entry_id, created_at, allocation_id),
  CONSTRAINT fk_commission_payment_allocation_payment FOREIGN KEY (payment_id) REFERENCES commission_payment_batches(payment_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_payment_allocation_entry FOREIGN KEY (entry_id) REFERENCES commission_entries(entry_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_payment_allocation_related FOREIGN KEY (related_allocation_id) REFERENCES commission_payment_allocations(allocation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_commission_payment_allocation_creator FOREIGN KEY (created_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_commission_payment_allocation_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TRIGGER trg_commission_entry_state_no_update BEFORE UPDATE ON commission_entry_state_events
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission state events are append-only';
CREATE TRIGGER trg_commission_entry_state_no_delete BEFORE DELETE ON commission_entry_state_events
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission state events are append-only';
CREATE TRIGGER trg_commission_payment_no_update BEFORE UPDATE ON commission_payment_batches
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission payment batches are append-only';
CREATE TRIGGER trg_commission_payment_no_delete BEFORE DELETE ON commission_payment_batches
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission payment batches are append-only';
CREATE TRIGGER trg_commission_payment_allocation_no_update BEFORE UPDATE ON commission_payment_allocations
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission payment allocations are append-only';
CREATE TRIGGER trg_commission_payment_allocation_no_delete BEFORE DELETE ON commission_payment_allocations
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission payment allocations are append-only';

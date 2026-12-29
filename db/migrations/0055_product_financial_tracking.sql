-- Upgrade 8D/8E: additive product financial tracking and accountability evidence.
-- Operational writes remain disabled until commission_activation_states.product_tracking
-- is explicitly moved to CAPTURING by an administrator.

CREATE TABLE product_payment_sources (
  payment_id CHAR(36) NOT NULL,
  source_operation_id VARCHAR(128) NOT NULL,
  source_visit_id VARCHAR(32) NULL,
  vendor_id VARCHAR(32) NOT NULL,
  selected_product_id VARCHAR(32) NULL,
  amount DECIMAL(18,2) NOT NULL,
  payment_method VARCHAR(64) NOT NULL,
  payment_reference VARCHAR(255) NULL,
  paid_at DATETIME(6) NOT NULL,
  accountable_agent_user_id VARCHAR(32) NULL,
  status ENUM('posted','reversed') NOT NULL DEFAULT 'posted',
  created_by VARCHAR(32) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (payment_id),
  UNIQUE KEY ux_product_payment_source_operation (source_operation_id),
  KEY idx_product_payment_vendor_date (vendor_id, paid_at, payment_id),
  KEY idx_product_payment_product (selected_product_id, paid_at),
  CONSTRAINT fk_product_payment_visit FOREIGN KEY (source_visit_id) REFERENCES visit_logs (visit_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_payment_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (vendor_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_payment_product FOREIGN KEY (selected_product_id) REFERENCES products (product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_payment_agent FOREIGN KEY (accountable_agent_user_id) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_payment_creator FOREIGN KEY (created_by) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE SET NULL,
  CONSTRAINT chk_product_payment_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE product_payment_allocation_entries (
  allocation_entry_id CHAR(36) NOT NULL,
  payment_id CHAR(36) NOT NULL,
  obligation_id CHAR(36) NULL,
  entry_type ENUM('allocation','reversal','correction') NOT NULL,
  entry_sign ENUM('positive','negative') NOT NULL,
  amount DECIMAL(18,2) NOT NULL,
  allocation_method ENUM('explicit','single_outstanding','fifo','excess','reallocation','reversal','correction') NOT NULL,
  accountable_agent_user_id VARCHAR(32) NULL,
  related_entry_id CHAR(36) NULL,
  operation_id VARCHAR(128) NOT NULL,
  reason VARCHAR(500) NULL,
  created_by VARCHAR(32) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (allocation_entry_id),
  UNIQUE KEY ux_product_payment_allocation_operation (operation_id),
  KEY idx_product_payment_allocation_payment (payment_id, created_at, allocation_entry_id),
  KEY idx_product_payment_allocation_obligation (obligation_id, created_at, allocation_entry_id),
  CONSTRAINT fk_product_payment_allocation_payment FOREIGN KEY (payment_id) REFERENCES product_payment_sources (payment_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_payment_allocation_obligation FOREIGN KEY (obligation_id) REFERENCES product_obligations (obligation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_payment_allocation_agent FOREIGN KEY (accountable_agent_user_id) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_payment_allocation_related FOREIGN KEY (related_entry_id) REFERENCES product_payment_allocation_entries (allocation_entry_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_payment_allocation_creator FOREIGN KEY (created_by) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE SET NULL,
  CONSTRAINT chk_product_payment_allocation_amount CHECK (amount > 0),
  CONSTRAINT chk_product_payment_allocation_sign CHECK ((entry_type = 'reversal' AND entry_sign = 'negative') OR (entry_type <> 'reversal'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE product_obligation_events (
  obligation_event_id CHAR(36) NOT NULL,
  operation_id VARCHAR(128) NOT NULL,
  event_type ENUM('retrieval','transfer_out','transfer_in','adjustment','reversal') NOT NULL,
  obligation_id CHAR(36) NOT NULL,
  from_vendor_id VARCHAR(32) NULL,
  to_vendor_id VARCHAR(32) NULL,
  quantity INT UNSIGNED NOT NULL,
  chargeable_value DECIMAL(18,2) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (obligation_event_id),
  UNIQUE KEY ux_product_obligation_event_operation (operation_id),
  KEY idx_product_obligation_event_obligation (obligation_id, created_at),
  CONSTRAINT fk_product_obligation_event_obligation FOREIGN KEY (obligation_id) REFERENCES product_obligations (obligation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_obligation_event_from_vendor FOREIGN KEY (from_vendor_id) REFERENCES vendors (vendor_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_obligation_event_to_vendor FOREIGN KEY (to_vendor_id) REFERENCES vendors (vendor_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_obligation_event_creator FOREIGN KEY (created_by) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_product_obligation_event_values CHECK (quantity > 0 AND chargeable_value >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE product_accountability_evidence (
  evidence_id CHAR(36) NOT NULL,
  operation_id VARCHAR(128) NOT NULL,
  payment_id CHAR(36) NOT NULL,
  amount DECIMAL(18,2) NOT NULL,
  evidence_method ENUM('cash_handover','company_bank','company_mobile_money','agent_onward_bank','agent_onward_mobile_money','cleared_cheque','administrative') NOT NULL,
  evidence_reference VARCHAR(255) NULL,
  status ENUM('pending','verified','reversed') NOT NULL DEFAULT 'pending',
  verified_by VARCHAR(32) NULL,
  verified_at DATETIME(6) NULL,
  reason VARCHAR(500) NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (evidence_id),
  UNIQUE KEY ux_product_accountability_evidence_operation (operation_id),
  KEY idx_product_accountability_evidence_payment (payment_id, status, created_at),
  CONSTRAINT fk_product_accountability_evidence_payment FOREIGN KEY (payment_id) REFERENCES product_payment_sources (payment_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_accountability_evidence_verifier FOREIGN KEY (verified_by) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_accountability_evidence_creator FOREIGN KEY (created_by) REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_product_accountability_evidence_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TRIGGER trg_product_payment_sources_no_update BEFORE UPDATE ON product_payment_sources
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'product payment sources are append-only';
CREATE TRIGGER trg_product_payment_sources_no_delete BEFORE DELETE ON product_payment_sources
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'product payment sources are append-only';
CREATE TRIGGER trg_product_payment_allocation_entries_no_update BEFORE UPDATE ON product_payment_allocation_entries
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'product payment allocations are append-only';
CREATE TRIGGER trg_product_payment_allocation_entries_no_delete BEFORE DELETE ON product_payment_allocation_entries
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'product payment allocations are append-only';
CREATE TRIGGER trg_product_obligation_events_no_update BEFORE UPDATE ON product_obligation_events
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'product obligation events are append-only';
CREATE TRIGGER trg_product_obligation_events_no_delete BEFORE DELETE ON product_obligation_events
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'product obligation events are append-only';
CREATE TRIGGER trg_product_accountability_evidence_no_update BEFORE UPDATE ON product_accountability_evidence
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'product accountability evidence is append-only';
CREATE TRIGGER trg_product_accountability_evidence_no_delete BEFORE DELETE ON product_accountability_evidence
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'product accountability evidence is append-only';

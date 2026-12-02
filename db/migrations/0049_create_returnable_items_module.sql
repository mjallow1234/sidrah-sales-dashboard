-- Generic, auditable returnable-items accounting.
-- Published scheme rules are immutable at the service layer. Effective windows
-- are managed while holding the parent scheme row lock.

CREATE TABLE returnable_schemes (
  scheme_id VARCHAR(32) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by VARCHAR(32) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by VARCHAR(32) NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (scheme_id),
  KEY idx_returnable_schemes_active (is_active),
  CONSTRAINT fk_returnable_schemes_created_by FOREIGN KEY (created_by) REFERENCES app_users (user_id) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT fk_returnable_schemes_updated_by FOREIGN KEY (updated_by) REFERENCES app_users (user_id) ON UPDATE CASCADE ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE returnable_scheme_versions (
  scheme_version_id VARCHAR(32) NOT NULL,
  scheme_id VARCHAR(32) NOT NULL,
  version_number INT UNSIGNED NOT NULL,
  scheme_name VARCHAR(160) NOT NULL,
  description TEXT NULL,
  issued_item_name VARCHAR(120) NOT NULL,
  returned_item_name VARCHAR(120) NOT NULL,
  issued_quantity_unit VARCHAR(48) NOT NULL,
  returned_quantity_unit VARCHAR(48) NOT NULL,
  quantity_precision TINYINT UNSIGNED NOT NULL DEFAULT 0,
  version_status ENUM('draft','published','retired') NOT NULL DEFAULT 'draft',
  effective_from DATETIME NULL,
  effective_to DATETIME NULL,
  created_by VARCHAR(32) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  published_by VARCHAR(32) NULL,
  published_at DATETIME NULL,
  PRIMARY KEY (scheme_version_id),
  UNIQUE KEY ux_returnable_scheme_version_number (scheme_id, version_number),
  KEY idx_returnable_scheme_version_effective (scheme_id, version_status, effective_from, effective_to),
  CONSTRAINT fk_returnable_scheme_version_scheme FOREIGN KEY (scheme_id) REFERENCES returnable_schemes (scheme_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_scheme_version_created_by FOREIGN KEY (created_by) REFERENCES app_users (user_id) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT fk_returnable_scheme_version_published_by FOREIGN KEY (published_by) REFERENCES app_users (user_id) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT chk_returnable_scheme_precision CHECK (quantity_precision <= 6),
  CONSTRAINT chk_returnable_scheme_effective_window CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to > effective_from)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE returnable_scheme_product_rules (
  rule_id VARCHAR(32) NOT NULL,
  scheme_version_id VARCHAR(32) NOT NULL,
  product_id VARCHAR(32) NOT NULL,
  obligation_numerator BIGINT UNSIGNED NOT NULL,
  product_quantity_denominator BIGINT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (rule_id),
  UNIQUE KEY ux_returnable_rule_version_product (scheme_version_id, product_id),
  KEY idx_returnable_rule_product (product_id, scheme_version_id),
  CONSTRAINT fk_returnable_rule_version FOREIGN KEY (scheme_version_id) REFERENCES returnable_scheme_versions (scheme_version_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_rule_product FOREIGN KEY (product_id) REFERENCES products (product_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_returnable_rule_numerator CHECK (obligation_numerator > 0),
  CONSTRAINT chk_returnable_rule_denominator CHECK (product_quantity_denominator > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE returnable_vendor_accounts (
  vendor_id VARCHAR(32) NOT NULL,
  scheme_id VARCHAR(32) NOT NULL,
  current_balance DECIMAL(18,6) NOT NULL DEFAULT 0.000000,
  last_transaction_at DATETIME NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (vendor_id, scheme_id),
  KEY idx_returnable_accounts_scheme_balance (scheme_id, current_balance, vendor_id),
  CONSTRAINT fk_returnable_account_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (vendor_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_account_scheme FOREIGN KEY (scheme_id) REFERENCES returnable_schemes (scheme_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_returnable_balance_nonnegative CHECK (current_balance >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Source IDs are stored in typed nullable columns (rather than one polymorphic
-- ID) so MySQL can enforce the Visit/Delivery foreign keys. source_event_key
-- is an application-generated, globally unique idempotency key.
CREATE TABLE returnable_source_events (
  source_event_id VARCHAR(32) NOT NULL,
  source_event_key VARCHAR(191) NOT NULL,
  source_type ENUM('visit','delivery_request','admin') NOT NULL,
  visit_id VARCHAR(32) NULL,
  delivery_id VARCHAR(32) NULL,
  payload_sha256 CHAR(64) NULL,
  processing_status ENUM('processed','review_required') NOT NULL DEFAULT 'processed',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at DATETIME NULL,
  PRIMARY KEY (source_event_id),
  UNIQUE KEY ux_returnable_source_event_key (source_event_key),
  KEY idx_returnable_source_visit (visit_id, source_type),
  KEY idx_returnable_source_delivery (delivery_id, source_type),
  CONSTRAINT fk_returnable_source_visit FOREIGN KEY (visit_id) REFERENCES visit_logs (visit_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_source_delivery FOREIGN KEY (delivery_id) REFERENCES deliveries (delivery_id) ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE returnable_ledger_transactions (
  transaction_id VARCHAR(32) NOT NULL,
  idempotency_key VARCHAR(191) NOT NULL,
  vendor_id VARCHAR(32) NOT NULL,
  scheme_id VARCHAR(32) NOT NULL,
  scheme_version_id VARCHAR(32) NULL,
  source_event_id VARCHAR(32) NULL,
  transaction_type ENUM('obligation','receipt','opening_balance','adjustment','correction','reversal','historical_obligation','historical_receipt') NOT NULL,
  source_visit_id VARCHAR(32) NULL,
  source_delivery_id VARCHAR(32) NULL,
  source_product_id VARCHAR(32) NULL,
  related_transaction_id VARCHAR(32) NULL,
  source_product_quantity DECIMAL(18,6) NULL,
  obligation_numerator BIGINT UNSIGNED NULL,
  product_quantity_denominator BIGINT UNSIGNED NULL,
  source_quantity DECIMAL(18,6) NOT NULL DEFAULT 0.000000,
  actual_received_quantity DECIMAL(18,6) NOT NULL DEFAULT 0.000000,
  applied_quantity DECIMAL(18,6) NOT NULL DEFAULT 0.000000,
  excess_quantity DECIMAL(18,6) NOT NULL DEFAULT 0.000000,
  quantity_delta DECIMAL(18,6) NOT NULL DEFAULT 0.000000,
  balance_before DECIMAL(18,6) NOT NULL DEFAULT 0.000000,
  balance_after DECIMAL(18,6) NOT NULL DEFAULT 0.000000,
  reason TEXT NULL,
  actor_user_id VARCHAR(32) NULL,
  occurred_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (transaction_id),
  UNIQUE KEY ux_returnable_ledger_idempotency (idempotency_key),
  KEY idx_returnable_ledger_vendor_scheme_time (vendor_id, scheme_id, occurred_at, transaction_id),
  KEY idx_returnable_ledger_scheme_time (scheme_id, occurred_at, transaction_id),
  KEY idx_returnable_ledger_source_visit (source_visit_id),
  KEY idx_returnable_ledger_source_delivery (source_delivery_id),
  KEY idx_returnable_ledger_source_event (source_event_id),
  KEY idx_returnable_ledger_related (related_transaction_id),
  CONSTRAINT fk_returnable_ledger_account FOREIGN KEY (vendor_id, scheme_id) REFERENCES returnable_vendor_accounts (vendor_id, scheme_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_ledger_version FOREIGN KEY (scheme_version_id) REFERENCES returnable_scheme_versions (scheme_version_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_ledger_source_event FOREIGN KEY (source_event_id) REFERENCES returnable_source_events (source_event_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_ledger_visit FOREIGN KEY (source_visit_id) REFERENCES visit_logs (visit_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_ledger_delivery FOREIGN KEY (source_delivery_id) REFERENCES deliveries (delivery_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_ledger_product FOREIGN KEY (source_product_id) REFERENCES products (product_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_ledger_related FOREIGN KEY (related_transaction_id) REFERENCES returnable_ledger_transactions (transaction_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_ledger_actor FOREIGN KEY (actor_user_id) REFERENCES app_users (user_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_returnable_actual_nonnegative CHECK (actual_received_quantity >= 0),
  CONSTRAINT chk_returnable_applied_nonnegative CHECK (applied_quantity >= 0),
  CONSTRAINT chk_returnable_excess_nonnegative CHECK (excess_quantity >= 0),
  CONSTRAINT chk_returnable_balance_before_nonnegative CHECK (balance_before >= 0),
  CONSTRAINT chk_returnable_balance_after_nonnegative CHECK (balance_after >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Records which positive ledger entries were consumed by returns/corrections.
-- This lets a later Visit reversal cancel only that source's still-open amount.
CREATE TABLE returnable_ledger_applications (
  application_id VARCHAR(32) NOT NULL,
  debit_transaction_id VARCHAR(32) NOT NULL,
  liability_transaction_id VARCHAR(32) NOT NULL,
  applied_quantity DECIMAL(18,6) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (application_id),
  UNIQUE KEY ux_returnable_application_pair (debit_transaction_id, liability_transaction_id),
  KEY idx_returnable_application_liability (liability_transaction_id),
  CONSTRAINT fk_returnable_application_debit FOREIGN KEY (debit_transaction_id) REFERENCES returnable_ledger_transactions (transaction_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_application_liability FOREIGN KEY (liability_transaction_id) REFERENCES returnable_ledger_transactions (transaction_id) ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE returnable_reconciliation_batches (
  batch_id VARCHAR(32) NOT NULL,
  scheme_id VARCHAR(32) NOT NULL,
  scheme_version_id VARCHAR(32) NULL,
  batch_status ENUM('preview','approved','rejected') NOT NULL DEFAULT 'preview',
  source_fingerprint CHAR(64) NOT NULL,
  source_record_count INT UNSIGNED NOT NULL DEFAULT 0,
  exception_count INT UNSIGNED NOT NULL DEFAULT 0,
  preview_reason TEXT NOT NULL,
  include_legacy_returns TINYINT(1) NOT NULL DEFAULT 0,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_by VARCHAR(32) NULL,
  reviewed_at DATETIME NULL,
  review_reason TEXT NULL,
  PRIMARY KEY (batch_id),
  KEY idx_returnable_reconciliation_scheme_status (scheme_id, batch_status, created_at),
  CONSTRAINT fk_returnable_reconciliation_scheme FOREIGN KEY (scheme_id) REFERENCES returnable_schemes (scheme_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_reconciliation_version FOREIGN KEY (scheme_version_id) REFERENCES returnable_scheme_versions (scheme_version_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_reconciliation_creator FOREIGN KEY (created_by) REFERENCES app_users (user_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_reconciliation_reviewer FOREIGN KEY (reviewed_by) REFERENCES app_users (user_id) ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE returnable_reconciliation_items (
  item_id VARCHAR(32) NOT NULL,
  batch_id VARCHAR(32) NOT NULL,
  source_type ENUM('visit','delivery_request','manual') NOT NULL,
  source_key VARCHAR(191) NOT NULL,
  vendor_id VARCHAR(32) NULL,
  visit_id VARCHAR(32) NULL,
  delivery_id VARCHAR(32) NULL,
  product_id VARCHAR(32) NULL,
  source_quantity DECIMAL(18,6) NOT NULL DEFAULT 0.000000,
  source_occurred_at DATETIME NULL,
  proposed_quantity DECIMAL(18,6) NOT NULL DEFAULT 0.000000,
  exception_code VARCHAR(64) NULL,
  exception_detail TEXT NULL,
  approved_transaction_id VARCHAR(32) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (item_id),
  UNIQUE KEY ux_returnable_reconciliation_source (batch_id, source_key),
  KEY idx_returnable_reconciliation_vendor (batch_id, vendor_id),
  KEY idx_returnable_reconciliation_exception (batch_id, exception_code),
  CONSTRAINT fk_returnable_reconciliation_item_batch FOREIGN KEY (batch_id) REFERENCES returnable_reconciliation_batches (batch_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_reconciliation_item_vendor FOREIGN KEY (vendor_id) REFERENCES vendors (vendor_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_reconciliation_item_visit FOREIGN KEY (visit_id) REFERENCES visit_logs (visit_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_reconciliation_item_delivery FOREIGN KEY (delivery_id) REFERENCES deliveries (delivery_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_reconciliation_item_product FOREIGN KEY (product_id) REFERENCES products (product_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_reconciliation_item_transaction FOREIGN KEY (approved_transaction_id) REFERENCES returnable_ledger_transactions (transaction_id) ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Register the module permissions in the shared permission catalog created by
-- migration 0040. Role ceilings remain authoritative; these rows allow the
-- existing audited per-user restriction UI to manage Returnables permissions.
INSERT IGNORE INTO access_permissions
  (permission_key, module, section, action, display_name, description, active, created_at, updated_at)
VALUES
  ('returnables.balances.view', 'returnables', 'balances', 'view', 'View returnable balances', 'View vendor returnable balances within the assigned role.', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('returnables.returns.record', 'returnables', 'returns', 'record', 'Record returnable receipts', 'Record permitted return quantities during Delivery Request completion.', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('returnables.history.view', 'returnables', 'history', 'view', 'View returnable history', 'View a vendor returnable ledger and audit history.', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('returnables.adjustments.manage', 'returnables', 'adjustments', 'manage', 'Manage returnable adjustments', 'Create audited compensating returnable ledger entries.', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('returnables.schemes.manage', 'returnables', 'schemes', 'manage', 'Manage returnable schemes', 'Create and publish versioned returnable schemes.', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('returnables.reconciliation.manage', 'returnables', 'reconciliation', 'manage', 'Manage returnable reconciliation', 'Review and approve historical returnable reconciliation.', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

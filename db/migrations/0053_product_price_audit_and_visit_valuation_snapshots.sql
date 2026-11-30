-- Preserve product price changes and approved one-time valuations for legacy
-- Visit rows whose original unit-price snapshot is missing.
-- Apply only after reviewing the migration and the separate valuation preview.

CREATE TABLE product_price_changes (
  price_change_id CHAR(36) NOT NULL,
  product_id VARCHAR(32) NOT NULL,
  previous_unit_price DECIMAL(18,2) NOT NULL,
  new_unit_price DECIMAL(18,2) NOT NULL,
  effective_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  changed_by VARCHAR(32) NOT NULL,
  change_reason VARCHAR(500) NOT NULL,
  PRIMARY KEY (price_change_id),
  KEY idx_product_price_changes_product_effective (product_id, effective_at),
  KEY idx_product_price_changes_actor_effective (changed_by, effective_at),
  CONSTRAINT fk_product_price_changes_product FOREIGN KEY (product_id)
    REFERENCES products (product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_product_price_changes_actor FOREIGN KEY (changed_by)
    REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_product_price_change_values CHECK (
    previous_unit_price >= 0 AND new_unit_price >= 0
    AND previous_unit_price <> new_unit_price AND CHAR_LENGTH(TRIM(change_reason)) >= 3
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A preview is persisted so an administrator can review the exact source set
-- before approval. It is immutable; approval is stored separately.
CREATE TABLE visit_price_valuation_batches (
  batch_id CHAR(36) NOT NULL,
  operation_id CHAR(36) NOT NULL,
  manifest_path VARCHAR(255) NOT NULL,
  manifest_sha256 CHAR(64) NOT NULL,
  source_fingerprint CHAR(64) NOT NULL,
  preview_items JSON NOT NULL,
  source_visit_count INT UNSIGNED NOT NULL,
  source_quantity BIGINT UNSIGNED NOT NULL,
  valued_visit_count INT UNSIGNED NOT NULL,
  valued_quantity BIGINT UNSIGNED NOT NULL,
  valued_total DECIMAL(18,2) NOT NULL,
  unavailable_visit_count INT UNSIGNED NOT NULL,
  unavailable_quantity BIGINT UNSIGNED NOT NULL,
  active_visit_count INT UNSIGNED NOT NULL,
  active_quantity BIGINT UNSIGNED NOT NULL,
  active_valued_visit_count INT UNSIGNED NOT NULL,
  active_valued_quantity BIGINT UNSIGNED NOT NULL,
  active_valued_total DECIMAL(18,2) NOT NULL,
  active_unavailable_visit_count INT UNSIGNED NOT NULL,
  active_unavailable_quantity BIGINT UNSIGNED NOT NULL,
  reversed_visit_count INT UNSIGNED NOT NULL,
  reversed_quantity BIGINT UNSIGNED NOT NULL,
  reversed_valued_visit_count INT UNSIGNED NOT NULL,
  reversed_valued_quantity BIGINT UNSIGNED NOT NULL,
  reversed_valued_total DECIMAL(18,2) NOT NULL,
  reversed_unavailable_visit_count INT UNSIGNED NOT NULL,
  reversed_unavailable_quantity BIGINT UNSIGNED NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (batch_id),
  UNIQUE KEY ux_visit_price_valuation_batch_operation (operation_id),
  UNIQUE KEY uq_visit_price_valuation_batch_operation_pair (batch_id, operation_id),
  UNIQUE KEY uq_visit_price_valuation_batch_fingerprint (batch_id, source_fingerprint),
  KEY idx_visit_price_valuation_batch_created (created_at),
  CONSTRAINT fk_visit_price_valuation_batch_creator FOREIGN KEY (created_by)
    REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT chk_visit_price_valuation_batch_counts CHECK (
    valued_visit_count + unavailable_visit_count = source_visit_count
    AND active_visit_count + reversed_visit_count = source_visit_count
    AND valued_quantity + unavailable_quantity = source_quantity
    AND active_quantity + reversed_quantity = source_quantity
    AND active_valued_visit_count + reversed_valued_visit_count = valued_visit_count
    AND active_unavailable_visit_count + reversed_unavailable_visit_count = unavailable_visit_count
    AND active_valued_quantity + reversed_valued_quantity = valued_quantity
    AND active_unavailable_quantity + reversed_unavailable_quantity = unavailable_quantity
    AND valued_total = active_valued_total + reversed_valued_total
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE visit_price_valuation_approvals (
  approval_id CHAR(36) NOT NULL,
  batch_id CHAR(36) NOT NULL,
  operation_id CHAR(36) NOT NULL,
  approved_by VARCHAR(32) NOT NULL,
  approved_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  approval_reason VARCHAR(500) NOT NULL,
  PRIMARY KEY (approval_id),
  UNIQUE KEY ux_visit_price_valuation_approval_batch (batch_id),
  UNIQUE KEY ux_visit_price_valuation_approval_operation (operation_id),
  UNIQUE KEY uq_visit_price_valuation_approval_batch_pair (approval_id, batch_id, operation_id),
  CONSTRAINT fk_visit_price_valuation_approval_batch FOREIGN KEY (batch_id, operation_id)
    REFERENCES visit_price_valuation_batches (batch_id, operation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_visit_price_valuation_approval_actor FOREIGN KEY (approved_by)
    REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE visit_price_valuation_snapshots (
  snapshot_id CHAR(36) NOT NULL,
  batch_id CHAR(36) NOT NULL,
  approval_id CHAR(36) NOT NULL,
  operation_id CHAR(36) NOT NULL,
  source_fingerprint CHAR(64) NOT NULL,
  visit_id VARCHAR(32) NOT NULL,
  source_product_id VARCHAR(32) NOT NULL,
  source_quantity INT UNSIGNED NOT NULL,
  snapshot_version INT UNSIGNED NOT NULL,
  supersedes_snapshot_id CHAR(36) NULL,
  valuation_status ENUM('valued', 'unavailable') NOT NULL,
  unit_price DECIMAL(18,2) NULL,
  expected_cash DECIMAL(18,2) NULL,
  valuation_source ENUM('approved_catalog_price', 'reviewed_unavailable') NOT NULL,
  approved_by VARCHAR(32) NOT NULL,
  approved_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  reason VARCHAR(500) NOT NULL,
  PRIMARY KEY (snapshot_id),
  UNIQUE KEY ux_visit_price_valuation_visit_version (visit_id, snapshot_version),
  UNIQUE KEY ux_visit_price_valuation_operation_visit (operation_id, visit_id),
  UNIQUE KEY ux_visit_price_valuation_supersedes (supersedes_snapshot_id),
  KEY idx_visit_price_valuation_batch (batch_id),
  KEY idx_visit_price_valuation_approval (approval_id, batch_id),
  KEY idx_visit_price_valuation_product (source_product_id),
  KEY idx_visit_price_valuation_latest (visit_id, snapshot_version),
  KEY idx_visit_price_valuation_status_date (valuation_status, approved_at),
  CONSTRAINT fk_visit_price_valuation_batch FOREIGN KEY (batch_id)
    REFERENCES visit_price_valuation_batches (batch_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_visit_price_valuation_batch_operation FOREIGN KEY (batch_id, operation_id)
    REFERENCES visit_price_valuation_batches (batch_id, operation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_visit_price_valuation_batch_fingerprint FOREIGN KEY (batch_id, source_fingerprint)
    REFERENCES visit_price_valuation_batches (batch_id, source_fingerprint) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_visit_price_valuation_approval FOREIGN KEY (approval_id, batch_id, operation_id)
    REFERENCES visit_price_valuation_approvals (approval_id, batch_id, operation_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_visit_price_valuation_visit FOREIGN KEY (visit_id)
    REFERENCES visit_logs (visit_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_visit_price_valuation_product FOREIGN KEY (source_product_id)
    REFERENCES products (product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_visit_price_valuation_approver FOREIGN KEY (approved_by)
    REFERENCES app_users (user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_visit_price_valuation_supersedes FOREIGN KEY (supersedes_snapshot_id, visit_id)
    REFERENCES visit_price_valuation_snapshots (snapshot_id, visit_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  UNIQUE KEY uq_visit_price_valuation_snapshot_visit (snapshot_id, visit_id),
  CONSTRAINT chk_visit_price_valuation_version CHECK (
    (snapshot_version = 1 AND supersedes_snapshot_id IS NULL)
    OR (snapshot_version > 1 AND supersedes_snapshot_id IS NOT NULL)
  ),
  CONSTRAINT chk_visit_price_valuation_values CHECK (
    (valuation_status = 'valued' AND valuation_source = 'approved_catalog_price'
      AND unit_price IS NOT NULL AND expected_cash IS NOT NULL
      AND unit_price > 0 AND expected_cash >= 0
      AND expected_cash = unit_price * source_quantity)
    OR
    (valuation_status = 'unavailable' AND valuation_source = 'reviewed_unavailable'
      AND unit_price IS NULL AND expected_cash IS NULL)
  ),
  CONSTRAINT chk_visit_price_valuation_source_quantity CHECK (source_quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- These records are accounting evidence. Corrections must be represented by
-- a separately reviewed process, never by rewriting the original snapshot.
CREATE TRIGGER trg_product_price_changes_no_update
BEFORE UPDATE ON product_price_changes
FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Product price change audit rows are immutable';

CREATE TRIGGER trg_product_price_changes_no_delete
BEFORE DELETE ON product_price_changes
FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Product price change audit rows are immutable';

CREATE TRIGGER trg_visit_price_valuation_batches_no_update
BEFORE UPDATE ON visit_price_valuation_batches
FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Valuation preview batches are immutable';

CREATE TRIGGER trg_visit_price_valuation_batches_no_delete
BEFORE DELETE ON visit_price_valuation_batches
FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Valuation preview batches are immutable';

CREATE TRIGGER trg_visit_price_valuation_approvals_no_update
BEFORE UPDATE ON visit_price_valuation_approvals
FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Valuation approvals are immutable';

CREATE TRIGGER trg_visit_price_valuation_approvals_no_delete
BEFORE DELETE ON visit_price_valuation_approvals
FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Valuation approvals are immutable';

CREATE TRIGGER trg_visit_price_valuation_no_update
BEFORE UPDATE ON visit_price_valuation_snapshots
FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Visit valuation snapshots are immutable';

CREATE TRIGGER trg_visit_price_valuation_no_delete
BEFORE DELETE ON visit_price_valuation_snapshots
FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Visit valuation snapshots are immutable';

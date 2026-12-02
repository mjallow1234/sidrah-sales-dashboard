-- Controlled accounting cutover and one-time legacy return attribution.
-- Apply after 0049. This migration creates no business ledger entries.

ALTER TABLE returnable_scheme_versions
  ADD UNIQUE KEY ux_returnable_scheme_version_scope (scheme_version_id, scheme_id);

ALTER TABLE returnable_reconciliation_batches
  ADD UNIQUE KEY ux_returnable_batch_scheme (batch_id, scheme_id);

ALTER TABLE returnable_reconciliation_items
  ADD UNIQUE KEY ux_returnable_item_batch_scope (item_id, batch_id);

ALTER TABLE returnable_ledger_transactions
  ADD COLUMN satisfied_before_reversal DECIMAL(18,6) NOT NULL DEFAULT 0.000000 AFTER excess_quantity,
  ADD UNIQUE KEY ux_returnable_ledger_scope_transaction (vendor_id, scheme_id, transaction_id),
  ADD UNIQUE KEY ux_returnable_ledger_scheme_transaction (transaction_id, scheme_id),
  ADD UNIQUE KEY ux_returnable_ledger_delivery_scope (transaction_id, scheme_id, source_delivery_id);

-- MySQL validates self-referential foreign keys before indexes introduced by
-- the same ALTER are available to the referenced-table lookup. Add indexes
-- first, then replace the single-column foreign keys in a second statement.
ALTER TABLE returnable_ledger_transactions
  DROP FOREIGN KEY fk_returnable_ledger_version,
  ADD CONSTRAINT fk_returnable_ledger_version_scope
    FOREIGN KEY (scheme_version_id, scheme_id)
    REFERENCES returnable_scheme_versions (scheme_version_id, scheme_id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  DROP FOREIGN KEY fk_returnable_ledger_related,
  ADD CONSTRAINT fk_returnable_ledger_related_scope
    FOREIGN KEY (vendor_id, scheme_id, related_transaction_id)
    REFERENCES returnable_ledger_transactions (vendor_id, scheme_id, transaction_id)
    ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE returnable_reconciliation_batches
  ADD COLUMN source_cutoff_at DATETIME(6) NULL AFTER source_record_count,
  DROP FOREIGN KEY fk_returnable_reconciliation_version,
  ADD CONSTRAINT fk_returnable_reconciliation_version_scope
    FOREIGN KEY (scheme_version_id, scheme_id)
    REFERENCES returnable_scheme_versions (scheme_version_id, scheme_id)
    ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE returnable_reconciliation_items
  ADD COLUMN legacy_return_id VARCHAR(32) NULL AFTER delivery_id,
  ADD KEY idx_returnable_reconciliation_legacy_return (legacy_return_id),
  ADD CONSTRAINT fk_returnable_reconciliation_legacy_return
    FOREIGN KEY (legacy_return_id) REFERENCES delivery_empty_gallon_returns (return_id)
    ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE returnable_reconciliation_items
  ADD UNIQUE KEY ux_returnable_item_legacy_scope (item_id, batch_id, legacy_return_id, delivery_id);

-- Both live and reconciled legacy returns carry an explicit delivery link.
-- These composite keys make it impossible to claim a return for a different
-- Delivery Request or ledger transaction.
ALTER TABLE delivery_empty_gallon_returns
  ADD UNIQUE KEY ux_returnable_legacy_return_delivery (return_id, delivery_id);

-- A singleton row serializes Visit/Supply source commits against historical
-- approval. FOR SHARE permits concurrent source writes; approval takes FOR UPDATE.
CREATE TABLE returnable_source_gate (
  gate_id TINYINT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (gate_id),
  CONSTRAINT chk_returnable_source_gate_singleton CHECK (gate_id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO returnable_source_gate (gate_id) VALUES (1);

-- Operational legacy mirroring has one explicit, immutable scheme selection.
CREATE TABLE returnable_legacy_scheme_config (
  config_id TINYINT UNSIGNED NOT NULL,
  scheme_id VARCHAR(32) NULL,
  configured_by VARCHAR(32) NULL,
  configured_at DATETIME NULL,
  PRIMARY KEY (config_id),
  UNIQUE KEY ux_returnable_legacy_scheme (scheme_id),
  CONSTRAINT chk_returnable_legacy_config_singleton CHECK (config_id = 1),
  CONSTRAINT fk_returnable_legacy_config_scheme FOREIGN KEY (scheme_id) REFERENCES returnable_schemes (scheme_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_legacy_config_actor FOREIGN KEY (configured_by) REFERENCES app_users (user_id) ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO returnable_legacy_scheme_config (config_id, scheme_id, configured_by, configured_at) VALUES (1, NULL, NULL, NULL);

-- Immutable global claim: a legacy row can be attributed to only one scheme,
-- across every batch. Its original ledger attribution is never reassigned.
CREATE TABLE returnable_legacy_return_attributions (
  return_id VARCHAR(32) NOT NULL,
  scheme_id VARCHAR(32) NOT NULL,
  delivery_id VARCHAR(32) NOT NULL,
  attribution_type ENUM('live','historical') NOT NULL,
  batch_id VARCHAR(32) NULL,
  item_id VARCHAR(32) NULL,
  ledger_transaction_id VARCHAR(32) NOT NULL,
  attributed_by VARCHAR(32) NOT NULL,
  attributed_at DATETIME NOT NULL,
  PRIMARY KEY (return_id),
  UNIQUE KEY ux_returnable_legacy_attribution_item (item_id),
  UNIQUE KEY ux_returnable_legacy_attribution_ledger (ledger_transaction_id),
  KEY idx_returnable_legacy_attribution_scheme (scheme_id, attributed_at),
  CONSTRAINT fk_returnable_legacy_attribution_source FOREIGN KEY (return_id) REFERENCES delivery_empty_gallon_returns (return_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_legacy_attribution_source_delivery FOREIGN KEY (return_id, delivery_id) REFERENCES delivery_empty_gallon_returns (return_id, delivery_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_legacy_attribution_delivery FOREIGN KEY (delivery_id) REFERENCES deliveries (delivery_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_legacy_attribution_scheme FOREIGN KEY (scheme_id) REFERENCES returnable_schemes (scheme_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_legacy_attribution_batch FOREIGN KEY (batch_id, scheme_id) REFERENCES returnable_reconciliation_batches (batch_id, scheme_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_legacy_attribution_item FOREIGN KEY (item_id, batch_id, return_id, delivery_id) REFERENCES returnable_reconciliation_items (item_id, batch_id, legacy_return_id, delivery_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_legacy_attribution_transaction FOREIGN KEY (ledger_transaction_id, scheme_id) REFERENCES returnable_ledger_transactions (transaction_id, scheme_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_legacy_attribution_transaction_delivery FOREIGN KEY (ledger_transaction_id, scheme_id, delivery_id) REFERENCES returnable_ledger_transactions (transaction_id, scheme_id, source_delivery_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_returnable_legacy_attribution_origin CHECK (
    (attribution_type = 'live' AND batch_id IS NULL AND item_id IS NULL)
    OR (attribution_type = 'historical' AND batch_id IS NOT NULL AND item_id IS NOT NULL)
  ),
  CONSTRAINT fk_returnable_legacy_attribution_actor FOREIGN KEY (attributed_by) REFERENCES app_users (user_id) ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Cutover is established atomically with approval. Batch fingerprint + item set
-- is the immutable source watermark; cutoff_at is its auditable timestamp.
CREATE TABLE returnable_accounting_cutovers (
  scheme_id VARCHAR(32) NOT NULL,
  batch_id VARCHAR(32) NOT NULL,
  source_fingerprint CHAR(64) NOT NULL,
  source_record_count INT UNSIGNED NOT NULL,
  cutoff_at DATETIME(6) NOT NULL,
  activated_by VARCHAR(32) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (scheme_id),
  UNIQUE KEY ux_returnable_cutover_batch (batch_id),
  CONSTRAINT fk_returnable_cutover_scheme FOREIGN KEY (scheme_id) REFERENCES returnable_schemes (scheme_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_cutover_batch FOREIGN KEY (batch_id, scheme_id) REFERENCES returnable_reconciliation_batches (batch_id, scheme_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT fk_returnable_cutover_actor FOREIGN KEY (activated_by) REFERENCES app_users (user_id) ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

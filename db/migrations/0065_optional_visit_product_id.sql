-- Record Visit supports unattributed general vendor payments. A cash-only visit
-- therefore has no product identity; product allocations remain in the
-- product_payment_allocation_entries ledger.
ALTER TABLE visit_logs
  MODIFY COLUMN product_id VARCHAR(32) NULL;

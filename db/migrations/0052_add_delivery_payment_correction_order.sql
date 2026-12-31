-- Corrections created before this migration have no insertion-order value. Leave
-- those historical rows unchanged; the sequence table records order for new rows.
CREATE TABLE IF NOT EXISTS delivery_payment_correction_order (
  correction_sequence BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  correction_id VARCHAR(32) NOT NULL,
  PRIMARY KEY (correction_sequence),
  UNIQUE KEY uq_delivery_payment_correction_order_correction (correction_id),
  CONSTRAINT fk_delivery_payment_correction_order_correction
    FOREIGN KEY (correction_id) REFERENCES delivery_payment_corrections (correction_id)
    ON UPDATE CASCADE ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Capture order at the correction INSERT itself. This also covers an older app
-- process still running during a rolling deployment and preserves transaction
-- atomicity because the trigger's insert participates in the same transaction.
CREATE TRIGGER trg_delivery_payment_correction_order_after_insert
AFTER INSERT ON delivery_payment_corrections
FOR EACH ROW
  INSERT INTO delivery_payment_correction_order (correction_id) VALUES (NEW.correction_id);

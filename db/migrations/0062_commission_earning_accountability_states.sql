-- Upgrade 8J: distinguish recovered commission earnings from verified eligibility.
-- Existing entries remain append-only; this only expands their state vocabulary.
ALTER TABLE commission_entries
  MODIFY COLUMN status ENUM('earned','eligible','approved','paid','reversed') NOT NULL DEFAULT 'earned';

ALTER TABLE commission_entry_state_events
  MODIFY COLUMN from_status ENUM('earned','eligible','approved','paid','reversed') NOT NULL,
  MODIFY COLUMN to_status ENUM('earned','eligible','approved','paid','reversed') NOT NULL;

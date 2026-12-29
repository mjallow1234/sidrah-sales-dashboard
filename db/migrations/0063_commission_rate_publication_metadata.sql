-- Append-only metadata for commission-rate publication and controlled supersession.
-- Existing rates remain unchanged; nullable fields preserve historical rows whose
-- publisher was not recorded by the original schema.
ALTER TABLE product_commission_rates
  ADD COLUMN published_by VARCHAR(32) NULL AFTER configured_by,
  ADD COLUMN published_at DATETIME(6) NULL AFTER published_by,
  ADD COLUMN superseded_by CHAR(36) NULL AFTER published_at,
  ADD COLUMN superseded_at DATETIME(6) NULL AFTER superseded_by,
  ADD KEY idx_product_commission_rate_published_by (published_by);

ALTER TABLE agent_product_commission_overrides
  ADD COLUMN published_by VARCHAR(32) NULL AFTER configured_by,
  ADD COLUMN published_at DATETIME(6) NULL AFTER published_by,
  ADD COLUMN superseded_by CHAR(36) NULL AFTER published_at,
  ADD COLUMN superseded_at DATETIME(6) NULL AFTER superseded_by,
  ADD KEY idx_agent_commission_override_published_by (published_by);

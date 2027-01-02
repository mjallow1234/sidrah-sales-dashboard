import mysql from 'mysql2/promise';

const apply = process.env.APPLY_OUTSTANDING_MIGRATIONS === '1';
const pool = mysql.createPool({
  host: process.env.MYSQL_HOST,
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER,
  password: process.env.MYSQL_PASSWORD,
  database: process.env.MYSQL_DATABASE,
  connectionLimit: 1,
  connectTimeout: 15000,
  multipleStatements: false,
});

const query = async (sql, params = []) => (await pool.query(sql, params))[0];
const exists = async (sql, params = []) => (await query(sql, params)).length > 0;
const run = async (label, sql) => {
  if (!apply) {
    console.log(`[dry-run] ${label}`);
    return;
  }
  await query(sql);
  console.log(`[applied] ${label}`);
};

async function apply0051() {
  const hasIdempotency = await exists(`SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='delivery_payments' AND column_name='idempotency_key'`);
  if (!hasIdempotency) await run('0051 add delivery_payments idempotency columns', `ALTER TABLE delivery_payments ADD COLUMN idempotency_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL, ADD COLUMN request_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL`);
  const hasIndex = await exists(`SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='delivery_payments' AND index_name='uq_delivery_payments_idempotency_key'`);
  if (!hasIndex) await run('0051 add delivery_payments idempotency unique index', `ALTER TABLE delivery_payments ADD UNIQUE KEY uq_delivery_payments_idempotency_key (idempotency_key)`);
}

async function apply0052() {
  const hasTable = await exists(`SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='delivery_payment_correction_order'`);
  if (!hasTable) await run('0052 create delivery_payment_correction_order', `CREATE TABLE delivery_payment_correction_order (correction_sequence BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, correction_id VARCHAR(32) NOT NULL, PRIMARY KEY (correction_sequence), UNIQUE KEY uq_delivery_payment_correction_order_correction (correction_id), CONSTRAINT fk_delivery_payment_correction_order_correction FOREIGN KEY (correction_id) REFERENCES delivery_payment_corrections (correction_id) ON UPDATE CASCADE ON DELETE RESTRICT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  const hasTrigger = await exists(`SELECT 1 FROM information_schema.triggers WHERE trigger_schema=DATABASE() AND trigger_name='trg_delivery_payment_correction_order_after_insert'`);
  if (!hasTrigger) await run('0052 create correction-order insert trigger', `CREATE TRIGGER trg_delivery_payment_correction_order_after_insert AFTER INSERT ON delivery_payment_corrections FOR EACH ROW INSERT INTO delivery_payment_correction_order (correction_id) VALUES (NEW.correction_id)`);
}

async function apply0064() {
  const hasTable = await exists(`SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='vendor_reconciliation_adjustments'`);
  if (!hasTable) await run('0064 create vendor_reconciliation_adjustments', `CREATE TABLE vendor_reconciliation_adjustments (adjustment_id CHAR(36) NOT NULL, adjustment_reference VARCHAR(64) NOT NULL, batch_reference VARCHAR(64) NULL, vendor_id VARCHAR(32) NOT NULL, product_id VARCHAR(32) NULL, scope ENUM('vendor','product') NOT NULL, field_name VARCHAR(64) NOT NULL, correction_type ENUM('correction','reversal') NOT NULL DEFAULT 'correction', original_value DECIMAL(20,2) NOT NULL, corrected_value DECIMAL(20,2) NOT NULL, adjustment_difference DECIMAL(20,2) NOT NULL, apply_vendor_balance BOOLEAN NOT NULL DEFAULT FALSE, reason VARCHAR(500) NOT NULL, related_effects JSON NULL, reversal_of_id CHAR(36) NULL, status ENUM('applied') NOT NULL DEFAULT 'applied', operation_id VARCHAR(128) NOT NULL, created_by VARCHAR(32) NOT NULL, created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6), PRIMARY KEY (adjustment_id), UNIQUE KEY ux_vendor_reconciliation_reference (adjustment_reference), UNIQUE KEY ux_vendor_reconciliation_operation (operation_id), UNIQUE KEY ux_vendor_reconciliation_reversal (reversal_of_id), KEY idx_vendor_reconciliation_vendor (vendor_id, created_at, adjustment_id), KEY idx_vendor_reconciliation_product (product_id, created_at, adjustment_id), KEY idx_vendor_reconciliation_field (field_name, created_at), CONSTRAINT fk_vendor_reconciliation_vendor FOREIGN KEY (vendor_id) REFERENCES vendors(vendor_id) ON UPDATE RESTRICT ON DELETE RESTRICT, CONSTRAINT fk_vendor_reconciliation_product FOREIGN KEY (product_id) REFERENCES products(product_id) ON UPDATE RESTRICT ON DELETE RESTRICT, CONSTRAINT fk_vendor_reconciliation_reversal FOREIGN KEY (reversal_of_id) REFERENCES vendor_reconciliation_adjustments(adjustment_id) ON UPDATE RESTRICT ON DELETE RESTRICT, CONSTRAINT fk_vendor_reconciliation_creator FOREIGN KEY (created_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT, CONSTRAINT chk_vendor_reconciliation_reason CHECK (CHAR_LENGTH(TRIM(reason)) >= 3), CONSTRAINT chk_vendor_reconciliation_scope CHECK ((scope='vendor' AND product_id IS NULL) OR (scope='product' AND product_id IS NOT NULL))) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  const triggers = [
    ['trg_vendor_reconciliation_no_update', 'BEFORE UPDATE', 'Vendor reconciliation adjustments are append-only'],
    ['trg_vendor_reconciliation_no_delete', 'BEFORE DELETE', 'Vendor reconciliation adjustments are append-only'],
  ];
  for (const [name, timing, message] of triggers) {
    if (!await exists(`SELECT 1 FROM information_schema.triggers WHERE trigger_schema=DATABASE() AND trigger_name=?`, [name])) {
      await run(`0064 create ${name}`, `CREATE TRIGGER ${name} ${timing} ON vendor_reconciliation_adjustments FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='${message}'; END`);
    }
  }
}

async function apply0066() {
  const hasPhysical = await exists(`SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='inventory_reconciliation_adjustments'`);
  if (!hasPhysical) await run('0066 create inventory_reconciliation_adjustments', `CREATE TABLE inventory_reconciliation_adjustments (adjustment_id CHAR(36) NOT NULL, adjustment_reference VARCHAR(64) NOT NULL, scope ENUM('vendor','company') NOT NULL, vendor_id VARCHAR(32) NULL, product_id VARCHAR(32) NOT NULL, original_quantity DECIMAL(18,3) NOT NULL, corrected_quantity DECIMAL(18,3) NOT NULL, quantity_difference DECIMAL(18,3) NOT NULL, reason VARCHAR(500) NOT NULL, correction_type ENUM('correction','reversal') NOT NULL DEFAULT 'correction', reversal_of_id CHAR(36) NULL, operation_id VARCHAR(128) NOT NULL, created_by VARCHAR(32) NOT NULL, created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6), related_effects JSON NULL, PRIMARY KEY (adjustment_id), UNIQUE KEY ux_inventory_reconciliation_reference (adjustment_reference), UNIQUE KEY ux_inventory_reconciliation_operation (operation_id), UNIQUE KEY ux_inventory_reconciliation_reversal (reversal_of_id), KEY idx_inventory_reconciliation_vendor_product (vendor_id, product_id, created_at), CONSTRAINT fk_inventory_reconciliation_vendor FOREIGN KEY (vendor_id) REFERENCES vendors(vendor_id) ON UPDATE RESTRICT ON DELETE RESTRICT, CONSTRAINT fk_inventory_reconciliation_product FOREIGN KEY (product_id) REFERENCES products(product_id) ON UPDATE RESTRICT ON DELETE RESTRICT, CONSTRAINT fk_inventory_reconciliation_creator FOREIGN KEY (created_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT, CONSTRAINT fk_inventory_reconciliation_reversal FOREIGN KEY (reversal_of_id) REFERENCES inventory_reconciliation_adjustments(adjustment_id) ON UPDATE RESTRICT ON DELETE RESTRICT, CONSTRAINT chk_inventory_reconciliation_reason CHECK (CHAR_LENGTH(TRIM(reason)) >= 3), CONSTRAINT chk_inventory_reconciliation_scope CHECK ((scope='vendor' AND vendor_id IS NOT NULL) OR scope='company'), CONSTRAINT chk_inventory_reconciliation_quantity CHECK (original_quantity >= 0 AND corrected_quantity >= 0)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  const hasMovement = await exists(`SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='historical_stock_movement_corrections'`);
  if (!hasMovement) await run('0066 create historical_stock_movement_corrections', `CREATE TABLE historical_stock_movement_corrections (correction_id CHAR(36) NOT NULL, correction_reference VARCHAR(64) NOT NULL, original_movement_id VARCHAR(32) NOT NULL, operation_id VARCHAR(128) NOT NULL, vendor_id VARCHAR(32) NOT NULL, product_id VARCHAR(32) NOT NULL, original_quantity DECIMAL(18,3) NOT NULL, current_effective_quantity DECIMAL(18,3) NOT NULL, corrected_quantity DECIMAL(18,3) NOT NULL, original_unit_value DECIMAL(18,2) NOT NULL, quantity_difference DECIMAL(18,3) NOT NULL, financial_difference DECIMAL(20,2) NOT NULL, current_vendor_balance DECIMAL(20,2) NULL, expected_vendor_balance DECIMAL(20,2) NULL, reason VARCHAR(500) NOT NULL, correction_type ENUM('correction','reversal') NOT NULL DEFAULT 'correction', reversal_of_id CHAR(36) NULL, created_by VARCHAR(32) NOT NULL, created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6), related_effects JSON NULL, PRIMARY KEY (correction_id), UNIQUE KEY ux_stock_correction_reference (correction_reference), UNIQUE KEY ux_stock_correction_operation (operation_id), UNIQUE KEY ux_stock_correction_reversal (reversal_of_id), KEY idx_stock_correction_movement (original_movement_id, created_at), KEY idx_stock_correction_vendor_product (vendor_id, product_id, created_at), CONSTRAINT fk_stock_correction_vendor FOREIGN KEY (vendor_id) REFERENCES vendors(vendor_id) ON UPDATE RESTRICT ON DELETE RESTRICT, CONSTRAINT fk_stock_correction_product FOREIGN KEY (product_id) REFERENCES products(product_id) ON UPDATE RESTRICT ON DELETE RESTRICT, CONSTRAINT fk_stock_correction_creator FOREIGN KEY (created_by) REFERENCES app_users(user_id) ON UPDATE RESTRICT ON DELETE RESTRICT, CONSTRAINT fk_stock_correction_reversal FOREIGN KEY (reversal_of_id) REFERENCES historical_stock_movement_corrections(correction_id) ON UPDATE RESTRICT ON DELETE RESTRICT, CONSTRAINT chk_stock_correction_reason CHECK (CHAR_LENGTH(TRIM(reason)) >= 3), CONSTRAINT chk_stock_correction_quantity CHECK (original_quantity >= 0 AND current_effective_quantity >= 0 AND corrected_quantity >= 0)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  const triggers = [
    ['trg_inventory_reconciliation_no_update', 'inventory_reconciliation_adjustments', 'Inventory reconciliation adjustments are append-only'],
    ['trg_inventory_reconciliation_no_delete', 'inventory_reconciliation_adjustments', 'Inventory reconciliation adjustments are append-only'],
    ['trg_stock_correction_no_update', 'historical_stock_movement_corrections', 'Historical stock movement corrections are append-only'],
    ['trg_stock_correction_no_delete', 'historical_stock_movement_corrections', 'Historical stock movement corrections are append-only'],
  ];
  for (const [name, table, message] of triggers) {
    if (!await exists(`SELECT 1 FROM information_schema.triggers WHERE trigger_schema=DATABASE() AND trigger_name=?`, [name])) await run(`0066 create ${name}`, `CREATE TRIGGER ${name} BEFORE ${name.endsWith('_no_delete') ? 'DELETE' : 'UPDATE'} ON ${table} FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='${message}'; END`);
  }
}

try {
  await query('SET SESSION lock_wait_timeout = 5');
  await apply0051();
  await apply0052();
  await apply0064();
  await apply0066();
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', status: 'complete' }));
} finally {
  await pool.end();
}

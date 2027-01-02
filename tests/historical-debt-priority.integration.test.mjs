import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import { SignJWT } from 'jose';

// This test is intentionally opt-in. It runs only against the disposable 8J
// database and never points at the original local business database.
if (process.env.RUN_HISTORICAL_DEBT_INTEGRATION !== '1') {
  console.log('historical-debt-priority: skipped (set RUN_HISTORICAL_DEBT_INTEGRATION=1)');
  process.exit(0);
}

const db = await mysql.createConnection({ host: '127.0.0.1', port: 3307, user: 'CommissionDev_e743cff2', password: 'DevPass_7c5b60e99947443db3793acfe328f42d', database: 'sidrah_sales_8j_test' });
const base = 'http://127.0.0.1:3114';
const secret = new TextEncoder().encode('3gYBfJQtyU0qfJ/0olGeaM8GB76Ykiula15rEcpf0kRRWjry0HtVgG1yoB9QAVMjaEMl+e9UKXkpolKWxp9mlQ==');
const admin = 'U_8J_ADMIN';
const agent = 'T8C-A2';
const run = Date.now();
const vendor = `V-HIST-${String(run).slice(-10)}`;
const q = async (sql, params = []) => (await db.execute(sql, params))[0];
const token = await new SignJWT({ userId: admin, role: 'admin', name: 'Upgrade 8J Admin' }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setIssuedAt().setExpirationTime('1h').sign(secret);
const headers = { cookie: `sidrah_session=${token}`, 'content-type': 'application/json' };
async function api(path, body) {
  const response = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const json = await response.json();
  assert.equal(response.ok, true, `${path}: ${json.message ?? JSON.stringify(json)}`);
  return json.data ?? json;
}

try {
  await q(`INSERT INTO vendors (vendor_id,vendor_name,phone,location,date_created,last_updated,status,created_by,updated_by)
           VALUES (?,?,?,?,CURDATE(),NOW(),'active',?,?)`, [vendor, `Historical Priority ${run}`, `220${String(run).slice(-7)}`, 'Synthetic', admin, admin]);
  const delivery = `D-HIST-${String(run).slice(-12)}`;
  await q(`INSERT INTO deliveries (delivery_id,vendor_id,customer_name,customer_phone,delivery_address,items,status,priority,created_by,date_created,last_updated)
           VALUES (?,?,?,?,?,?, 'delivered','normal',?,NOW(),NOW())`, [delivery, vendor, `Historical Priority ${run}`, `220${String(run).slice(-7)}`, 'Synthetic', JSON.stringify([]), admin]);
  await q(`INSERT INTO agent_accountability_cases (case_id,delivery_id,vendor_id,accountable_agent_user_id,status,created_by,activated_at)
           VALUES (?,?,?,?, 'active',?,NOW())`, [`CASE-HIST-${String(run).slice(-12)}`, delivery, vendor, agent, admin]);
  await q(`INSERT INTO agent_vendor_accountability_assignments (assignment_id,vendor_id,agent_user_id,starting_balance,currency,assigned_at,assigned_by,operation_id,status)
           VALUES (?,?,?,0,'GMD',NOW(),?,?,'active')`, [`AVA-HIST-${String(run).slice(-11)}`, vendor, agent, admin, `ASSIGN-HIST-${run}`]);
  await q(`INSERT INTO inventory (inventory_id,vendor_id,product_id,total_stock_supplied,total_stock_sold,current_stock,date_created,last_updated,created_by,updated_by)
           VALUES (?,?,?,?,?,?,?,?,?,?)`, [`I-HIST-${String(run).slice(-12)}`, vendor, 'T8C-P1', 0, 0, 0, '2026-12-29', '2026-12-29 10:00:00', admin, admin]);
  await q(`INSERT INTO vendor_inventory (vendor_inventory_id,vendor_id,product_id,current_stock,total_stock_received,total_stock_sold,created_at,updated_at,created_by,updated_by,average_unit_value)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [`VI-HIST-${String(run).slice(-11)}`, vendor, 'T8C-P1', 0, 0, 0, '2026-12-29', '2026-12-29 10:00:00', admin, admin, '800.00']);
  await q(`INSERT INTO vendor_balances (vendor_id,total_expected_cash,cash_collected,balance_owed,date_created,last_updated,created_by,updated_by)
           VALUES (?,?,?,?,?,?,?,?)`, [vendor, '10000.00', '0.00', '10000.00', '2026-12-29', '2026-12-29 10:00:00', admin, admin]);
  await q(`INSERT INTO product_commission_rates (rate_id,product_id,commission_amount,effective_from,effective_to,status,configured_by,configuration_reason)
           VALUES (?,?,?,NOW(),NULL,'published',?,?)`, [`RATE-HIST-${run}`, 'T8C-P1', '20.00', admin, 'Historical debt priority integration test']);

  await api('/api/visit', { vendor_id: vendor, product_id: 'T8C-P1', sales_rep_id: agent, stock_added: 5, stock_sold: 0, cash_collected: 0, unit_price: 800, payment_method: 'cash', restock_date: '2026-12-29', client_transaction_id: `HIST-SUPPLY-${run}`, notes: 'Historical priority integration supply' });
  await api('/api/visit', { vendor_id: vendor, product_id: 'T8C-P1', sales_rep_id: agent, cash_collector_user_id: agent, stock_added: 0, stock_sold: 0, cash_collected: 4000, unit_price: 800, payment_method: 'cash', restock_date: '2026-12-29', payment_reference: `HIST-PAY-1-${run}`, cash_collection_date: '2026-12-29', client_transaction_id: `HIST-PAY-1-${run}`, notes: 'Historical debt first' });
  let [allocations] = await db.query(`SELECT pae.allocation_method,pae.amount,pae.reason,pae.obligation_id FROM product_payment_allocation_entries pae JOIN product_payment_sources ps ON ps.payment_id=pae.payment_id WHERE ps.vendor_id=? ORDER BY pae.created_at`, [vendor]);
  assert.equal(allocations.length, 1);
  assert.equal(String(allocations[0].amount), '4000.00');
  assert.equal(allocations[0].obligation_id, null);
  assert.match(String(allocations[0].reason), /Historical debt priority/);

  await api('/api/visit', { vendor_id: vendor, product_id: 'T8C-P1', sales_rep_id: agent, cash_collector_user_id: agent, stock_added: 0, stock_sold: 0, cash_collected: 7600, unit_price: 800, payment_method: 'cash', restock_date: '2026-12-29', payment_reference: `HIST-PAY-2-${run}`, cash_collection_date: '2026-12-29', client_transaction_id: `HIST-PAY-2-${run}`, notes: 'Historical debt residual and tracked recovery' });
  await api('/api/visit', { vendor_id: vendor, product_id: 'T8C-P1', sales_rep_id: agent, cash_collector_user_id: agent, stock_added: 0, stock_sold: 0, cash_collected: 2400, unit_price: 800, payment_method: 'cash', restock_date: '2026-12-29', payment_reference: `HIST-PAY-3-${run}`, cash_collection_date: '2026-12-29', client_transaction_id: `HIST-PAY-3-${run}`, notes: 'Tracked recovery' });
  const [finalAllocations] = await db.query(`SELECT COALESCE(SUM(CASE WHEN pae.entry_sign='positive' THEN pae.amount ELSE -pae.amount END),0) tracked_amount FROM product_payment_allocation_entries pae JOIN product_payment_sources ps ON ps.payment_id=pae.payment_id WHERE ps.vendor_id=? AND pae.obligation_id IS NOT NULL`, [vendor]);
  assert.equal(String(finalAllocations[0].tracked_amount), '4000.00');
  const [entries] = await db.query(`SELECT COUNT(*) AS count, COALESCE(SUM(amount),0) AS amount FROM commission_entries ce JOIN product_obligations po ON po.obligation_id=ce.obligation_id WHERE po.vendor_id=? AND ce.entry_type='earned' AND NOT EXISTS (SELECT 1 FROM commission_entries r WHERE r.entry_type='reversal' AND r.related_entry_id=ce.entry_id)`, [vendor]);
  assert.equal(Number(entries[0].count), 5);
  assert.equal(String(entries[0].amount), '100.00');
  console.log(JSON.stringify({ vendor, historicalFirstAllocation: '4000.00', trackedRecovered: '4000.00', earnedCommission: '100.00', result: 'passed' }));
} finally {
  await db.end();
}

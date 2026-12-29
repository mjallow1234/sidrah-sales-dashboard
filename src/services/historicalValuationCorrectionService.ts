import { randomUUID } from 'crypto';
import { transaction } from '@/lib/db';
import { VendorBalanceRepository } from '@/repositories/VendorBalanceRepository';
import { AdminStockMovementRepository } from '@/repositories/AdminStockMovementRepository';
import { TransactionJournalRepository } from '@/repositories/TransactionJournalRepository';
import { ConflictError, NotFoundError, ServiceError, ValidationError } from './errors';

const APPROVED_UNIT_VALUE = 800;

function generateId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function formatDateTime(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function validateString(value: unknown, fieldName: string, required = false): string | undefined {
  if (value === undefined || value === null || value === '') {
    if (required) throw new ValidationError(`${fieldName} is required.`);
    return undefined;
  }
  if (typeof value !== 'string') throw new ValidationError(`${fieldName} must be a string.`);
  return value.trim();
}

interface ApprovedHistoricalBalance {
  total_expected_cash: number;
  cash_collected: number;
  balance_owed: number;
}

interface ApprovedHistoricalCorrection {
  movement_id: string;
  operation_id: string;
  movement_type: 'retrieval' | 'transfer';
  product_id: 'P001';
  source_vendor_id: string;
  destination_vendor_id?: string;
  quantity: number;
  reason: string;
  balance_adjustments: Record<string, number>;
  expected_balances: Record<string, ApprovedHistoricalBalance>;
}

/** Server-side allow-list of the nine explicitly approved corrections. */
export const APPROVED_HISTORICAL_VALUATION_CORRECTIONS: Record<string, ApprovedHistoricalCorrection> = {
  sohna_bojang_retrieval: { movement_id: 'ASM_26d20823fbe7', operation_id: 'ASM_fba7d26581ed4a43', movement_type: 'retrieval', product_id: 'P001', source_vendor_id: 'V133', quantity: 2, reason: 'Approved historical valuation correction: P001 is valued at D800 per bucket.', balance_adjustments: { V133: -1600 }, expected_balances: { V133: { total_expected_cash: 5800, cash_collected: 3700, balance_owed: 2100 } } },
  ousman_jallow_retrieval: { movement_id: 'ASM_7618da700ecd', operation_id: 'ASM_5046f7a2649d464f', movement_type: 'retrieval', product_id: 'P001', source_vendor_id: 'V021', quantity: 4, reason: 'Approved historical valuation correction: P001 is valued at D800 per bucket.', balance_adjustments: { V021: 0 }, expected_balances: { V021: { total_expected_cash: 800, cash_collected: 800, balance_owed: 0 } } },
  tamsir_baldeh_retrieval: { movement_id: 'ASM_ea1aa32e7197', operation_id: 'ASM_88bfeeabf0a84519', movement_type: 'retrieval', product_id: 'P001', source_vendor_id: 'V050', quantity: 5, reason: 'Approved historical valuation correction: P001 is valued at D800 per bucket.', balance_adjustments: { V050: 0 }, expected_balances: { V050: { total_expected_cash: 0, cash_collected: 0, balance_owed: 0 } } },
  alassana_sey_retrieval: { movement_id: 'ASM_d8c465a4b392', operation_id: 'ASM_1d6bfbd902204f3a', movement_type: 'retrieval', product_id: 'P001', source_vendor_id: 'V058', quantity: 5, reason: 'Approved historical valuation correction: P001 is valued at D800 per bucket.', balance_adjustments: { V058: 0 }, expected_balances: { V058: { total_expected_cash: 0, cash_collected: 0, balance_owed: 0 } } },
  alagie_bah_retrieval: { movement_id: 'ASM_c89c80b6cc2a', operation_id: 'ASM_9512adc9eff34f31', movement_type: 'retrieval', product_id: 'P001', source_vendor_id: 'V067', quantity: 2, reason: 'Approved historical valuation correction: P001 is valued at D800 per bucket.', balance_adjustments: { V067: 0 }, expected_balances: { V067: { total_expected_cash: 0, cash_collected: 0, balance_owed: 0 } } },
  alpha_ngum_retrieval: { movement_id: 'ASM_03a4f06edd7d', operation_id: 'ASM_6a7bd317e7104928', movement_type: 'retrieval', product_id: 'P001', source_vendor_id: 'V104', quantity: 5, reason: 'Approved historical valuation correction: P001 is valued at D800 per bucket.', balance_adjustments: { V104: -4000 }, expected_balances: { V104: { total_expected_cash: 4000, cash_collected: 4000, balance_owed: 0 } } },
  muhammed_barry_transfer: { movement_id: 'ASM_912e119f4099', operation_id: 'ASM_c87dcccf4fda40be', movement_type: 'transfer', product_id: 'P001', source_vendor_id: 'V003', destination_vendor_id: 'V008', quantity: 2, reason: 'Approved historical valuation correction: P001 is valued at D800 per bucket.', balance_adjustments: { V003: -1600, V008: 1600 }, expected_balances: { V003: { total_expected_cash: 6100, cash_collected: 1800, balance_owed: 4300 }, V008: { total_expected_cash: 17600, cash_collected: 20000, balance_owed: -2400 } } },
  mamie_sira_retrieval: { movement_id: 'ASM_79c6034801f1', operation_id: 'ASM_b96e2e229ee64051', movement_type: 'retrieval', product_id: 'P001', source_vendor_id: 'V115', quantity: 19, reason: 'Approved historical valuation correction: P001 is valued at D800 per bucket.', balance_adjustments: { V115: -15200 }, expected_balances: { V115: { total_expected_cash: 24000, cash_collected: 8800, balance_owed: 15200 } } },
  sheik_jaw_transfer: { movement_id: 'ASM_2403d4a8a6ff', operation_id: 'ASM_bbd3bd11ebba40fd', movement_type: 'transfer', product_id: 'P001', source_vendor_id: 'V121', destination_vendor_id: 'V124', quantity: 5, reason: 'Approved historical valuation correction: P001 is valued at D800 per bucket.', balance_adjustments: { V121: -4000, V124: 4000 }, expected_balances: { V121: { total_expected_cash: 8000, cash_collected: 0, balance_owed: 8000 }, V124: { total_expected_cash: 1600, cash_collected: 1600, balance_owed: 0 } } },
};

export interface HistoricalValuationCorrectionActor { userId: string }

function moneyMatches(actual: unknown, expected: number): boolean {
  return Math.abs(Number(actual) - expected) < 0.005;
}

export async function applyApprovedHistoricalValuationCorrection(
  correctionKey: string,
  actor: HistoricalValuationCorrectionActor,
) {
  const correction = APPROVED_HISTORICAL_VALUATION_CORRECTIONS[correctionKey];
  if (!correction) throw new ValidationError('Unknown historical valuation correction.');
  const actorUserId = validateString(actor.userId, 'actor_user_id', true)!;
  const transactionId = generateId('T');
  const correctionOperationId = `HVC_${correctionKey}`;
  const now = formatDateTime(new Date());
  const approvedTotalValue = correction.quantity * APPROVED_UNIT_VALUE;

  return transaction(async (connection) => {
    const journalRepo = new TransactionJournalRepository(connection);
    const movementRepo = new AdminStockMovementRepository(connection);
    const balanceRepo = new VendorBalanceRepository(connection);
    const [existingAuditRows] = (await connection.execute(
      `SELECT transaction_journal_id, payload FROM transaction_journal
       WHERE endpoint = '/admin-stock/historical-valuation-correction'
         AND stage = 'complete' AND status = 'success'
         AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.correction_key')) = ?
       ORDER BY transaction_journal_id DESC LIMIT 1 FOR UPDATE`,
      [correctionKey],
    )) as [Array<{ transaction_journal_id: number; payload: Record<string, unknown> }>, unknown];
    if (existingAuditRows.length > 0) return { alreadyCorrected: true, audit: existingAuditRows[0] };

    const [movementRows] = (await connection.execute(
      `SELECT * FROM admin_stock_movements WHERE admin_stock_movement_id = ? AND operation_id = ? LIMIT 1 FOR UPDATE`,
      [correction.movement_id, correction.operation_id],
    )) as [Array<Record<string, unknown>>, unknown];
    const movement = movementRows[0];
    if (!movement) throw new NotFoundError('Admin stock movement', correction.movement_id);
    if (movement.movement_type !== correction.movement_type || movement.product_id !== correction.product_id || movement.source_vendor_id !== correction.source_vendor_id || movement.destination_vendor_id !== (correction.destination_vendor_id ?? null) || Number(movement.quantity) !== correction.quantity) {
      throw new ConflictError('Historical movement no longer matches the approved correction.');
    }
    if (Number(movement.unit_value) > 0 || Number(movement.total_value) > 0) throw new ConflictError('Historical movement has already been valued.');

    if (correction.movement_type === 'retrieval') {
      const [inventoryRows] = (await connection.execute('SELECT vendor_inventory_id FROM vendor_inventory WHERE vendor_id = ? AND product_id = ? LIMIT 1 FOR UPDATE', [correction.source_vendor_id, correction.product_id])) as [Array<Record<string, unknown>>, unknown];
      if (inventoryRows.length === 0) throw new ServiceError('Vendor inventory not found for historical correction.');
    }

    const lockedBalances: Record<string, Record<string, unknown>> = {};
    for (const vendorId of Object.keys(correction.expected_balances)) {
      const [balanceRows] = (await connection.execute('SELECT * FROM vendor_balances WHERE vendor_id = ? LIMIT 1 FOR UPDATE', [vendorId])) as [Array<Record<string, unknown>>, unknown];
      const balance = balanceRows[0];
      const expected = correction.expected_balances[vendorId];
      if (!balance) throw new ServiceError(`Vendor balance not found for ${vendorId}.`);
      if (!moneyMatches(balance.total_expected_cash, expected.total_expected_cash) || !moneyMatches(balance.cash_collected, expected.cash_collected) || !moneyMatches(balance.balance_owed, expected.balance_owed)) {
        throw new ConflictError(`Vendor balance for ${vendorId} no longer matches the approved correction state.`);
      }
      lockedBalances[vendorId] = balance;
    }

    const newBalances: Record<string, Record<string, number>> = {};
    for (const [vendorId, balance] of Object.entries(lockedBalances)) {
      const adjustment = correction.balance_adjustments[vendorId] ?? 0;
      newBalances[vendorId] = { total_expected_cash: Number(balance.total_expected_cash) + adjustment, cash_collected: Number(balance.cash_collected), balance_owed: Number(balance.balance_owed) + adjustment };
      if (adjustment !== 0) await balanceRepo.update(vendorId, { total_expected_cash: newBalances[vendorId].total_expected_cash, balance_owed: newBalances[vendorId].balance_owed, updated_by: actorUserId });
    }

    const updatedMovement = await movementRepo.updateValuation(correction.movement_id, APPROVED_UNIT_VALUE, approvedTotalValue);
    const auditPayload = {
      correction_key: correctionKey, correction_operation_id: correctionOperationId,
      movement_id: correction.movement_id, movement_operation_id: correction.operation_id,
      movement_type: correction.movement_type, source_vendor_id: correction.source_vendor_id,
      destination_vendor_id: correction.destination_vendor_id ?? null, product_id: correction.product_id,
      quantity: correction.quantity, old_unit_value: Number(movement.unit_value), new_unit_value: APPROVED_UNIT_VALUE,
      old_total_value: Number(movement.total_value), new_total_value: approvedTotalValue,
      old_balances: Object.fromEntries(Object.entries(lockedBalances).map(([vendorId, balance]) => [vendorId, { total_expected_cash: Number(balance.total_expected_cash), cash_collected: Number(balance.cash_collected), balance_owed: Number(balance.balance_owed) }])),
      new_balances: newBalances, financial_adjustments: correction.balance_adjustments,
      inventory_quantity_changed: false, reason: correction.reason, actor_user_id: actorUserId, occurred_at: now,
    };
    const audit = await journalRepo.create({ transaction_id: transactionId, timestamp: now, endpoint: '/admin-stock/historical-valuation-correction', stage: 'complete', status: 'success', payload: auditPayload, completed: true, actor: actorUserId, error_message: null, duration_ms: 0 });
    return { alreadyCorrected: false, movement: updatedMovement, audit: { ...auditPayload, audit_id: audit.transaction_journal_id } };
  });
}

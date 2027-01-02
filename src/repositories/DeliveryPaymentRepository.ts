import type { DeliveryPayment, DeliveryPaymentCorrection, DeliveryPaymentHistory, DeliveryPaymentOption, DeliveryPaymentSummary } from '@/lib/types';
import type { RepositoryDbClient } from './types';
import { BaseRepository } from './BaseRepository';
import { NotFoundError } from './errors';
import { sumDeliveryPaymentAmounts } from '@/lib/deliveryPaymentInput.mjs';

export class DeliveryPaymentRepository extends BaseRepository {
  constructor(db: RepositoryDbClient) {
    super(db);
  }

  public async listOptions(includeInactive = false): Promise<DeliveryPaymentOption[]> {
    const [rows] = await this.execute<any[]>(
      `SELECT payment_option_id, name, is_active, date_created, last_updated
       FROM delivery_payment_options ${includeInactive ? '' : 'WHERE is_active = 1'} ORDER BY name ASC`
    );
    return (Array.isArray(rows) ? rows : []).map((row) => ({
      payment_option_id: String(row.payment_option_id),
      name: String(row.name),
      is_active: Boolean(row.is_active),
      date_created: row.date_created == null ? undefined : String(row.date_created),
      last_updated: row.last_updated == null ? undefined : String(row.last_updated),
    }));
  }

  public async createOption(paymentOptionId: string, name: string): Promise<DeliveryPaymentOption> {
    await this.execute(
      `INSERT INTO delivery_payment_options (payment_option_id, name, is_active) VALUES (:payment_option_id, :name, 1)`,
      { payment_option_id: paymentOptionId, name }
    );
    const [rows] = await this.execute<any[]>(`SELECT payment_option_id, name, is_active, date_created, last_updated FROM delivery_payment_options WHERE payment_option_id = ?`, [paymentOptionId]);
    return rows[0] as DeliveryPaymentOption;
  }

  public async updateOption(paymentOptionId: string, name?: string, isActive?: boolean): Promise<DeliveryPaymentOption> {
    const fields: string[] = [];
    const params: Record<string, unknown> = { payment_option_id: paymentOptionId };
    if (name !== undefined) { fields.push('name = :name'); params.name = name; }
    if (isActive !== undefined) { fields.push('is_active = :is_active'); params.is_active = isActive ? 1 : 0; }
    if (fields.length === 0) throw new Error('No payment option changes supplied.');
    const [result] = await this.execute<any>(`UPDATE delivery_payment_options SET ${fields.join(', ')}, last_updated = NOW() WHERE payment_option_id = :payment_option_id`, params);
    if (Number(result?.affectedRows ?? 0) === 0) throw new NotFoundError('Payment option', paymentOptionId);
    const [rows] = await this.execute<any[]>(`SELECT payment_option_id, name, is_active, date_created, last_updated FROM delivery_payment_options WHERE payment_option_id = ?`, [paymentOptionId]);
    return rows[0] as DeliveryPaymentOption;
  }

  public async findActiveOption(paymentOptionId: string): Promise<DeliveryPaymentOption> {
    const [rows] = await this.execute<any[]>(`SELECT payment_option_id, name, is_active FROM delivery_payment_options WHERE payment_option_id = ? AND is_active = 1 LIMIT 1`, [paymentOptionId]);
    if (!rows.length) throw new NotFoundError('Active payment option', paymentOptionId);
    return { payment_option_id: String(rows[0].payment_option_id), name: String(rows[0].name), is_active: true };
  }

  public async ensureDelivery(deliveryId: string): Promise<void> {
    const [rows] = await this.execute<any[]>(`SELECT delivery_id FROM deliveries WHERE delivery_id = ? LIMIT 1`, [deliveryId]);
    if (!rows.length) throw new NotFoundError('Delivery', deliveryId);
  }

  public async findIdempotentPayment(idempotencyKey: string): Promise<any | null> {
    const [rows] = await this.execute<any[]>(
      `SELECT payment_id, delivery_id, payment_option_id, request_fingerprint, recorded_by
       FROM delivery_payments WHERE idempotency_key = ? LIMIT 1`,
      [idempotencyKey],
    );
    return rows?.[0] ?? null;
  }

  public async createPayment(payload: { payment_id: string; delivery_id: string; payment_option_id: string; payment_method: string; amount: number; recorded_by: string; idempotency_key: string; request_fingerprint: string }): Promise<void> {
    await this.execute(
      `INSERT INTO delivery_payments (payment_id, delivery_id, payment_option_id, payment_method, amount, recorded_by, recorded_at, idempotency_key, request_fingerprint)
       VALUES (:payment_id, :delivery_id, :payment_option_id, :payment_method, :amount, :recorded_by, NOW(), :idempotency_key, :request_fingerprint)`,
      payload
    );
  }

  public async listPayments(deliveryId: string): Promise<DeliveryPaymentHistory> {
    const [rows] = await this.execute<any[]>(
      `SELECT p.payment_id, p.delivery_id, p.payment_option_id, p.payment_method,
          p.amount,
          p.recorded_by, p.recorded_at, u.name AS recorded_by_name, u.username AS recorded_by_username
       FROM delivery_payments p
       LEFT JOIN app_users u ON u.user_id = p.recorded_by
       WHERE p.delivery_id = ?
       ORDER BY p.recorded_at ASC, p.payment_id ASC`,
      [deliveryId]
    );
    const payments = [] as DeliveryPayment[];
    for (const row of (Array.isArray(rows) ? rows : [])) {
      const correctedAmount = await this.latestCorrectionAmount(String(row.payment_id));
      const payment: DeliveryPayment = {
      payment_id: String(row.payment_id),
      delivery_id: String(row.delivery_id),
      payment_option_id: String(row.payment_option_id),
      payment_method: String(row.payment_method),
      amount: String(row.amount),
      recorded_by: String(row.recorded_by),
      recorded_by_name: row.recorded_by_name || row.recorded_by_username || 'Unknown user',
      recorded_at: String(row.recorded_at),
      };
      if (correctedAmount !== null) payment.amount = correctedAmount;
      payments.push(payment);
    }
    return { payments, total_amount: sumDeliveryPaymentAmounts(payments.map((payment) => payment.amount)) };
  }

  public async listSummary(date: string, location?: string, customerSearch?: string): Promise<DeliveryPaymentSummary> {
    const params: Record<string, unknown> = { date };
    const conditions = ['DATE(p.recorded_at) = :date'];
    if (location) { conditions.push('d.delivery_address = :location'); params.location = location; }
    if (customerSearch) { conditions.push('LOWER(d.customer_name) LIKE :customerSearch'); params.customerSearch = `%${customerSearch.toLowerCase()}%`; }
    const where = conditions.join(' AND ');
    const [rows] = await this.execute<any[]>(
      `SELECT p.payment_id, p.delivery_id, p.payment_option_id, p.payment_method,
          p.amount,
          p.recorded_by, p.recorded_at, d.customer_name, d.delivery_address,
          u.name AS recorded_by_name, u.username AS recorded_by_username,
          claimer.name AS claimed_by_name, claimer.username AS claimed_by_username
       FROM delivery_payments p
       JOIN deliveries d ON d.delivery_id = p.delivery_id
       LEFT JOIN app_users u ON u.user_id = p.recorded_by
       LEFT JOIN app_users claimer ON claimer.user_id = d.claimed_by
       WHERE ${where}
       ORDER BY p.recorded_at ASC, p.payment_id ASC`,
      params
    );
    const records = Array.isArray(rows) ? rows : [];
    const payments = [] as Array<DeliveryPayment & { customer_name: string; delivery_address: string; claimed_by_name?: string }>;
    for (const row of records) {
      const correctedAmount = await this.latestCorrectionAmount(String(row.payment_id));
      const payment: DeliveryPayment & { customer_name: string; delivery_address: string; claimed_by_name?: string } = {
      payment_id: String(row.payment_id), delivery_id: String(row.delivery_id), payment_option_id: String(row.payment_option_id),
      payment_method: String(row.payment_method), amount: String(row.amount), recorded_by: String(row.recorded_by),
      recorded_by_name: row.recorded_by_name || row.recorded_by_username || 'Unknown user', recorded_at: String(row.recorded_at),
      customer_name: String(row.customer_name), delivery_address: String(row.delivery_address),
      claimed_by_name: row.claimed_by_name || row.claimed_by_username || undefined,
      };
      if (correctedAmount !== null) payment.amount = correctedAmount;
      payments.push(payment);
    }
    const [locationRows] = await this.execute<any[]>(
      `SELECT DISTINCT d.delivery_address FROM delivery_payments p JOIN deliveries d ON d.delivery_id = p.delivery_id WHERE DATE(p.recorded_at) = :date ORDER BY d.delivery_address ASC`,
      { date }
    );
    return {
      date,
      locations: (Array.isArray(locationRows) ? locationRows : []).map((row) => String(row.delivery_address)),
      payments,
      total_amount: sumDeliveryPaymentAmounts(payments.map((payment) => payment.amount)),
    };
  }

  public async correctPayment(input: { correction_id: string; operation_id: string; payment_id: string; delivery_id: string; corrected_amount: string; reason: string; corrected_by: string }): Promise<DeliveryPaymentCorrection> {
    const [existingOperation] = await this.db.execute<any[]>(`SELECT correction_id, payment_id, delivery_id, previous_amount, corrected_amount, reason, corrected_by, corrected_at FROM delivery_payment_corrections WHERE operation_id = :operation_id LIMIT 1`, { operation_id: input.operation_id });
    if (existingOperation?.length) return this.mapCorrection(existingOperation[0], input.operation_id);
    const [payments] = await this.db.execute<any[]>(`SELECT p.payment_id, p.delivery_id, p.amount, d.status FROM delivery_payments p JOIN deliveries d ON d.delivery_id = p.delivery_id WHERE p.payment_id = :payment_id AND p.delivery_id = :delivery_id LIMIT 1 FOR UPDATE`, { payment_id: input.payment_id, delivery_id: input.delivery_id });
    if (!payments?.length) throw new NotFoundError('Delivery payment', input.payment_id);
    if (String(payments[0].status) !== 'delivered') throw new Error('Only completed deliveries can have payment corrections.');
    const [latest] = await this.db.execute<any[]>(`SELECT c.corrected_amount FROM delivery_payment_corrections c LEFT JOIN delivery_payment_correction_order o ON o.correction_id=c.correction_id WHERE c.payment_id = :payment_id ORDER BY c.corrected_at DESC, o.correction_sequence DESC, c.correction_id DESC LIMIT 1 FOR UPDATE`, { payment_id: input.payment_id });
    const previousAmount = String(latest?.[0]?.corrected_amount ?? payments[0].amount);
    await this.db.execute(`INSERT INTO delivery_payment_corrections (correction_id, operation_id, payment_id, delivery_id, previous_amount, corrected_amount, reason, corrected_by, corrected_at) VALUES (:correction_id, :operation_id, :payment_id, :delivery_id, :previous_amount, :corrected_amount, :reason, :corrected_by, NOW())`, { ...input, previous_amount: previousAmount });
    const [rows] = await this.db.execute<any[]>(`SELECT c.correction_id, c.operation_id, c.payment_id, c.delivery_id, c.previous_amount, c.corrected_amount, c.reason, c.corrected_by, c.corrected_at, u.name AS corrected_by_name, u.username AS corrected_by_username FROM delivery_payment_corrections c LEFT JOIN app_users u ON u.user_id = c.corrected_by WHERE c.correction_id = :correction_id LIMIT 1`, { correction_id: input.correction_id });
    return this.mapCorrection(rows[0], input.operation_id);
  }

  public async listCorrections(paymentId: string): Promise<DeliveryPaymentCorrection[]> {
    const correctionRows = await this.orderedCorrectionRows(paymentId);
    this.assertNoAmbiguousCorrectionHistory(correctionRows);
    const [rows] = await this.db.execute<any[]>(`SELECT c.correction_id, c.operation_id, c.payment_id, c.delivery_id, c.previous_amount, c.corrected_amount, c.reason, c.corrected_by, c.corrected_at, u.name AS corrected_by_name, u.username AS corrected_by_username FROM delivery_payment_corrections c LEFT JOIN app_users u ON u.user_id = c.corrected_by LEFT JOIN delivery_payment_correction_order o ON o.correction_id = c.correction_id WHERE c.payment_id = :payment_id ORDER BY CASE WHEN o.correction_sequence IS NULL THEN 1 ELSE 0 END ASC, o.correction_sequence ASC, c.corrected_at ASC, c.correction_id ASC`, { payment_id: paymentId });
    return (rows ?? []).map((row) => this.mapCorrection(row, String(row.operation_id)));
  }

  private mapCorrection(row: any, operationId: string): DeliveryPaymentCorrection {
    return { correction_id: String(row.correction_id), operation_id: String(row.operation_id ?? operationId), payment_id: String(row.payment_id), delivery_id: String(row.delivery_id), previous_amount: String(row.previous_amount), corrected_amount: String(row.corrected_amount), reason: String(row.reason), corrected_by: String(row.corrected_by), corrected_by_name: row.corrected_by_name || row.corrected_by_username || undefined, corrected_at: String(row.corrected_at) };
  }

  private async orderedCorrectionRows(paymentId: string): Promise<any[]> {
    const [rows] = await this.db.execute<any[]>(
      `SELECT c.correction_id, c.corrected_amount, c.corrected_at, o.correction_sequence
       FROM delivery_payment_corrections c
       LEFT JOIN delivery_payment_correction_order o ON o.correction_id=c.correction_id
       WHERE c.payment_id=? ORDER BY c.corrected_at ASC, COALESCE(o.correction_sequence, 0) ASC, c.correction_id ASC`,
      [paymentId],
    );
    return Array.isArray(rows) ? rows : [];
  }

  private ambiguousTimestampGroups(rows: any[]): any[][] {
    const groups = new Map<string, any[]>();
    for (const row of rows) {
      const key = String(row.corrected_at);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    return [...groups.values()].filter((group) => group.length > 1 && group.every((row) => row.correction_sequence == null));
  }

  private correctionOrderError(): Error {
    const error = new Error('Payment correction history has ambiguous legacy ordering and requires review.');
    (error as Error & { code?: string }).code = 'PAYMENT_CORRECTION_ORDER_REQUIRES_REVIEW';
    return error;
  }

  private assertNoAmbiguousCorrectionHistory(rows: any[]): void {
    if (this.ambiguousTimestampGroups(rows).length > 0) throw this.correctionOrderError();
  }

  private async latestCorrectionAmount(paymentId: string): Promise<string | null> {
    const rows = await this.orderedCorrectionRows(paymentId);
    const ambiguous = this.ambiguousTimestampGroups(rows);
    if (ambiguous.length > 0) {
      const latestAmbiguousTime = Math.max(...ambiguous.map((group) => new Date(String(group[0].corrected_at)).getTime()));
      const laterSequenced = rows.some((row) => row.correction_sequence != null && new Date(String(row.corrected_at)).getTime() > latestAmbiguousTime);
      if (!laterSequenced) throw this.correctionOrderError();
    }
    const latest = [...rows].sort((left, right) => {
      const time = new Date(String(right.corrected_at)).getTime() - new Date(String(left.corrected_at)).getTime();
      return time || Number(right.correction_sequence ?? 0) - Number(left.correction_sequence ?? 0) || String(right.correction_id).localeCompare(String(left.correction_id));
    })[0];
    return latest ? String(latest.corrected_amount) : null;
  }
}

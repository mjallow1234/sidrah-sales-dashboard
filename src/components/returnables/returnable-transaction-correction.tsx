'use client';

import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { correctReturnableTransaction } from '@/lib/api/returnables';
import { formatReturnableQuantity, isReturnableQuantityValid } from '@/lib/returnableQuantityFormat.mjs';

type CorrectionRow = {
  transaction_id: string;
  transaction_type: string;
  source_quantity: string | number;
  actual_received_quantity: string | number;
  related_source_quantity?: string | number | null;
  related_actual_received_quantity?: string | number | null;
};

function originalQuantity(row: CorrectionRow): string {
  return ['receipt', 'historical_receipt'].includes(row.transaction_type)
    ? String(row.actual_received_quantity ?? row.source_quantity)
    : String(row.source_quantity);
}

export function ReturnableTransactionCorrection({
  vendorId, schemeId, row, precision, unit, onComplete,
}: {
  vendorId: string; schemeId: string; row: CorrectionRow; precision: number; unit: string; onComplete: () => void;
}) {
  const client = useQueryClient();
  const original = originalQuantity(row);
  const [correctedQuantity, setCorrectedQuantity] = useState(original);
  const [reason, setReason] = useState('');
  const [attempt, setAttempt] = useState<{ operationId: string; correctedQuantity: string; reason: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const validQuantity = isReturnableQuantityValid(correctedQuantity, precision);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || reason.trim().length < 5 || !validQuantity) return;
    const operation = attempt ?? { operationId: crypto.randomUUID(), correctedQuantity: correctedQuantity.trim(), reason: reason.trim() };
    if (!attempt) setAttempt(operation);
    setPending(true);
    setError('');
    try {
      await correctReturnableTransaction(vendorId, schemeId, row.transaction_id, {
        corrected_quantity: operation.correctedQuantity,
        reason: operation.reason,
        operation_id: operation.operationId,
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: ['returnableHistory', vendorId, schemeId] }),
        client.invalidateQueries({ queryKey: ['returnableAccounts'] }),
      ]);
      onComplete();
    } catch (cause) {
      setError(cause instanceof Error ? `${cause.message} Retry with the same correction details or inspect the ledger before continuing.` : 'The correction outcome is uncertain. Retry with the same correction details or inspect the ledger before continuing.');
    } finally {
      setPending(false);
    }
  }

  const locked = pending || attempt !== null;
  return <form onSubmit={submit} className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4" aria-label="Correct Returnables transaction">
    <h3 className="font-semibold text-slate-900">Correct transaction quantity</h3>
    <div className="mt-3 grid gap-3 sm:grid-cols-3">
      <p className="text-sm">Original quantity<strong className="mt-1 block">{formatReturnableQuantity(original, precision)} {unit}</strong></p>
      <label className="text-sm">Corrected quantity<input aria-label="Corrected quantity" required type="number" min="0" step={precision > 0 ? `0.${'0'.repeat(precision - 1)}1` : '1'} value={correctedQuantity} disabled={locked} onChange={(event) => setCorrectedQuantity(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2" /></label>
      <label className="text-sm">Correction reason (required)<textarea aria-label="Correction reason" required minLength={5} maxLength={2000} value={reason} disabled={locked} onChange={(event) => setReason(event.target.value)} rows={2} className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2" /></label>
    </div>
    {!validQuantity ? <p role="alert" className="text-sm text-rose-700">Enter a valid quantity with no more than {precision} decimal places.</p> : null}
    <p className="mt-3 rounded-lg bg-white/80 p-3 text-sm">Review before confirmation: <strong>{formatReturnableQuantity(original, precision)} → {formatReturnableQuantity((attempt?.correctedQuantity ?? correctedQuantity) || '0', precision)} {unit}</strong>. The original entry remains in the ledger; this posts an audited compensating entry.</p>
    {error ? <p role="alert" className="mt-3 text-sm text-rose-700">{error}</p> : null}
    <div className="mt-3 flex gap-2">
      <button type="submit" disabled={pending || !validQuantity || reason.trim().length < 5 || (attempt !== null && (attempt.correctedQuantity !== correctedQuantity.trim() || attempt.reason !== reason.trim()))} className="rounded-xl bg-sidrah-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{pending ? 'Saving correction…' : attempt ? 'Retry same correction' : 'Confirm correction'}</button>
      <button type="button" disabled={pending} onClick={() => { void client.invalidateQueries({ queryKey: ['returnableHistory', vendorId, schemeId] }); onComplete(); }} className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold">{attempt ? 'Close and inspect history' : 'Cancel'}</button>
    </div>
  </form>;
}

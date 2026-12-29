'use client';

import { useEffect, useState } from 'react';
import { CommissionControls } from '@/components/commission/commission-controls';

export default function CommissionPageClient() {
  const [activationMode, setActivationMode] = useState('INACTIVE');
  useEffect(() => { fetch('/api/commission/activation').then(async response => { if (response.ok) setActivationMode((await response.json()).data?.current_mode ?? 'INACTIVE'); }); }, []);
  return <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6"><div className="rounded-3xl bg-white p-5 shadow-soft sm:p-7"><p className="text-xs font-semibold uppercase tracking-[.2em] text-sidrah-600">Management</p><h1 className="mt-2 text-2xl font-semibold">Commission management</h1><p className="mt-2 text-sm text-slate-600">Configure rates, review approvals, record payments and control activation. Historical records remain audit-only and are excluded from commission. Commission status: <span className="font-semibold">{activationMode}</span>.</p><CommissionControls onCommissionModeChange={setActivationMode} /></div></main>;
}

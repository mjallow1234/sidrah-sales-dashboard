'use client';

import { useAuthQuery } from '@/lib/hooks/queries';
import { TransactionHistoryDashboard } from '@/components/transactions/transaction-history-dashboard';

export default function TransactionsPage() {
  const auth = useAuthQuery();
  if (auth.isLoading) return <main className="px-4 py-8 sm:px-6 lg:px-8"><div className="mx-auto max-w-7xl rounded-3xl border border-slate-200 bg-white p-6 text-sm text-slate-600">Loading transaction history…</div></main>;
  if (auth.isError || !auth.data?.valid) return <main className="px-4 py-8 sm:px-6 lg:px-8"><div role="alert" className="mx-auto max-w-7xl rounded-3xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">Unable to verify your access to transaction history. Refresh the page or sign in again.</div></main>;
  return <TransactionHistoryDashboard role={auth.data.role as 'agent' | 'supervisor' | 'admin' | 'super_admin' | 'delivery' | 'foreman' | undefined} currentSalesRepId={auth.data.sales_rep_id} />;
}

import { notFound } from 'next/navigation';
import { getPagePermission } from '@/lib/server/pagePermissionEvaluator';
import { ReturnableReconciliation } from '@/components/returnables/returnable-reconciliation';

export default async function ReturnableReconciliationPage() {
  if (!(await getPagePermission('returnables.reconciliation.manage'))) notFound();
  return <main className="px-4 py-8 pb-24 sm:px-6 lg:px-8"><div className="mx-auto max-w-7xl space-y-6"><header><p className="text-sm uppercase tracking-[0.2em] text-sidrah-600">Administration</p><h1 className="mt-2 text-3xl font-semibold">Historical reconciliation</h1><p className="mt-2 max-w-3xl text-slate-600">Review historical source events before any opening balances are posted. Uncertain records remain exceptions for review.</p></header><ReturnableReconciliation /></div></main>;
}

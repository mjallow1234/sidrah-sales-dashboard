import { notFound } from 'next/navigation';
import { getPagePermission } from '@/lib/server/pagePermissionEvaluator';
import { ReturnableAccounts } from '@/components/returnables/returnable-accounts';

export default async function ReturnablesPage() {
  if (!(await getPagePermission('returnables.balances.view'))) notFound();
  return <main className="px-4 py-8 pb-24 sm:px-6 lg:px-8"><div className="mx-auto max-w-7xl space-y-6"><header><p className="text-sm uppercase tracking-[0.2em] text-sidrah-600">Returnable Items</p><h1 className="mt-2 text-3xl font-semibold text-slate-950">Vendor balances</h1><p className="mt-2 text-slate-600">Vendors with containers currently outstanding by tracking scheme.</p></header><ReturnableAccounts /></div></main>;
}

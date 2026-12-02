import { notFound } from 'next/navigation';
import { getPagePermission } from '@/lib/server/pagePermissionEvaluator';
import { ReturnableSchemeManager } from '@/components/returnables/returnable-scheme-manager';

export default async function ReturnableSchemesPage() {
  if (!(await getPagePermission('returnables.schemes.manage'))) notFound();
  return <main className="px-4 py-8 pb-24 sm:px-6 lg:px-8"><div className="mx-auto max-w-6xl space-y-6"><header><p className="text-sm uppercase tracking-[0.2em] text-sidrah-600">Administration</p><h1 className="mt-2 text-3xl font-semibold">Tracking schemes</h1><p className="mt-2 text-slate-600">Published changes create a new immutable scheme version.</p></header><ReturnableSchemeManager /></div></main>;
}

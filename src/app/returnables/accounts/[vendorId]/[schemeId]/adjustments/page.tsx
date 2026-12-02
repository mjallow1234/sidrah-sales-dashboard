import { notFound } from 'next/navigation';
import { getPagePermission } from '@/lib/server/pagePermissionEvaluator';
import { ReturnableAdminAdjustments } from '@/components/returnables/returnable-admin-adjustments';

export default async function ReturnableAdminAdjustmentsPage({ params }: { params: Promise<{ vendorId: string; schemeId: string }> }) {
  if (!(await getPagePermission('returnables.adjustments.manage'))) notFound();
  const { vendorId, schemeId } = await params;
  return <main className="px-4 py-8 pb-24 sm:px-6 lg:px-8"><div className="mx-auto max-w-7xl space-y-6"><ReturnableAdminAdjustments vendorId={vendorId} schemeId={schemeId} /></div></main>;
}

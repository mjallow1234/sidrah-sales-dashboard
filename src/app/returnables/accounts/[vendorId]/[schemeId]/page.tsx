import { notFound } from 'next/navigation';
import { getPagePermission } from '@/lib/server/pagePermissionEvaluator';
import { ReturnableAccountDetail } from '@/components/returnables/returnable-account-detail';

export default async function ReturnableAccountPage({ params }: { params: Promise<{ vendorId: string; schemeId: string }> }) {
  if (!(await getPagePermission('returnables.history.view'))) notFound();
  const { vendorId, schemeId } = await params;
  return <main className="px-4 py-8 pb-24 sm:px-6 lg:px-8"><div className="mx-auto max-w-7xl space-y-6"><ReturnableAccountDetail vendorId={vendorId} schemeId={schemeId} /></div></main>;
}

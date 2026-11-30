import { notFound } from 'next/navigation';
import { ReportsShell } from '@/components/reports/reports-shell';
import { getPagePermission } from '@/lib/server/pagePermissionEvaluator';
import { isAdminRole } from '@/lib/authorization';

export default async function ReportsPage() {
  const session = await getPagePermission('reports.view');
  if (!session) notFound();
  return <ReportsShell canManageHistoricalValuation={isAdminRole(session.role)} />;
}

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { isAdminRole } from '@/lib/authorization';
import { verifySession } from '@/lib/session';
import CommissionPageClient from './client-page';

export default async function CommissionPage() {
  const token = (await cookies()).get('sidrah_session')?.value;
  if (!token) redirect('/login');
  const session = await verifySession(token);
  if (!session.valid) redirect('/login');
  if (!isAdminRole(session.role)) redirect('/my-commission');
  return <CommissionPageClient />;
}

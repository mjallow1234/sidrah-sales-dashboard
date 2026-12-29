import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { isAdminRole } from '@/lib/authorization';
import { verifySession } from '@/lib/session';
import CompanyCommissionOverview from './company-overview-client';
import PersonalCommissionClient from './personal-commission-client';

export default async function MyCommissionPage() {
  const token = (await cookies()).get('sidrah_session')?.value;
  if (!token) redirect('/login');
  const session = await verifySession(token);
  if (!session.valid) redirect('/login');
  return isAdminRole(session.role) ? <CompanyCommissionOverview /> : <PersonalCommissionClient />;
}

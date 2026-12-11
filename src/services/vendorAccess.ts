import { isAgentRole } from '@/lib/authorization';
import { ServiceError } from './errors';

export function assertAgentCanOperateVendor(input: {
  actorRole?: string;
  actorSalesRepId?: string | null;
  vendorSalesRepId?: string | null;
}): void {
  if (!isAgentRole(input.actorRole)) return;
  if (input.vendorSalesRepId && input.vendorSalesRepId !== input.actorSalesRepId) {
    throw new ServiceError('This vendor is assigned to another sales agent and is read-only for you.', 403);
  }
}

export function agentCanOperateVendor(input: {
  role?: string;
  salesRepId?: string | null;
  vendorSalesRepId?: string | null;
}): boolean {
  return !isAgentRole(input.role) || !input.vendorSalesRepId || input.vendorSalesRepId === input.salesRepId;
}

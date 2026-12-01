const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function validateDate(value, name) {
  if (!value) return undefined;
  if (!DATE_PATTERN.test(value)) throw new TypeError(`${name} must use YYYY-MM-DD.`);
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new TypeError(`${name} must be a valid calendar date.`);
  }
  return value;
}

function optionalId(value, name) {
  if (!value) return undefined;
  if (!ID_PATTERN.test(value)) throw new TypeError(`${name} is invalid.`);
  return value;
}

export function parseTransactionHistoryFilters(searchParams) {
  const pageValue = Number(searchParams.get('page') ?? '1');
  const pageSizeValue = Number(searchParams.get('pageSize') ?? '50');
  if (!Number.isSafeInteger(pageValue) || pageValue < 1 || pageValue > 1_000_000) throw new TypeError('Page must be a positive integer within the supported range.');
  if (!Number.isInteger(pageSizeValue) || pageSizeValue < 1 || pageSizeValue > 100) throw new TypeError('Page size must be between 1 and 100.');
  const startDate = validateDate(searchParams.get('startDate') ?? '', 'Start date');
  const endDate = validateDate(searchParams.get('endDate') ?? '', 'End date');
  if (startDate && endDate && startDate > endDate) throw new TypeError('Start date must not be after end date.');
  const type = searchParams.get('type') || 'all';
  const status = searchParams.get('status') || 'all';
  if (!['all', 'visit', 'supply'].includes(type)) throw new TypeError('Transaction type is invalid.');
  if (!['all', 'active', 'reversed'].includes(status)) throw new TypeError('Transaction status is invalid.');
  const search = (searchParams.get('search') || '').trim();
  if (search.length > 120) throw new TypeError('Search text must be 120 characters or fewer.');
  return {
    page: pageValue,
    pageSize: pageSizeValue,
    startDate,
    endDate,
    productId: optionalId(searchParams.get('productId') || '', 'Product ID'),
    vendorId: optionalId(searchParams.get('vendorId') || '', 'Customer/vendor ID'),
    salesRepId: optionalId(searchParams.get('salesRepId') || '', 'Sales representative ID'),
    type,
    status,
    search,
  };
}

export function buildTransactionHistoryPagination(page, pageSize) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) throw new TypeError('Page is outside the supported range.');
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new TypeError('Page size must be between 1 and 100.');
  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset)) throw new TypeError('Pagination offset is outside the supported range.');
  // MySQL 8 rejects bound parameters for LIMIT/OFFSET through the current mysql2
  // prepared-statement path. These literals are safe because both are validated integers.
  return `LIMIT ${pageSize} OFFSET ${offset}`;
}

export function resolveTransactionHistoryScope(role, sessionSalesRepId, requestedSalesRepId) {
  if (role === 'agent') {
    if (!sessionSalesRepId) return { allowed: false };
    if (requestedSalesRepId && requestedSalesRepId !== sessionSalesRepId) return { allowed: false };
    return { allowed: true, ownerSalesRepId: sessionSalesRepId };
  }
  if (role === 'admin' || role === 'super_admin' || role === 'supervisor') {
    return { allowed: true, ownerSalesRepId: undefined };
  }
  return { allowed: false };
}

export function buildTransactionHistoryWhere(filters, ownerSalesRepId) {
  const conditions = [];
  const params = [];
  if (ownerSalesRepId) {
    conditions.push('vl.sales_rep_id = ?');
    params.push(ownerSalesRepId);
  }
  if (filters.startDate) { conditions.push('vl.date >= ?'); params.push(filters.startDate); }
  if (filters.endDate) { conditions.push('vl.date <= ?'); params.push(filters.endDate); }
  if (filters.productId) { conditions.push('vl.product_id = ?'); params.push(filters.productId); }
  if (filters.vendorId) { conditions.push('vl.vendor_id = ?'); params.push(filters.vendorId); }
  if (filters.salesRepId) { conditions.push('vl.sales_rep_id = ?'); params.push(filters.salesRepId); }
  if (filters.type === 'supply') conditions.push("LOWER(vl.payment_method) = 'supply'");
  if (filters.type === 'visit') conditions.push("LOWER(vl.payment_method) <> 'supply'");
  if (filters.status === 'active') conditions.push('COALESCE(vl.is_reversed, 0) = 0');
  if (filters.status === 'reversed') conditions.push('COALESCE(vl.is_reversed, 0) <> 0');
  if (filters.search) {
    const value = `%${filters.search.replace(/[\\%_]/g, '\\$&')}%`;
    conditions.push(`(v.vendor_name LIKE ? ESCAPE '\\\\' OR v.vendor_id LIKE ? ESCAPE '\\\\' OR p.product_name LIKE ? ESCAPE '\\\\' OR p.product_id LIKE ? ESCAPE '\\\\' OR vl.visit_id LIKE ? ESCAPE '\\\\' OR vl.payment_reference LIKE ? ESCAPE '\\\\' OR vl.client_transaction_id LIKE ? ESCAPE '\\\\')`);
    params.push(value, value, value, value, value, value, value);
  }
  return { whereSql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', params };
}

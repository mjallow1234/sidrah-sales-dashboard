import { randomUUID } from 'crypto';
import { getPool, transaction } from '@/lib/db';
import { isAdminRole, type AppUserRole } from '@/lib/authorization';
import type { FormDefinition, FormFieldDefinition, FormFieldType } from '@/lib/types/forms';
import { FormDefinitionRepository } from '@/repositories/FormDefinitionRepository';
import { ValidationError, NotFoundError } from './errors';
import type { RepositoryDbClient } from '@/repositories/types';

export const VENDOR_LOCATION_FORM_KEY = 'vendor-location';

const fieldTypes = new Set<string>(['short_text','long_text','number','phone','email','date','dropdown','radio','checkboxes','yes_no']);
const statuses = new Set(['draft','published','archived']);
const crmLeadFieldTypes: Record<string, Set<string>> = {
  lead_name: new Set(['short_text']), phone: new Set(['short_text', 'phone']), location: new Set(['short_text']),
  business_type: new Set(['short_text', 'dropdown']), lead_source: new Set(['short_text', 'dropdown']),
  captured_at: new Set(['date']), status: new Set(['dropdown']), next_follow_up_date: new Set(['date']), notes: new Set(['long_text', 'short_text']),
};
const crmLeadStatusOptions = ['new', 'follow_up_required', 'converted', 'not_interested', 'lost'];
const id = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const clean = (value: unknown, name: string, required = false): string | null => { if (value == null || String(value).trim() === '') { if (required) throw new ValidationError(`${name} is required.`); return null; } return String(value).trim(); };
function assertAdmin(role: AppUserRole | string | undefined): void { if (!isAdminRole(role)) throw new Error('Forbidden'); }
function normalizeFields(input: unknown, allowEmptyDropdown = false): Array<Omit<FormFieldDefinition, 'field_id' | 'order_index'> & { field_id?: string; order_index?: number }> {
  if (!Array.isArray(input)) throw new ValidationError('fields must be an array.');
  const keys = new Set<string>();
  return input.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new ValidationError(`Field ${index + 1} is invalid.`);
    const value = raw as Record<string, unknown>;
    const fieldType = String(value.field_type ?? '');
    if (!fieldTypes.has(fieldType)) throw new ValidationError(`Field ${index + 1} has an unsupported type.`);
    const label = clean(value.label, `Field ${index + 1} label`, true)!;
    const fieldKey = clean(value.field_key, `Field ${index + 1} key`, true)!.replace(/[^a-zA-Z0-9_-]/g, '_');
    if (keys.has(fieldKey)) throw new ValidationError(`Field key ${fieldKey} is duplicated.`);
    keys.add(fieldKey);
    const options = Array.isArray(value.options) ? value.options.map(String).map(v => v.trim()).filter(Boolean) : [];
    if ((fieldType === 'dropdown' || fieldType === 'radio' || fieldType === 'checkboxes') && options.length === 0 && !allowEmptyDropdown) throw new ValidationError(`${label} requires at least one option.`);
    return { field_id: value.field_id ? String(value.field_id) : undefined, field_key: fieldKey, field_type: fieldType as FormFieldType, label, is_required: Boolean(value.is_required), placeholder: clean(value.placeholder, 'placeholder'), help_text: clean(value.help_text, 'help text'), options, is_protected: Boolean(value.is_protected), system_key: clean(value.system_key, 'system key'), order_index: index };
  });
}
async function writeFields(repo: FormDefinitionRepository, versionId: string, fields: ReturnType<typeof normalizeFields>) { for (let i = 0; i < fields.length; i += 1) { const field = fields[i]; await repo.createField({ field_id: id('FIELD'), form_version_id: versionId, field_key: field.field_key, field_type: field.field_type, label: field.label, order_index: i, is_required: field.is_required, placeholder: field.placeholder ?? null, help_text: field.help_text ?? null, options_json: field.options?.length ? JSON.stringify(field.options) : null, is_protected: field.is_protected, system_key: field.system_key ?? null }); } }

async function ensureVendorLocationForm(): Promise<void> {
  const pool = getPool();
  try { await new FormDefinitionRepository(pool).findByKey(VENDOR_LOCATION_FORM_KEY); return; } catch { /* first access on an existing installation */ }
  const [admins] = await pool.execute<any[]>("SELECT user_id FROM app_users WHERE role IN ('admin','super_admin') AND status = 'active' ORDER BY user_id LIMIT 1");
  if (!admins.length) throw new ValidationError('No active administrator is available to initialize Vendor Locations.');
  const actor = String(admins[0].user_id); const timestamp = now(); const formId = id('FORM'); const versionId = id('FORMV');
  await transaction(async connection => {
    const repo = new FormDefinitionRepository(connection);
    try { await repo.findByKey(VENDOR_LOCATION_FORM_KEY); return; } catch { /* another request may have initialized it */ }
    await repo.createDefinition({ form_id: formId, form_key: VENDOR_LOCATION_FORM_KEY, name: 'Vendor Locations', description: 'Approved locations available for future vendor selection.', form_type: 'vendor_location', status: 'published', created_by: actor, updated_by: actor, created_at: timestamp, updated_at: timestamp });
    await repo.createVersion({ form_version_id: versionId, form_id: formId, version_number: 1, status: 'published', created_by: actor, created_at: timestamp, published_at: timestamp });
    await repo.createField({ field_id: id('FIELD'), form_version_id: versionId, field_key: 'location', field_type: 'dropdown', label: 'Vendor Location', order_index: 0, is_required: true, placeholder: 'Select a location', help_text: 'Only published options are available for new or changed vendor locations.', options_json: null, is_protected: true, system_key: 'location' });
  });
}

function validateVendorLocationFields(fields: ReturnType<typeof normalizeFields>): void {
  if (fields.length !== 1 || fields[0].field_key !== 'location' || fields[0].system_key !== 'location' || fields[0].field_type !== 'dropdown' || !fields[0].is_required || !fields[0].is_protected) throw new ValidationError('Vendor Location configuration must keep its protected required dropdown field.');
  if (new Set(fields[0].options ?? []).size !== (fields[0].options ?? []).length) throw new ValidationError('Vendor Location options must be unique.');
}

export async function getPublishedVendorLocationOptions(db: RepositoryDbClient = getPool()): Promise<string[]> {
  let form: FormDefinition;
  try { form = await new FormDefinitionRepository(db).findByKey(VENDOR_LOCATION_FORM_KEY); } catch {
    await ensureVendorLocationForm();
    form = await new FormDefinitionRepository(db).findByKey(VENDOR_LOCATION_FORM_KEY);
  }
  const field = form.published?.fields.find(item => item.system_key === 'location' || item.field_key === 'location');
  return field?.options ?? [];
}

export async function getVendorLocationConfiguration(): Promise<{ configured: string[]; historical: string[] }> {
  await ensureVendorLocationForm();
  const configured = await getPublishedVendorLocationOptions();
  const [rows] = await getPool().execute<any[]>("SELECT DISTINCT TRIM(location) AS location FROM vendors WHERE location IS NOT NULL AND TRIM(location) <> '' ORDER BY location");
  return { configured, historical: rows.map(row => String(row.location)).filter(location => !configured.includes(location)) };
}

export async function listExistingVendorLocations(search?: unknown): Promise<Array<{ location: string; vendor_count: number }>> {
  const value = typeof search === 'string' ? search.trim() : '';
  const [rows] = await getPool().execute<any[]>(`SELECT location, COUNT(*) AS vendor_count FROM vendors WHERE location IS NOT NULL AND location <> '' ${value ? 'AND location LIKE ?' : ''} GROUP BY location ORDER BY location ASC`, value ? [`%${value}%`] : []);
  return rows.map(row => ({ location: String(row.location), vendor_count: Number(row.vendor_count ?? 0) }));
}

export interface VendorLocationCorrection {
  vendor_id: string;
  vendor_name: string;
  current_location: string;
  new_location: string;
}

async function findLocationCorrectionVendors(connection: any, sourceLocations: string[], targetLocation: string, lock = false): Promise<VendorLocationCorrection[]> {
  const placeholders = sourceLocations.map(() => '?').join(',');
  const [rows] = await connection.execute(`SELECT vendor_id, vendor_name, location FROM vendors WHERE location IN (${placeholders}) AND location <> ? ORDER BY location ASC, vendor_id ASC${lock ? ' FOR UPDATE' : ''}`, [...sourceLocations, targetLocation]);
  return (rows as any[]).map((row: any) => ({ vendor_id: String(row.vendor_id), vendor_name: String(row.vendor_name), current_location: String(row.location), new_location: targetLocation }));
}

async function validateLocationCorrectionTarget(connection: any, targetLocation: string): Promise<void> {
  const options = await getPublishedVendorLocationOptions(connection);
  if (!options.length) throw new ValidationError('Publish at least one Vendor Location before correcting locations.');
  if (!options.includes(targetLocation)) throw new ValidationError('Select a published Vendor Location as the correction target.');
}

async function assertVendorLocationForm(formId: string, connection: any): Promise<void> {
  const form = await new FormDefinitionRepository(connection).findById(formId);
  if (form.form_key !== VENDOR_LOCATION_FORM_KEY) throw new ValidationError('Location corrections are only available for the protected Vendor Location configuration.');
}

export async function previewVendorLocationCorrection(formId: string, sourceLocations: unknown, targetLocation: unknown, role: AppUserRole | string | undefined): Promise<VendorLocationCorrection[]> {
  assertAdmin(role);
  const sources = Array.isArray(sourceLocations) ? [...new Set(sourceLocations.map(value => String(value)).filter(Boolean))] : [];
  const target = typeof targetLocation === 'string' ? targetLocation : '';
  if (!sources.length) throw new ValidationError('Select at least one existing location to correct.');
  if (!target) throw new ValidationError('Select a published correction target.');
  return transaction(async connection => { await assertVendorLocationForm(formId, connection); await validateLocationCorrectionTarget(connection, target); return findLocationCorrectionVendors(connection, sources, target); });
}

export async function correctVendorLocations(formId: string, sourceLocations: unknown, targetLocation: unknown, actor: string, role: AppUserRole | string | undefined): Promise<VendorLocationCorrection[]> {
  assertAdmin(role);
  const sources = Array.isArray(sourceLocations) ? [...new Set(sourceLocations.map(value => String(value)).filter(Boolean))] : [];
  const target = typeof targetLocation === 'string' ? targetLocation : '';
  if (!sources.length) throw new ValidationError('Select at least one existing location to correct.');
  if (!target) throw new ValidationError('Select a published correction target.');
  return transaction(async connection => {
    await assertVendorLocationForm(formId, connection);
    await validateLocationCorrectionTarget(connection, target);
    const vendors = await findLocationCorrectionVendors(connection, sources, target, true);
    if (!vendors.length) throw new ValidationError('No affected vendors were found.');
    const placeholders = vendors.map(() => '?').join(',');
    const timestamp = now();
    await connection.execute(`UPDATE vendors SET location = ? WHERE vendor_id IN (${placeholders})`, [target, ...vendors.map(vendor => vendor.vendor_id)]);
    const auditId = id('VLC');
    await connection.execute(`INSERT INTO transaction_journal (transaction_id, timestamp, endpoint, stage, status, payload, completed, actor, duration_ms) VALUES (?, ?, ?, ?, 'success', ?, TRUE, ?, 0)`, [auditId, timestamp, '/api/form-definitions/vendor-location/correct-locations', 'bulk_location_correction', JSON.stringify({ source_locations: sources, target_location: target, vendors }), actor]);
    return vendors;
  });
}

export async function importExistingVendorLocations(formId: string, locations: unknown, actor: string, role: AppUserRole | string | undefined): Promise<FormDefinition> {
  assertAdmin(role);
  if (!Array.isArray(locations) || locations.length === 0) throw new ValidationError('Select at least one existing location.');
  const requested = [...new Set(locations.map(value => String(value)))];
  const timestamp = now();
  await transaction(async connection => {
    const repo = new FormDefinitionRepository(connection);
    const current = await repo.findById(formId);
    if (current.form_key !== VENDOR_LOCATION_FORM_KEY) throw new ValidationError('Locations can only be imported into the protected Vendor Location configuration.');
    const placeholders = requested.map(() => '?').join(',');
    const [rows] = await connection.execute<any[]>(`SELECT location FROM vendors WHERE location IN (${placeholders}) GROUP BY location`, requested);
    const existing = rows.map(row => String(row.location));
    if (!existing.length) throw new ValidationError('None of the selected locations still exist.');
    const source = current.draft ?? current.published;
    const currentField = source?.fields.find(field => field.field_key === 'location');
    const options = [...new Set([...(currentField?.options ?? []), ...existing])].sort((a, b) => a.localeCompare(b));
    let draft = current.draft;
    if (!draft) {
      const versionId = id('FORMV');
      await repo.createVersion({ form_version_id: versionId, form_id: formId, version_number: (current.versions[0]?.version_number ?? 0) + 1, status: 'draft', created_by: actor, created_at: timestamp });
      draft = { form_version_id: versionId, form_id: formId, version_number: (current.versions[0]?.version_number ?? 0) + 1, status: 'draft', fields: [], created_at: timestamp };
    }
    await repo.deleteDraftFields(draft.form_version_id);
    await writeFields(repo, draft.form_version_id, [{ field_id: currentField?.field_id, field_key: 'location', field_type: 'dropdown', label: currentField?.label ?? 'Vendor Location', order_index: 0, is_required: true, placeholder: currentField?.placeholder ?? 'Select a location', help_text: currentField?.help_text ?? 'Only published options are available for new or changed vendor locations.', options, is_protected: true, system_key: 'location' }]);
    await repo.updateDefinition(formId, { name: current.name, description: current.description ?? null, status: 'draft', updated_by: actor, updated_at: timestamp });
  });
  return new FormDefinitionRepository(getPool()).findById(formId);
}

export async function listForms(role: AppUserRole | string | undefined): Promise<FormDefinition[]> { assertAdmin(role); await ensureVendorLocationForm(); return new FormDefinitionRepository(getPool()).list(); }
export async function getForm(formId: string, role: AppUserRole | string | undefined): Promise<FormDefinition> { assertAdmin(role); return new FormDefinitionRepository(getPool()).findById(formId); }
export async function createForm(payload: { name?: unknown; form_key?: unknown; description?: unknown; fields?: unknown }, actor: string, role: AppUserRole | string | undefined): Promise<FormDefinition> {
  assertAdmin(role); const name = clean(payload.name, 'name', true)!; const key = clean(payload.form_key, 'form_key', true)!.toLowerCase().replace(/[^a-z0-9_-]/g, '-'); if (key === 'crm-lead' || key === VENDOR_LOCATION_FORM_KEY) throw new ValidationError('This protected form identity is managed by the platform.'); const fields = normalizeFields(payload.fields ?? []); const timestamp = now(); const formId = id('FORM'); const versionId = id('FORMV');
  await transaction(async connection => { const repo = new FormDefinitionRepository(connection); await repo.createDefinition({ form_id: formId, form_key: key, name, description: clean(payload.description, 'description'), form_type: 'standalone', status: 'draft', created_by: actor, updated_by: actor, created_at: timestamp, updated_at: timestamp }); await repo.createVersion({ form_version_id: versionId, form_id: formId, version_number: 1, status: 'draft', created_by: actor, created_at: timestamp }); await writeFields(repo, versionId, fields); });
  return new FormDefinitionRepository(getPool()).findById(formId);
}
export async function saveDraft(formId: string, payload: { name?: unknown; description?: unknown; fields?: unknown }, actor: string, role: AppUserRole | string | undefined): Promise<FormDefinition> {
  assertAdmin(role); const current = await new FormDefinitionRepository(getPool()).findById(formId); const fields = normalizeFields(payload.fields ?? [], current.form_key === VENDOR_LOCATION_FORM_KEY); const timestamp = now(); await transaction(async connection => { const repo = new FormDefinitionRepository(connection); const lockedCurrent = await repo.findById(formId); if (lockedCurrent.form_key === 'crm-lead') validateCrmLeadFields(fields); if (lockedCurrent.form_key === VENDOR_LOCATION_FORM_KEY) validateVendorLocationFields(fields); let draft = lockedCurrent.draft; if (!draft) { const source = lockedCurrent.published; const versionNumber = (lockedCurrent.versions[0]?.version_number ?? 0) + 1; const versionId = id('FORMV'); await repo.createVersion({ form_version_id: versionId, form_id: formId, version_number: versionNumber, status: 'draft', created_by: actor, created_at: timestamp }); draft = { form_version_id: versionId, form_id: formId, version_number: versionNumber, status: 'draft', fields: source?.fields ?? [], created_at: timestamp }; }
    await repo.deleteDraftFields(draft.form_version_id); await writeFields(repo, draft.form_version_id, fields); await repo.updateDefinition(formId, { name: clean(payload.name, 'name', true)!, description: clean(payload.description, 'description'), status: 'draft', updated_by: actor, updated_at: timestamp }); }); return new FormDefinitionRepository(getPool()).findById(formId);
}
export async function publishForm(formId: string, actor: string, role: AppUserRole | string | undefined): Promise<FormDefinition> {
  assertAdmin(role);
  const timestamp = now();
  await transaction(async connection => {
    const repo = new FormDefinitionRepository(connection);
    const form = await repo.findById(formId);
    if (!form.draft) throw new ValidationError('A draft version is required before publishing.');
    if (form.form_key === VENDOR_LOCATION_FORM_KEY) {
      const field = form.draft.fields.find(item => item.field_key === 'location');
      if (!field?.options?.length) throw new ValidationError('Add at least one Vendor Location before publishing.');
      validateVendorLocationFields(form.draft.fields);
    }
    await repo.archivePublished(formId);
    await repo.updateVersion(form.draft.form_version_id, 'published', timestamp);
    await repo.updateDefinition(formId, { name: form.name, description: form.description ?? null, status: 'published', updated_by: actor, updated_at: timestamp });
  });
  return new FormDefinitionRepository(getPool()).findById(formId);
}
export async function getPublishedForm(formKey: string): Promise<FormDefinition> { const form = await new FormDefinitionRepository(getPool()).findByKey(formKey); if (!form.published) throw new NotFoundError('Published form', formKey); return form; }

function validateCrmLeadFields(fields: ReturnType<typeof normalizeFields>): void {
  const seen = new Set<string>();
  for (const field of fields) {
    const key = field.system_key ?? field.field_key;
    if (!Object.prototype.hasOwnProperty.call(crmLeadFieldTypes, key) || field.field_key !== key || field.system_key !== key) throw new ValidationError(`Unsupported CRM Lead system key: ${key}.`);
    if (seen.has(key)) throw new ValidationError(`CRM Lead field ${key} is duplicated.`);
    seen.add(key);
    if (!crmLeadFieldTypes[key].has(field.field_type)) throw new ValidationError(`Field ${key} does not support type ${field.field_type}.`);
    if (key === 'lead_name' || key === 'captured_at' || key === 'status') {
      if (!field.is_required) throw new ValidationError(`${key} must remain required.`);
    }
    if (key === 'status') {
      if (JSON.stringify(field.options ?? []) !== JSON.stringify(crmLeadStatusOptions)) throw new ValidationError('CRM Lead status options are fixed.');
    }
    if (field.field_type === 'dropdown' && !(field.options?.length)) throw new ValidationError(`${key} requires at least one option.`);
  }
  if (!seen.has('lead_name')) throw new ValidationError('CRM Lead name cannot be disabled.');
  if (!seen.has('captured_at')) throw new ValidationError('CRM Lead capture date cannot be disabled.');
  if (!seen.has('status')) throw new ValidationError('CRM Lead status cannot be disabled.');
}

export async function submitForm(formKey: string, payload: Record<string, unknown>, actor: string): Promise<void> {
  const form = await getPublishedForm(formKey);
  const version = form.published!;
  for (const field of version.fields) {
    const value = payload[field.field_key];
    if (field.is_required && (value == null || value === '' || Array.isArray(value) && value.length === 0)) throw new ValidationError(`${field.label} is required.`);
    if (value != null && field.field_type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) throw new ValidationError(`${field.label} must be a number.`);
    if (value != null && ['dropdown', 'radio', 'yes_no'].includes(field.field_type) && !(field.options ?? []).includes(String(value))) throw new ValidationError(`${field.label} has an invalid option.`);
  }
  await new FormDefinitionRepository(getPool()).createSubmission({ submission_id: id('SUB'), form_id: form.form_id, form_version_id: version.form_version_id, submitted_by: actor, payload_json: JSON.stringify(payload), submitted_at: now() });
}

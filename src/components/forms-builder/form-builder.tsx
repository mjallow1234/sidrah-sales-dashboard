'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { FormDefinition, FormFieldDefinition, FormFieldType } from '@/lib/types/forms';
import { useCreateFormDefinitionMutation, useFormDefinitionQuery, usePublishFormMutation, useSaveFormDraftMutation } from '@/lib/hooks/formDefinitionQueries';

const types: Array<[FormFieldType, string]> = [['short_text','Short text'],['long_text','Long text'],['number','Number'],['phone','Phone'],['email','Email'],['date','Date'],['dropdown','Dropdown'],['radio','Radio buttons'],['checkboxes','Checkboxes'],['yes_no','Yes/No']];
type Editable = Omit<FormFieldDefinition, 'field_id' | 'order_index'> & { field_id?: string; order_index?: number };
const blank = (): Editable => ({ field_key: `field_${Date.now()}`, field_type: 'short_text', label: 'New field', is_required: false, placeholder: '', help_text: '', options: [], is_protected: false, system_key: null });

function Editor({ definition }: { definition?: FormDefinition }) {
  const router = useRouter();
  const create = useCreateFormDefinitionMutation();
  const save = useSaveFormDraftMutation(definition?.form_id ?? '');
  const publish = usePublishFormMutation(definition?.form_id ?? '');
  const isLeadForm = definition?.form_key === 'crm-lead';
  const isVendorLocation = definition?.form_key === 'vendor-location';
  const [name, setName] = useState(definition?.name ?? '');
  const [key, setKey] = useState(definition?.form_key ?? '');
  const [description, setDescription] = useState(definition?.description ?? '');
  const [fields, setFields] = useState<Editable[]>([]);
  const [message, setMessage] = useState('');
  const [existingLocations, setExistingLocations] = useState<Array<{ location: string; vendor_count: number }> | null>(null);
  const [selectedLocations, setSelectedLocations] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);

  useEffect(() => { const source = definition?.draft ?? definition?.published; if (source) setFields(source.fields.map(field => ({ ...field }))); }, [definition]);
  const update = (index: number, patch: Partial<Editable>) => setFields(current => current.map((field, i) => i === index ? { ...field, ...patch } : field));
  const loadExistingLocations = async () => {
    setMessage('');
    try { const response = await fetch(`/api/form-definitions/${definition?.form_id}/existing-locations`); const body = await response.json(); if (!response.ok) throw new Error(body.message || 'Unable to load existing locations.'); setExistingLocations(body.data ?? []); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to load existing locations.'); }
  };
  const toggleLocation = (location: string) => setSelectedLocations(current => { const next = new Set(current); if (next.has(location)) next.delete(location); else next.add(location); return next; });
  const selectAllLocations = () => setSelectedLocations(new Set((existingLocations ?? []).map(item => item.location)));
  const importLocations = async () => {
    if (!definition || selectedLocations.size === 0) return;
    setImporting(true); setMessage('');
    try {
      const response = await fetch(`/api/form-definitions/${definition.form_id}/import-locations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locations: [...selectedLocations] }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.message || 'Unable to import locations.');
      setExistingLocations(null); setSelectedLocations(new Set()); setMessage('Existing locations added to the draft. Publish the version to make them available for selection.');
      window.location.reload();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to import locations.'); }
    finally { setImporting(false); }
  };
  async function submit(event: React.FormEvent) { event.preventDefault(); setMessage(''); try { const payload = { name, form_key: key, description, fields }; if (definition) await save.mutateAsync(payload); else { const created = await create.mutateAsync(payload); router.push(`/forms/${created.form_id}`); return; } setMessage('Draft saved.'); } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to save draft.'); } }

  return <form onSubmit={submit} className="space-y-5 rounded-3xl border border-slate-200 bg-white p-6 shadow-soft">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-sm uppercase tracking-[0.2em] text-sidrah-500">Form Builder</p><h1 className="mt-1 text-2xl font-semibold">{definition ? 'Edit form' : 'New form'}</h1>{isLeadForm ? <p className="mt-1 text-sm text-slate-600">System CRM Lead form. Field keys are protected.</p> : null}{isVendorLocation ? <p className="mt-1 text-sm text-slate-600">Protected Vendor Location options. Only published options are offered for future vendor selection.</p> : null}</div>{definition?.published && !isVendorLocation ? <Link className="rounded-2xl border px-4 py-2 text-sm" href={`/forms/live/${definition.form_key}`}>Open live form</Link> : null}</div>
    <label className="block text-sm">Form name<input required readOnly={isVendorLocation} value={name} onChange={e => setName(e.target.value)} className="mt-1 w-full rounded-2xl border p-3" /></label>
    {!definition ? <label className="block text-sm">Form key<input required value={key} onChange={e => setKey(e.target.value)} placeholder="customer-feedback" className="mt-1 w-full rounded-2xl border p-3" /></label> : null}
    <label className="block text-sm">Description<textarea value={description} onChange={e => setDescription(e.target.value)} className="mt-1 w-full rounded-2xl border p-3" /></label>
    {isVendorLocation ? <section className="space-y-3 rounded-2xl border border-sidrah-200 bg-sidrah-50 p-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">Import Existing Locations</h2><p className="text-sm text-slate-600">Import exact stored values without renaming or merging them.</p></div><button type="button" onClick={loadExistingLocations} className="rounded-2xl bg-white px-4 py-2 text-sm font-semibold text-sidrah-700">{existingLocations ? 'Refresh list' : 'Show existing locations'}</button></div>{existingLocations ? <>{existingLocations.length ? <><div className="flex items-center justify-between text-sm"><button type="button" onClick={selectAllLocations} className="font-semibold text-sidrah-700">Select All</button><span>{selectedLocations.size} selected</span></div><div className="max-h-64 space-y-2 overflow-y-auto">{existingLocations.map(item => <label key={item.location} className="flex items-center gap-3 rounded-xl bg-white p-3 text-sm"><input type="checkbox" checked={selectedLocations.has(item.location)} onChange={() => toggleLocation(item.location)} /><span className="flex-1">{item.location}</span><span className="text-slate-500">{item.vendor_count} vendor{item.vendor_count === 1 ? '' : 's'}</span></label>)}</div><button type="button" onClick={importLocations} disabled={!selectedLocations.size || importing} className="rounded-2xl bg-sidrah-500 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{importing ? 'Importing…' : 'Import Selected'}</button></> : <p className="text-sm text-slate-600">No existing locations found.</p>}</> : null}</section> : null}
    <div className="space-y-3"><div className="flex items-center justify-between"><h2 className="font-semibold">Fields</h2>{!isLeadForm && !isVendorLocation ? <button type="button" onClick={() => setFields(current => [...current, blank()])} className="rounded-2xl bg-sidrah-500 px-3 py-2 text-sm font-semibold text-white">+ Add field</button> : null}</div>{fields.map((field, index) => <div key={field.field_id ?? field.field_key} className="rounded-2xl border p-4"><div className="grid gap-3 md:grid-cols-2"><label className="text-sm">Label<input readOnly={isVendorLocation} value={field.label} onChange={e => update(index, { label: e.target.value })} className="mt-1 w-full rounded-xl border p-2" /></label><label className="text-sm">{isLeadForm || isVendorLocation ? 'System key (protected)' : 'Field key'}<input readOnly={isLeadForm || isVendorLocation} value={field.field_key} onChange={e => update(index, { field_key: e.target.value })} className="mt-1 w-full rounded-xl border bg-slate-50 p-2" /></label><label className="text-sm">Type<select disabled={isVendorLocation} value={field.field_type} onChange={e => update(index, { field_type: e.target.value as FormFieldType })} className="mt-1 w-full rounded-xl border p-2">{types.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label className="text-sm">Placeholder<input value={field.placeholder ?? ''} onChange={e => update(index, { placeholder: e.target.value })} className="mt-1 w-full rounded-xl border p-2" /></label></div><label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={field.is_required} disabled={isLeadForm || isVendorLocation} onChange={e => update(index, { is_required: e.target.checked })} /> Required{isLeadForm || isVendorLocation ? <span className="text-xs text-slate-500">(required by system)</span> : null}</label>{['dropdown','radio','checkboxes'].includes(field.field_type) ? <label className="mt-3 block text-sm">Options, one per line<textarea value={(field.options ?? []).join('\n')} readOnly={isLeadForm && field.system_key === 'status'} onChange={e => update(index, { options: e.target.value.split('\n') })} className="mt-1 w-full rounded-xl border p-2" /></label> : null}<label className="mt-3 block text-sm">Help text<textarea value={field.help_text ?? ''} onChange={e => update(index, { help_text: e.target.value })} className="mt-1 w-full rounded-xl border p-2" /></label><div className="mt-3 flex flex-wrap gap-2">{!isVendorLocation ? <><button type="button" disabled={index === 0} onClick={() => setFields(current => { const next = [...current]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next; })} className="rounded-xl border px-3 py-1 text-sm">Move up</button><button type="button" disabled={index === fields.length - 1} onClick={() => setFields(current => { const next = [...current]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; return next; })} className="rounded-xl border px-3 py-1 text-sm">Move down</button><button type="button" disabled={isLeadForm && field.is_protected} onClick={() => setFields(current => current.filter((_, i) => i !== index))} className="rounded-xl border border-rose-200 px-3 py-1 text-sm text-rose-700">{isLeadForm && field.is_protected ? 'Required field' : 'Disable field'}</button></> : <span className="text-xs text-slate-500">Options may be added or removed before publishing.</span>}</div></div>)}</div>
    <div className="flex flex-wrap gap-3"><button className="rounded-2xl bg-sidrah-500 px-5 py-3 font-semibold text-white">Save draft</button>{definition?.draft ? <button type="button" onClick={async () => { try { await publish.mutateAsync(); setMessage('Published.'); } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to publish.'); } }} className="rounded-2xl border px-5 py-3 font-semibold">Publish version</button> : null}{definition ? <Link href={`/forms/${definition.form_id}/preview`} className="rounded-2xl border px-5 py-3 font-semibold">Preview</Link> : null}</div>{message ? <p role="status" className="text-sm text-slate-600">{message}</p> : null}
  </form>;
}

export function NewFormBuilder() { return <Editor />; }
export function ExistingFormBuilder({ formId }: { formId: string }) { const query = useFormDefinitionQuery(formId); if (query.isLoading) return <p>Loading form…</p>; if (query.isError || !query.data) return <p>Unable to load form.</p>; return <Editor definition={query.data} />; }

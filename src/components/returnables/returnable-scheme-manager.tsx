'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { setReturnableSchemeActive, saveReturnableScheme } from '@/lib/api/returnables';
import { useReturnableProductsQuery, useReturnableSchemesQuery, useReturnableSchemeVersionsQuery } from '@/lib/hooks/queries';
import { formatReturnableQuantity } from '@/lib/returnableQuantityFormat.mjs';

const empty = { scheme_name: '', description: '', issued_item_name: '', returned_item_name: '', issued_quantity_unit: '', returned_quantity_unit: '', quantity_precision: '0' };
type Draft = typeof empty;
type RuleDraft = { product_id: string; obligation_numerator: string; product_quantity_denominator: string };

export function ReturnableSchemeManager() {
  const client = useQueryClient();
  const schemesQuery = useReturnableSchemesQuery(true);
  const productsQuery = useReturnableProductsQuery();
  const schemes = schemesQuery.data ?? [];
  const products = productsQuery.data ?? [];
  const [selectedId, setSelectedId] = useState('');
  const [draft, setDraft] = useState<Draft>(empty);
  const [rules, setRules] = useState<RuleDraft[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [legacyCompatibility, setLegacyCompatibility] = useState(false);
  const versionsQuery = useReturnableSchemeVersionsQuery(selectedId, Boolean(selectedId));
  const selected = useMemo(() => schemes.find((scheme) => scheme.scheme_id === selectedId), [schemes, selectedId]);

  useEffect(() => {
    const version = selected?.current_version;
    if (!version) {
      setDraft(empty); setRules([]); setLegacyCompatibility(false); return;
    }
    setLegacyCompatibility(Boolean(selected?.legacy_compatibility));
    setDraft({ scheme_name: version.scheme_name, description: version.description ?? '', issued_item_name: version.issued_item_name, returned_item_name: version.returned_item_name, issued_quantity_unit: version.issued_quantity_unit, returned_quantity_unit: version.returned_quantity_unit, quantity_precision: String(version.quantity_precision) });
    setRules(version.rules.map((rule) => ({ product_id: rule.product_id, obligation_numerator: rule.obligation_numerator, product_quantity_denominator: rule.product_quantity_denominator })));
  }, [selected?.current_version?.scheme_version_id, selected?.legacy_compatibility]);

  const change = (key: keyof Draft, value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const ratioPreview = (rule: RuleDraft) => {
    const numerator = Number(rule.obligation_numerator);
    const denominator = Number(rule.product_quantity_denominator);
    if (!Number.isSafeInteger(numerator) || numerator < 1 || !Number.isSafeInteger(denominator) || denominator < 1) return 'Enter positive whole numbers to preview the ratio.';
    const productName = products.find((product) => product.product_id === rule.product_id)?.product_name ?? 'this product';
    const returnedUnit = draft.returned_quantity_unit || 'returnable items';
    return `Configured ratio: ${formatReturnableQuantity(numerator, Number(draft.quantity_precision))} ${returnedUnit} for every ${denominator} ${denominator === 1 ? 'unit' : 'units'} of ${productName} delivered.`;
  };
  const addRule = () => setRules((current) => [...current, { product_id: '', obligation_numerator: '', product_quantity_denominator: '' }]);
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setError(''); setMessage('');
    try {
      await saveReturnableScheme({ ...draft, quantity_precision: Number(draft.quantity_precision), rules, legacy_compatibility: legacyCompatibility }, selectedId || undefined);
      await client.invalidateQueries({ queryKey: ['returnableSchemes'] });
      if (selectedId) await client.invalidateQueries({ queryKey: ['returnableSchemeVersions', selectedId] });
      setMessage(selectedId ? 'A new scheme version was published.' : 'Scheme created and published.');
      if (!selectedId) { setDraft(empty); setRules([]); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const toggle = async () => {
    if (!selected) return;
    setError(''); setMessage('');
    try { await setReturnableSchemeActive(selected.scheme_id, !selected.is_active); await client.invalidateQueries({ queryKey: ['returnableSchemes'] }); setMessage(`Scheme ${selected.is_active ? 'deactivated' : 'activated'}.`); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };

  return <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
    <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-soft">
      <div className="flex items-center justify-between"><h2 className="text-lg font-semibold">Schemes</h2><Button type="button" variant="secondary" onClick={() => { setSelectedId(''); setDraft(empty); setRules([]); setLegacyCompatibility(false); }}>New scheme</Button></div>
      {schemesQuery.isError ? <p className="text-sm text-rose-700">{schemesQuery.error.message}</p> : null}
      {schemes.map((scheme) => <button key={scheme.scheme_id} type="button" onClick={() => setSelectedId(scheme.scheme_id)} className={`w-full rounded-2xl border p-4 text-left ${selectedId === scheme.scheme_id ? 'border-sidrah-400 bg-sidrah-50' : 'border-slate-200'}`}><div className="flex justify-between gap-3"><span className="font-semibold">{scheme.current_version?.scheme_name ?? scheme.scheme_id}</span><span className="text-xs text-slate-500">{scheme.is_active ? 'Active' : 'Inactive'}</span></div><p className="mt-1 text-sm text-slate-500">Version {scheme.current_version?.version_number ?? '—'} · Up to {scheme.current_version?.quantity_precision ?? 0} decimal places</p></button>)}
    </section>
    <section className="space-y-5 rounded-3xl border border-slate-200 bg-white p-5 shadow-soft">
      <form onSubmit={save} className="space-y-4">
        <div className="flex items-center justify-between gap-3"><h2 className="text-lg font-semibold">{selectedId ? 'Publish a new version' : 'Create scheme'}</h2>{selected ? <Button type="button" variant="secondary" onClick={toggle}>{selected.is_active ? 'Deactivate' : 'Activate'}</Button> : null}</div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">Scheme name<input required placeholder="Give this tracking scheme a name" value={draft.scheme_name} onChange={(e) => change('scheme_name', e.target.value)} className="mt-1 w-full rounded-xl border p-2.5" /></label>
          <label className="text-sm">Quantity precision (0–6 decimal places)<input required type="number" min="0" max="6" step="1" value={draft.quantity_precision} onChange={(e) => change('quantity_precision', e.target.value)} className="mt-1 w-full rounded-xl border p-2.5" /><span className="mt-1 block text-xs text-slate-500">Controls the number of decimal places allowed in quantities. For example, 2 allows 1.25.</span></label>
          <label className="text-sm">Issued item<input required placeholder="What item does the vendor receive?" value={draft.issued_item_name} onChange={(e) => change('issued_item_name', e.target.value)} className="mt-1 w-full rounded-xl border p-2.5" /></label>
          <label className="text-sm">Expected returned item<input required placeholder="What item should the vendor return?" value={draft.returned_item_name} onChange={(e) => change('returned_item_name', e.target.value)} className="mt-1 w-full rounded-xl border p-2.5" /></label>
          <label className="text-sm">Issued quantity unit<input required placeholder="e.g. containers, pieces, litres" value={draft.issued_quantity_unit} onChange={(e) => change('issued_quantity_unit', e.target.value)} className="mt-1 w-full rounded-xl border p-2.5" /></label>
          <label className="text-sm">Returned quantity unit<input required placeholder="e.g. empty containers, pieces, litres" value={draft.returned_quantity_unit} onChange={(e) => change('returned_quantity_unit', e.target.value)} className="mt-1 w-full rounded-xl border p-2.5" /></label>
        </div>
        <label className="block text-sm">Description<textarea placeholder="Explain how this tracking scheme works (optional)." value={draft.description} onChange={(e) => change('description', e.target.value)} rows={2} className="mt-1 w-full rounded-xl border p-2.5" /></label>
        <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
          <input type="checkbox" checked={legacyCompatibility} disabled={Boolean(schemes.some((scheme) => scheme.legacy_compatibility && scheme.scheme_id !== selectedId)) || Boolean(selected?.legacy_compatibility)} onChange={(e) => setLegacyCompatibility(e.target.checked)} className="mt-1" />
          <span><strong>Maintain legacy dashboard compatibility</strong><span className="mt-1 block text-xs text-slate-600">One scheme can be selected permanently. Its whole-number receipt quantity is mirrored atomically to the existing delivery return table.</span></span>
        </label>
        <div className="space-y-3"><div className="flex items-center justify-between"><h3 className="font-semibold">Eligible products and ratios</h3><Button type="button" variant="secondary" onClick={addRule}>Add product</Button></div>
          {rules.map((rule, index) => <div key={`${rule.product_id}-${index}`} className="grid gap-2 rounded-xl bg-slate-50 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(120px,0.7fr)_minmax(120px,0.7fr)_auto]">
            <label className="text-xs text-slate-600">Eligible product<select required value={rule.product_id} onChange={(e) => setRules((current) => current.map((item, i) => i === index ? { ...item, product_id: e.target.value } : item))} className="mt-1 w-full rounded-lg border bg-white p-2 text-sm text-slate-900"><option value="">Select product</option>{products.map((product) => <option key={product.product_id} value={product.product_id}>{product.product_name} · {product.sku}</option>)}</select><span className="mt-1 block">A product whose delivery creates an obligation.</span></label>
            <label className="text-xs text-slate-600">Obligation numerator<input required aria-label="Obligation numerator" type="number" min="1" step="1" placeholder="Returnable items owed" value={rule.obligation_numerator} onChange={(e) => setRules((current) => current.map((item, i) => i === index ? { ...item, obligation_numerator: e.target.value } : item))} className="mt-1 w-full rounded-lg border p-2 text-sm text-slate-900" /><span className="mt-1 block">The number of returnable items owed.</span></label>
            <label className="text-xs text-slate-600">Product quantity denominator<input required aria-label="Product quantity denominator" type="number" min="1" step="1" placeholder="Product units" value={rule.product_quantity_denominator} onChange={(e) => setRules((current) => current.map((item, i) => i === index ? { ...item, product_quantity_denominator: e.target.value } : item))} className="mt-1 w-full rounded-lg border p-2 text-sm text-slate-900" /><span className="mt-1 block">The product quantity that creates that obligation.</span></label>
            <Button type="button" variant="secondary" onClick={() => setRules((current) => current.filter((_, i) => i !== index))}>Remove</Button>
          </div>)}
          {rules.map((rule, index) => <p key={`ratio-${index}`} className="text-sm text-slate-700">{ratioPreview(rule)}</p>)}
          <p className="rounded-lg border border-slate-200 bg-white p-3 text-xs text-slate-600"><strong>Example only, not a default:</strong> numerator 1 and denominator 1 means one returnable item is owed for each one product unit delivered. Choose values that match this scheme.</p>
        </div>
        {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : null}{message ? <p role="status" className="text-sm text-emerald-700">{message}</p> : null}
        <Button type="submit" disabled={!rules.length}>{selectedId ? 'Publish new version' : 'Create scheme'}</Button>
      </form>
      {selectedId ? <div className="border-t pt-4"><h3 className="font-semibold">Version history</h3>{versionsQuery.isLoading ? <p className="mt-2 text-sm text-slate-500">Loading versions…</p> : <ul className="mt-2 space-y-2">{(versionsQuery.data ?? []).map((version: any) => <li key={version.scheme_version_id} className="rounded-xl bg-slate-50 p-3 text-sm"><span className="font-medium">v{version.version_number} · {version.version_status}</span><span className="ml-2 text-slate-500">Effective {String(version.effective_from ?? '').slice(0, 19)}</span><div className="mt-1 text-xs text-slate-500">{version.rules.length} product rules</div></li>)}</ul>}</div> : null}
    </section>
  </div>;
}

'use client';

import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  groupLines, lineTotal, overCap, targetFor, BS, INLINE,
  type Adjustment, type CycleResult, type Line, type Location, type Settings, type TargetLookup,
} from '@/lib/supplyPo';
import { exportSupplyPo } from '@/lib/supplyPoExport';
import { HelpTip } from './HelpTip';

// ── API shapes ───────────────────────────────────────────────────────────────

interface PlanMeta { fileName: string; uploadedAt: string; uploadedBy: string; weeks: number; firstWeek: string | null; lastWeek: string | null; skus: number }
interface RunRecord {
  id: string; kind: 'cycle' | 'manual_cycle' | 'off_cycle'; po_date: string; plan_target: number | null; cycle_target: number | null;
  total: number; by_group: Record<string, number>; katana_pos: { id: number; order_no: string; group: string; katana_total: number | null }[];
  note: string | null; created_by: string; created_at: string;
}
interface State {
  settings: Settings; defaults: Settings;
  targets: { date: string; target: number }[]; targetsEdited: boolean;
  plan: PlanMeta | null;
  adjustments: Record<Location, Adjustment[]>;
  runs: RunRecord[]; runsError: string | null;
  queue: Record<Location, { generatedAt: string; rows: number; designed: number | null } | null>;
  access: { isAdmin: boolean; canEditUtah: boolean; canEditGeorgia: boolean };
}
interface Build {
  result: CycleResult;
  planTarget: TargetLookup | null;
  katanaPrices: Record<Location, Record<string, number>>;
  asOf: { katana: Record<Location, string>; queue: Record<Location, string>; plan: { fileName: string; uploadedAt: string } | null };
  warnings: string[];
}
interface DryRunPo { group: string; label: string; estTotal: number; katanaTotal: number; payload: { supplier_id: number; location_id: number; expected_arrival_date: string; additional_info: string; status: string; purchase_order_rows: { variant_id: number; quantity: number; price_per_unit: number; purchase_uom?: string }[] } }

// ── Formatting ───────────────────────────────────────────────────────────────

const money = (n: number) => `$${Math.round(n).toLocaleString()}`;
const money2 = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qtyFmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 });
const pct = (a: number, b: number) => (b > 0 ? `${a >= b ? '+' : ''}${(((a - b) / b) * 100).toFixed(1)}%` : '');
function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso.slice(0, 10) + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const KATANA_PO_URL = (id: number) => `https://factory.katanamrp.com/purchaseorder/${id}`;
const lineKey = (l: Pick<Line, 'location' | 'sku'>) => `${l.location}|${l.sku}`;

const card = 'rounded-xl border border-slate-200 bg-white';
const btn = 'px-3 py-1.5 text-sm rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const btnPrimary = 'px-4 py-1.5 text-sm rounded-lg bg-indigo-600 text-white font-medium hover:bg-indigo-700 disabled:opacity-50';
const input = 'rounded-md border border-slate-200 px-2 py-1 text-sm';

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error ?? `HTTP ${res.status}`), { body: json });
  return json as T;
}

// ── Component ────────────────────────────────────────────────────────────────

export default function SupplyPoView() {
  const [state, setState] = useState<State | null>(null);
  const [stateError, setStateError] = useState<string | null>(null);
  const [poDate, setPoDate] = useState(today());
  const [targetOverride, setTargetOverride] = useState('');
  const [utahOverride, setUtahOverride] = useState('');
  const [build, setBuild] = useState<Build | null>(null);
  const [building, setBuilding] = useState(false);
  const [buildError, setBuildError] = useState<string | null>(null);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [approved, setApproved] = useState(false);
  const [dryRun, setDryRun] = useState<DryRunPo[] | null>(null);
  const [created, setCreated] = useState<{ created: RunRecord['katana_pos']; failure: string | null; recordError: string | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const reload = () => fetch('/api/supply-po').then(r => r.json()).then(j => {
    if (j.error) throw new Error(j.error);
    setState(j);
  }).catch(e => setStateError(String(e.message ?? e)));
  useEffect(() => { reload(); }, []);

  const curve = useMemo(() => (state ? targetFor(state.targets, poDate) : null), [state, poDate]);

  async function runBuild() {
    setBuilding(true); setBuildError(null); setDryRun(null); setCreated(null); setApproved(false); setActionError(null);
    try {
      const b = await post<Build>('/api/supply-po/build', {
        poDate,
        cycleTarget: targetOverride.trim() ? Number(targetOverride) : null,
        utahTarget: utahOverride.trim() ? Number(utahOverride) : null,
      });
      setBuild(b);
      setQty(Object.fromEntries([...b.result.locations.Utah.lines, ...b.result.locations.Georgia.lines].map(l => [lineKey(l), l.qty])));
    } catch (e) {
      setBuildError(e instanceof Error ? e.message : String(e));
    } finally {
      setBuilding(false);
    }
  }

  // Lines with the reviewed quantities.
  const lines = useMemo<Line[]>(() => {
    if (!build) return [];
    return [...build.result.locations.Utah.lines, ...build.result.locations.Georgia.lines]
      .map(l => ({ ...l, qty: qty[lineKey(l)] ?? l.qty }));
  }, [build, qty]);
  const groups = useMemo(() => groupLines(lines), [lines]);
  const total = groups.reduce((t, g) => t + g.total, 0);
  const katanaTotal = (ls: Line[]) => ls.reduce((t, l) => t + l.qty * (build?.katanaPrices[l.location]?.[l.sku] || 0), 0);
  const cycleTarget = build?.result.cycleTarget ?? 0;
  const overshoot = build?.result.settings.overshootPct ?? 3;
  const needsApproval = !!build && overCap(total, cycleTarget, overshoot);
  const edited = lines.some(l => {
    const orig = [...(build?.result.locations[l.location].lines ?? [])].find(x => x.sku === l.sku);
    return orig && orig.qty !== l.qty;
  });

  async function drafts(dry: boolean, allowSecondRun = false) {
    if (!build) return;
    if (!dry && !window.confirm(`Create ${groups.filter(g => g.lines.length).length} Draft purchase orders in Katana for ${money(total)}?\n\nThey're created as Drafts only. Nothing is sent to Border and Square or InLine Ovals.`)) return;
    setBusy(dry ? 'dry' : 'create'); setActionError(null);
    try {
      const body = {
        poDate: build.result.poDate, dryRun: dry, cycleTarget, planTarget: build.planTarget?.target ?? null,
        approvedOverTarget: approved, allowSecondRun,
        lines: lines.filter(l => l.qty > 0).map(l => ({ location: l.location, sku: l.sku, orderFrom: l.orderFrom, qty: l.qty, unit: l.unit })),
        inputs: {
          split: build.result.split, settings: build.result.settings, asOf: build.asOf,
          adjustments: { Utah: build.result.locations.Utah.adjustments, Georgia: build.result.locations.Georgia.adjustments },
          cover: { Utah: build.result.locations.Utah.cover, Georgia: build.result.locations.Georgia.cover },
          needOnly: { Utah: build.result.locations.Utah.needOnly, Georgia: build.result.locations.Georgia.needOnly },
          editedQuantities: edited,
        },
      };
      if (dry) {
        const r = await post<{ pos: DryRunPo[] }>('/api/supply-po/drafts', body);
        setDryRun(r.pos);
      } else {
        const r = await post<{ created: RunRecord['katana_pos']; failure: string | null; recordError: string | null }>('/api/supply-po/drafts', body);
        setCreated(r);
        reload();
      }
    } catch (e) {
      const err = e as Error & { body?: { alreadyCreated?: boolean } };
      if (err.body?.alreadyCreated && window.confirm(`${err.message}`)) { setBusy(null); return drafts(false, true); }
      setActionError(err.message);
    } finally {
      setBusy(null);
    }
  }

  if (stateError) return <div className="py-12 text-center text-sm text-rose-600">Couldn&apos;t load the Supply PO Builder: {stateError}</div>;
  if (!state) return <div className="py-12 text-center text-sm text-slate-500">Loading…</div>;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-sm font-semibold text-slate-700"><HelpTip id="inv.supplyPo.title">Supply PO Builder: Border and Square + InLine Ovals, both locations</HelpTip></h2>
        <p className="text-xs text-slate-500 mt-1 max-w-3xl">
          Sizes this cycle&apos;s POs to the plan&apos;s spending target from Katana stock, the saved Design schedule and the plan sheet.
          Building changes nothing. Drafts are created in Katana only when you click Create, and nothing is ever sent to a supplier.
        </p>
      </div>

      <Setup
        state={state} poDate={poDate} setPoDate={setPoDate} curve={curve}
        targetOverride={targetOverride} setTargetOverride={setTargetOverride}
        utahOverride={utahOverride} setUtahOverride={setUtahOverride}
        build={build} building={building} onBuild={runBuild} buildError={buildError}
        onChanged={reload}
      />

      {build && (
        <Review
          state={state} build={build} lines={lines} groups={groups} total={total} katanaTotal={katanaTotal}
          setQty={(k, n) => setQty(q => ({ ...q, [k]: n }))} resetQty={() => setQty(Object.fromEntries([...build.result.locations.Utah.lines, ...build.result.locations.Georgia.lines].map(l => [lineKey(l), l.qty])))}
          edited={edited} needsApproval={needsApproval} approved={approved} setApproved={setApproved}
          onExport={() => exportSupplyPo({ ...build.result }, lines, { planTarget: build.planTarget?.target ?? null, katanaPrices: build.katanaPrices })}
          onDryRun={() => drafts(true)} onCreate={() => drafts(false)} busy={busy} actionError={actionError}
          dryRun={dryRun} created={created}
        />
      )}

      <History state={state} onChanged={reload} />
      {state.access.isAdmin && (
        // Remounts when the saved values change, so the form starts from them.
        <TargetsAndSettings key={JSON.stringify([state.targets, state.settings])} state={state} onChanged={reload} />
      )}
    </div>
  );
}

// ── Setup ────────────────────────────────────────────────────────────────────

function Setup(p: {
  state: State; poDate: string; setPoDate: (s: string) => void; curve: TargetLookup | null;
  targetOverride: string; setTargetOverride: (s: string) => void; utahOverride: string; setUtahOverride: (s: string) => void;
  build: Build | null; building: boolean; onBuild: () => void; buildError: string | null; onChanged: () => void;
}) {
  const { state, curve } = p;
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const canUpload = state.access.canEditUtah || state.access.canEditGeorgia;

  async function upload(file: File) {
    setUploading(true); setUploadError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/supply-po/plan', { method: 'POST', body: fd });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error);
      p.onChanged();
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : String(e));
    } finally {
      setUploading(false);
    }
  }

  const split = p.build?.result.split;
  return (
    <div className={`${card} p-4 space-y-4`}>
      <div className="flex flex-wrap gap-6 items-end">
        <label className="text-xs text-slate-500 space-y-1">
          <div><HelpTip id="inv.supplyPo.poDate">PO date</HelpTip></div>
          <input type="date" value={p.poDate} onChange={e => p.setPoDate(e.target.value)} className={input} />
        </label>
        <div className="text-xs text-slate-500 space-y-1">
          <div><HelpTip id="inv.supplyPo.target">Cycle target</HelpTip></div>
          <div className="flex items-center gap-2">
            <input inputMode="decimal" placeholder={curve ? String(curve.target) : 'amount'} value={p.targetOverride}
              onChange={e => p.setTargetOverride(e.target.value.replace(/[^\d.]/g, ''))} className={`${input} w-28`} />
            <span className="text-slate-600">
              {curve ? <>Plan: <span className="font-semibold">{money(curve.target)}</span>{!curve.exact && <> (no PO on this date; using {fmtDate(curve.date)})</>}</>
                : <span className="text-rose-600">No plan target on or before this date</span>}
              {p.targetOverride && curve && <span className="ml-1 text-amber-700">· override</span>}
            </span>
          </div>
        </div>
        <div className="text-xs text-slate-500 space-y-1">
          <div><HelpTip id="inv.supplyPo.split">Utah share (Georgia gets the rest)</HelpTip></div>
          <div className="flex items-center gap-2">
            <input inputMode="decimal" placeholder="auto" value={p.utahOverride}
              onChange={e => p.setUtahOverride(e.target.value.replace(/[^\d.]/g, ''))} className={`${input} w-28`} />
            {split && (
              <span className="text-slate-600">
                {split.overridden ? 'Override: ' : 'By bouquets received: '}
                UT {money(split.targets.Utah)} · GA {money(split.targets.Georgia)}
                {!split.overridden && <> ({split.bouquets.Utah.toLocaleString()} / {split.bouquets.Georgia.toLocaleString()}, {fmtDate(split.window.from)}–{fmtDate(split.window.to)})</>}
                {split.raisedToMinimum && <span className="text-amber-700"> · {split.raisedToMinimum} raised to the {money(p.build!.result.settings.minPerLocation)} minimum</span>}
              </span>
            )}
          </div>
        </div>
        <button onClick={p.onBuild} disabled={p.building} className={`${btnPrimary} ml-auto`}>
          {p.building ? 'Building… (loading Katana)' : p.build ? 'Rebuild' : 'Build'}
        </button>
      </div>
      {p.buildError && <div className="text-sm text-rose-600">{p.buildError}</div>}

      <div className="grid gap-3 md:grid-cols-3 text-xs">
        <div className="rounded-lg bg-slate-50 px-3 py-2 space-y-0.5">
          <div className="font-semibold text-slate-700"><HelpTip id="inv.supplyPo.queue">Design queue</HelpTip></div>
          {(['Utah', 'Georgia'] as const).map(loc => (
            <div key={loc} className="text-slate-600">
              {loc}: {state.queue[loc] ? <>
                {state.queue[loc]!.rows.toLocaleString()} lines, saved {fmtTime(state.queue[loc]!.generatedAt)}
                {state.queue[loc]!.designed === null
                  ? <span className="text-amber-700"> · designed pieces not tracked in this copy</span>
                  : <> · {state.queue[loc]!.designed!.toLocaleString()} designed, not shipped (subtracted from stock)</>}
              </>
                : <span className="text-rose-600">no saved schedule. Open the {loc} schedule view first.</span>}
            </div>
          ))}
          <div className="text-slate-400">Updates each time the Inventory tab finishes loading a location.</div>
        </div>
        <div className="rounded-lg bg-slate-50 px-3 py-2 space-y-0.5">
          <div className="font-semibold text-slate-700"><HelpTip id="inv.supplyPo.plan">Plan sheet</HelpTip></div>
          {state.plan ? (
            <div className="text-slate-600">
              {state.plan.fileName}<br />
              {state.plan.weeks} forecast weeks ({fmtDate(state.plan.firstWeek)}–{fmtDate(state.plan.lastWeek)}), {state.plan.skus} SKU prices<br />
              uploaded {fmtTime(state.plan.uploadedAt)} by {state.plan.uploadedBy}
            </div>
          ) : <div className="text-amber-700">Not uploaded: no forecast top-up, and prices fall back to Katana average cost.</div>}
          {canUpload && (
            <label className="inline-block mt-1 text-indigo-600 hover:underline cursor-pointer">
              {uploading ? 'Uploading…' : state.plan ? 'Replace (.xlsx)' : 'Upload (.xlsx)'}
              <input type="file" accept=".xlsx" className="hidden" disabled={uploading}
                onChange={e => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
            </label>
          )}
          {uploadError && <div className="text-rose-600">{uploadError}</div>}
        </div>
        <div className="rounded-lg bg-slate-50 px-3 py-2 space-y-0.5">
          <div className="font-semibold text-slate-700"><HelpTip id="inv.supplyPo.katana">Katana stock</HelpTip></div>
          {p.build ? (['Utah', 'Georgia'] as const).map(loc => (
            <div key={loc} className="text-slate-600">{loc}: loaded {fmtTime(p.build!.asOf.katana[loc])}</div>
          )) : <div className="text-slate-600">Loaded live when you build (In stock, Expected, Safety stock, Average cost; never Committed).</div>}
        </div>
      </div>

      <Adjustments state={state} onChanged={p.onChanged} />
    </div>
  );
}

function Adjustments({ state, onChanged }: { state: State; onChanged: () => void }) {
  const [draft, setDraft] = useState<{ location: Location; id?: string; sku: string; qty: string; note: string; date: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canEdit = (loc: Location) => (loc === 'Utah' ? state.access.canEditUtah : state.access.canEditGeorgia);
  const all = (['Utah', 'Georgia'] as const).flatMap(loc => state.adjustments[loc].map(a => ({ ...a, location: loc })));

  async function save() {
    if (!draft) return;
    setError(null);
    try {
      await post('/api/supply-po', { action: 'saveAdjustment', location: draft.location, adjustment: { id: draft.id, sku: draft.sku.trim(), qty: Number(draft.qty), note: draft.note, date: draft.date } });
      setDraft(null); onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  async function clear(location: Location, id: string) {
    if (!window.confirm('Clear this adjustment? The next build uses Katana\'s number again.')) return;
    try { await post('/api/supply-po', { action: 'clearAdjustment', location, id }); onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <div className="text-xs font-semibold text-slate-700"><HelpTip id="inv.supplyPo.adjustments">Manual stock adjustments</HelpTip></div>
        {(state.access.canEditUtah || state.access.canEditGeorgia) && !draft && (
          <button className="text-xs text-indigo-600 hover:underline"
            onClick={() => setDraft({ location: state.access.canEditUtah ? 'Utah' : 'Georgia', sku: '', qty: '', note: '', date: today() })}>
            + Add
          </button>
        )}
      </div>
      {all.length === 0 && !draft && <div className="text-xs text-slate-400">None. Katana&apos;s In stock is used as is.</div>}
      {(all.length > 0 || draft) && (
        <table className="text-xs min-w-[640px]">
          <thead className="text-slate-500"><tr>
            {['Location', 'SKU', 'Qty', 'Note', 'Date', 'By', ''].map(h => <th key={h} className="px-2 py-1 text-left font-medium">{h}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {all.map(a => draft?.id === a.id ? null : (
              <tr key={a.id}>
                <td className="px-2 py-1">{a.location}</td>
                <td className="px-2 py-1 font-mono">{a.sku}</td>
                <td className={`px-2 py-1 font-semibold ${a.qty < 0 ? 'text-rose-700' : 'text-emerald-700'}`}>{a.qty > 0 ? '+' : ''}{a.qty}</td>
                <td className="px-2 py-1 text-slate-600">{a.note}</td>
                <td className="px-2 py-1 text-slate-500">{fmtDate(a.date)}</td>
                <td className="px-2 py-1 text-slate-500">{a.by}</td>
                <td className="px-2 py-1 whitespace-nowrap">
                  {canEdit(a.location) && <>
                    <button className="text-indigo-600 hover:underline mr-2" onClick={() => setDraft({ location: a.location, id: a.id, sku: a.sku, qty: String(a.qty), note: a.note, date: a.date })}>Edit</button>
                    <button className="text-rose-600 hover:underline" onClick={() => clear(a.location, a.id)}>Clear</button>
                  </>}
                </td>
              </tr>
            ))}
            {draft && (
              <tr>
                <td className="px-2 py-1">
                  <select value={draft.location} disabled={!!draft.id} onChange={e => setDraft({ ...draft, location: e.target.value as Location })} className={input}>
                    {(['Utah', 'Georgia'] as const).filter(canEdit).map(l => <option key={l}>{l}</option>)}
                  </select>
                </td>
                <td className="px-2 py-1"><input value={draft.sku} onChange={e => setDraft({ ...draft, sku: e.target.value })} placeholder="FC-RCT-68-SB" className={`${input} w-40 font-mono`} /></td>
                <td className="px-2 py-1"><input value={draft.qty} onChange={e => setDraft({ ...draft, qty: e.target.value.replace(/[^\d.-]/g, '') })} placeholder="-12" className={`${input} w-20`} /></td>
                <td className="px-2 py-1"><input value={draft.note} onChange={e => setDraft({ ...draft, note: e.target.value })} placeholder="Why (event loss, count…)" className={`${input} w-64`} /></td>
                <td className="px-2 py-1"><input type="date" value={draft.date} onChange={e => setDraft({ ...draft, date: e.target.value })} className={input} /></td>
                <td />
                <td className="px-2 py-1 whitespace-nowrap">
                  <button className="text-indigo-600 hover:underline mr-2" onClick={save}>Save</button>
                  <button className="text-slate-500 hover:underline" onClick={() => setDraft(null)}>Cancel</button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {error && <div className="text-xs text-rose-600">{error}</div>}
      <div className="text-[11px] text-slate-400">Added to Katana&apos;s In stock before anything is computed, and kept until cleared. Rebuild to apply changes.</div>
    </div>
  );
}

// ── Review ───────────────────────────────────────────────────────────────────

function stockTitle(l: Line): string | undefined {
  if (!l.adjustment && !l.designedUse) return undefined;
  return [
    `Katana ${qtyFmt(l.katanaInStock)}`,
    l.adjustment ? `adjusted ${l.adjustment > 0 ? '+' : ''}${l.adjustment}` : null,
    l.designedUse ? `${qtyFmt(l.designedUse)} in designed, not-shipped frames` : null,
  ].filter(Boolean).join(', ');
}

function FlagBadge({ flag }: { flag: Line['flag'] }) {
  if (!flag) return null;
  return <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ${flag === 'RUSH' ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-800'}`}>{flag === 'RUSH' ? 'Rush' : 'Needed soon'}</span>;
}

function Review(p: {
  state: State; build: Build; lines: Line[]; groups: ReturnType<typeof groupLines>; total: number; katanaTotal: (ls: Line[]) => number;
  setQty: (key: string, n: number) => void; resetQty: () => void; edited: boolean;
  needsApproval: boolean; approved: boolean; setApproved: (b: boolean) => void;
  onExport: () => void; onDryRun: () => void; onCreate: () => void; busy: string | null; actionError: string | null;
  dryRun: DryRunPo[] | null; created: { created: RunRecord['katana_pos']; failure: string | null; recordError: string | null } | null;
}) {
  const { build, lines, groups, total } = p;
  const r = build.result;
  const target = r.cycleTarget;
  const planTarget = build.planTarget;
  const rush = lines.filter(l => l.flag).sort((a, b) => (a.runLow ?? '').localeCompare(b.runLow ?? '') || a.sku.localeCompare(b.sku));

  // Spend to date vs the plan's cumulative total, through the previous PO date.
  const sorted = [...p.state.targets].sort((a, b) => a.date.localeCompare(b.date));
  const prior = sorted.filter(t => t.date < r.poDate);
  const planThroughPrior = prior.reduce((t, x) => t + x.target, 0);
  const lastPriorDate = prior[prior.length - 1]?.date ?? '0000-00-00';
  const spentPrior = p.state.runs.filter(x => x.kind !== 'off_cycle' && x.po_date < r.poDate).reduce((t, x) => t + x.total, 0);
  const offCycle = p.state.runs.filter(x => x.kind === 'off_cycle' && x.po_date > lastPriorDate && x.po_date <= r.poDate);
  const offCycleTotal = offCycle.reduce((t, x) => t + x.total, 0);
  const needLines = lines.filter(l => l.needQty > 0).sort((a, b) => (a.runLow ?? '~').localeCompare(b.runLow ?? '~'));
  const needOver = r.needOnly > target;

  return (
    <div className="space-y-6">
      {/* Summary */}
      <div className={`${card} p-4 space-y-4`}>
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
          <div className="text-2xl font-semibold text-slate-800">{money(total)}</div>
          <div className="text-sm text-slate-600">
            vs target <span className="font-semibold">{money(target)}</span>{' '}
            <span className={p.needsApproval ? 'text-rose-700 font-semibold' : total >= target ? 'text-slate-500' : 'text-amber-700'}>({pct(total, target)})</span>
            {planTarget && target !== planTarget.target && <> · plan {money(planTarget.target)}</>}
          </div>
          <div className="text-sm text-slate-500">Katana-priced: {money(p.katanaTotal(lines))}</div>
          <div className="text-xs text-slate-500">need-only (min cover): {money(r.needOnly)}</div>
          {p.edited && <button onClick={p.resetQty} className="text-xs text-indigo-600 hover:underline">Reset quantities</button>}
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          {(['Utah', 'Georgia'] as const).map(loc => {
            const L = r.locations[loc];
            const ls = lines.filter(l => l.location === loc);
            const locTotal = ls.reduce((t, l) => t + lineTotal(l), 0);
            return (
              <div key={loc} className="rounded-lg bg-slate-50 px-3 py-2 text-xs space-y-1">
                <div className="flex justify-between font-semibold text-slate-700 text-sm">
                  <span>{loc}</span><span>{money(locTotal)} <span className="font-normal text-slate-500">of {money(L.target)}</span></span>
                </div>
                <div className="text-slate-600">
                  Cover {L.cover} weeks{r.settings.fillFrom === 'coverMinus1' && L.cover > r.settings.minCoverWeeks && <> (filled from {L.cover - 1})</>}
                  {' '}· need-only {money(L.needOnly)} · queue complete through {fmtDate(L.fullThrough)}
                </div>
                {groups.filter(g => g.location === loc).map(g => (
                  <div key={g.key} className="flex justify-between text-slate-600">
                    <span>{g.supplier}</span>
                    <span>{g.lines.length} lines · {money(g.total)} <span className="text-slate-400">(Katana {money(p.katanaTotal(g.lines))})</span></span>
                  </div>
                ))}
                {L.needExceedsTarget && <div className="text-rose-700 font-medium">Need-only spend is over this location&apos;s target, so only the need is ordered.</div>}
                {L.belowTarget && <div className="text-amber-700">Even {r.settings.maxCoverWeeks} weeks of cover doesn&apos;t reach the target.</div>}
              </div>
            );
          })}
        </div>

        <div className="text-xs text-slate-600 border-t border-slate-100 pt-3 space-y-1">
          <div>
            <HelpTip id="inv.supplyPo.toDate">Spend to date</HelpTip>: {money(spentPrior)} placed before {fmtDate(r.poDate)} vs plan {money(planThroughPrior)}{' '}
            <span className={spentPrior > planThroughPrior ? 'text-rose-700' : 'text-slate-500'}>({spentPrior >= planThroughPrior ? '+' : ''}{money(spentPrior - planThroughPrior)})</span>
            {' '}· with this cycle {money(spentPrior + total)} vs {money(planThroughPrior + (planTarget?.exact ? planTarget.target : 0))}
            {p.state.runsError && <span className="text-rose-600"> (history unavailable: {p.state.runsError})</span>}
          </div>
          {offCycle.length > 0 && (
            <div className="text-amber-800">
              Off-cycle since the last PO date: {money(offCycleTotal)} ({offCycle.map(o => `${fmtDate(o.po_date)} ${money(o.total)}${o.note ? ` ${o.note}` : ''}`).join('; ')}).
              Not deducted from this target; lower the cycle target above if you want it to count.
            </div>
          )}
          {build.warnings.map(w => <div key={w} className="text-amber-700">{w}</div>)}
        </div>

        {(p.needsApproval || needOver) && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900 space-y-2">
            <div className="font-semibold">
              {needOver
                ? <>Need-only spend ({money(r.needOnly)}) is {money(r.needOnly - target)} over the target.</>
                : <>This cycle is {money(total - target)} over the target, more than the {r.settings.overshootPct ?? 3}% allowed.</>}
            </div>
            {needOver && (
              <div className="text-xs max-h-48 overflow-y-auto">
                Lines driving it, soonest run-low first:
                <table className="mt-1">
                  <tbody>
                    {needLines.slice(0, 40).map(l => (
                      <tr key={lineKey(l)}>
                        <td className="pr-3">{l.location}</td><td className="pr-3 font-mono">{l.sku}</td>
                        <td className="pr-3">run-low {fmtDate(l.runLow)}</td><td className="pr-3">need {l.needQty}</td><td>{money(l.needQty * l.unit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {p.needsApproval && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={p.approved} onChange={e => p.setApproved(e.target.checked)} />
                I approve going over the target for this cycle.
              </label>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button onClick={p.onExport} className={btn}><HelpTip id="inv.supplyPo.export">Download XLSX</HelpTip></button>
          {p.state.access.isAdmin && <>
            <button onClick={p.onDryRun} disabled={!!p.busy} className={btn}>{p.busy === 'dry' ? 'Checking…' : 'Dry run'}</button>
            <button onClick={p.onCreate} disabled={!!p.busy || (p.needsApproval && !p.approved) || total <= 0} className={btnPrimary}>
              {p.busy === 'create' ? 'Creating Drafts…' : 'Create Drafts in Katana'}
            </button>
            {p.needsApproval && !p.approved && <span className="text-xs text-rose-700">Approve the overage above to create Drafts.</span>}
          </>}
          {!p.state.access.isAdmin && <span className="text-xs text-slate-500">Only admins can create Katana Drafts.</span>}
        </div>
        {p.actionError && <div className="text-sm text-rose-600">{p.actionError}</div>}

        {p.created && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900 space-y-1">
            <div className="font-semibold">Created as Drafts in Katana. Nothing was sent to suppliers.</div>
            {p.created.created.map(c => (
              <div key={c.id}>
                <a href={KATANA_PO_URL(c.id)} target="_blank" rel="noreferrer" className="underline">{c.order_no}</a>
                {c.katana_total !== null && <> · Katana total {money2(c.katana_total)}</>}
              </div>
            ))}
            {p.created.failure && <div className="text-rose-700">Stopped: {p.created.failure}. The Drafts above were created; the rest weren&apos;t.</div>}
            {p.created.recordError && <div className="text-rose-700">Couldn&apos;t save the run history: {p.created.recordError}</div>}
          </div>
        )}

        {p.dryRun && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs space-y-3">
            <div className="font-semibold text-slate-700">Dry run: exactly what would be sent to Katana (as DRAFT). Nothing was created.</div>
            {p.dryRun.map(po => (
              <details key={po.group}>
                <summary className="cursor-pointer text-slate-700">
                  {po.label}: {po.payload.purchase_order_rows.length} rows · our estimate {money2(po.estTotal)} · at Katana prices {money2(po.katanaTotal)} · arrives {fmtDate(po.payload.expected_arrival_date)} · status {po.payload.status}
                </summary>
                <pre className="mt-1 max-h-64 overflow-auto bg-white border border-slate-200 rounded p-2 text-[11px]">{JSON.stringify(po.payload, null, 2)}</pre>
              </details>
            ))}
          </div>
        )}
      </div>

      {/* Rush + needed soon */}
      <div className={card}>
        <div className="px-4 py-3 border-b border-slate-100 text-sm font-semibold text-slate-700">
          <HelpTip id="inv.supplyPo.rush">Rush + needed soon</HelpTip> <span className="font-normal text-slate-500">({rush.length})</span>
        </div>
        {rush.length === 0 ? <div className="px-4 py-3 text-xs text-slate-500">Nothing runs low before arrival or within {r.settings.neededSoonWeeks} weeks after.</div> : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-slate-50 text-slate-500"><tr>
                {['Flag', 'Location', 'Order from', 'SKU', 'Description', 'Run-low', 'Arrives', 'In stock', 'Expected', 'Qty'].map(h => <th key={h} className="px-3 py-2 text-left font-medium">{h}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {rush.map(l => (
                  <tr key={lineKey(l)}>
                    <td className="px-3 py-1.5"><FlagBadge flag={l.flag} /></td>
                    <td className="px-3 py-1.5">{l.location}</td>
                    <td className="px-3 py-1.5">{l.orderFrom === BS ? 'B&S' : 'InLine'}</td>
                    <td className="px-3 py-1.5 font-mono">{l.sku}</td>
                    <td className="px-3 py-1.5 text-slate-600">{l.name}</td>
                    <td className="px-3 py-1.5">{fmtDate(l.runLow)}</td>
                    <td className="px-3 py-1.5">{fmtDate(l.arrival)}</td>
                    <td className="px-3 py-1.5">{qtyFmt(l.inStock)}</td>
                    <td className="px-3 py-1.5">{qtyFmt(l.expected)}</td>
                    <td className={`px-3 py-1.5 font-semibold ${l.qty ? '' : 'text-rose-700'}`}>{l.qty || 'not ordered'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* One table per PO */}
      {groups.map(g => {
        const all = build.result.locations[g.location].lines.filter(l => l.orderFrom === g.supplier);
        // Keep lines zeroed by hand visible so they can be put back.
        const shown = lines.filter(l => l.location === g.location && l.orderFrom === g.supplier && (l.qty > 0 || all.find(a => a.sku === l.sku)!.qty > 0))
          .sort((a, b) => a.sku.localeCompare(b.sku));
        if (!shown.length) return null;
        return (
          <div key={g.key} className={card}>
            <div className="px-4 py-3 border-b border-slate-100 flex justify-between text-sm font-semibold text-slate-700">
              <span>{g.label} <span className="font-normal text-slate-500">· {g.lines.length} lines{g.supplier === INLINE ? ' · glass only' : ''}</span></span>
              <span>{money2(g.total)} <span className="font-normal text-slate-500 text-xs">Katana {money2(p.katanaTotal(g.lines))}</span></span>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-xs">
                <thead className="bg-slate-50 text-slate-500"><tr>
                  {['SKU', 'Description', 'In stock', 'Expected', 'Safety', 'Demand to arrival', 'Run-low', 'Flag', 'Qty', 'Unit cost', 'Line total'].map(h => (
                    <th key={h} className={`px-3 py-2 font-medium ${['SKU', 'Description', 'Run-low', 'Flag'].includes(h) ? 'text-left' : 'text-right'}`}>{h}</th>
                  ))}
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {shown.map(l => {
                    const orig = all.find(a => a.sku === l.sku)!;
                    const kp = build.katanaPrices[l.location]?.[l.sku] ?? 0;
                    return (
                      <tr key={l.sku} className={l.qty === 0 ? 'opacity-50' : ''}>
                        <td className="px-3 py-1.5 font-mono whitespace-nowrap">
                          {l.sku}
                          {l.moved && <span className="ml-1 text-[10px] text-slate-400" title="Katana's default supplier is InLine Ovals; ordered from B&S with 4 weeks of cover">moved</span>}
                        </td>
                        <td className="px-3 py-1.5 text-slate-600">{l.name}</td>
                        <td className="px-3 py-1.5 text-right" title={stockTitle(l)}>
                          {qtyFmt(l.inStock)}{l.adjustment ? <span className="text-amber-700">*</span> : ''}{l.designedUse ? <span className="text-slate-400">‡</span> : ''}
                        </td>
                        <td className="px-3 py-1.5 text-right">{qtyFmt(l.expected)}</td>
                        <td className="px-3 py-1.5 text-right">{qtyFmt(l.safety)}</td>
                        <td className="px-3 py-1.5 text-right">{qtyFmt(l.demandToArrival)}</td>
                        <td className="px-3 py-1.5 whitespace-nowrap">{fmtDate(l.runLow)}</td>
                        <td className="px-3 py-1.5"><FlagBadge flag={l.flag} /></td>
                        <td className="px-3 py-1.5 text-right">
                          <input
                            inputMode="numeric" value={String(l.qty)}
                            onChange={e => p.setQty(lineKey(l), Math.max(0, Math.round(Number(e.target.value.replace(/\D/g, '')) || 0)))}
                            className={`w-16 rounded border px-1 py-0.5 text-right ${l.qty !== orig.qty ? 'border-amber-400 bg-amber-50' : 'border-slate-200'}`}
                            title={l.qty !== orig.qty ? `Built as ${orig.qty}` : `Need-only ${l.needQty}`}
                          />
                        </td>
                        <td className="px-3 py-1.5 text-right" title={`${l.priceSource}${kp ? ` · Katana ${money2(kp)}` : ''}`}>
                          {money2(l.unit)}{l.priceSource !== 'plan' && <span className="text-slate-400">†</span>}
                        </td>
                        <td className="px-3 py-1.5 text-right font-medium">{money2(lineTotal(l))}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-50 font-semibold text-slate-700">
                  <tr>
                    <td className="px-3 py-2" colSpan={8}>Subtotal</td>
                    <td className="px-3 py-2 text-right">{g.lines.reduce((t, l) => t + l.qty, 0).toLocaleString()}</td>
                    <td />
                    <td className="px-3 py-2 text-right">{money2(g.total)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        );
      })}
      <div className="text-[11px] text-slate-400">† price not from the plan sheet (Katana average cost, the other location&apos;s, or the family median). * stock includes a manual adjustment. ‡ parts in designed, not-shipped frames taken out of Katana&apos;s count (never below 0); hover for the numbers.</div>

      <Warnings result={r} />
    </div>
  );
}

function Warnings({ result }: { result: CycleResult }) {
  const sections = (['Utah', 'Georgia'] as const).map(loc => ({ loc, L: result.locations[loc] }));
  const any = sections.some(({ L }) => L.unmapped.length || L.negativeStock.length || L.noCover.length || L.designedOverStock?.length);
  if (!any) return null;
  return (
    <div className={`${card} p-4 space-y-3 text-xs`}>
      <div className="text-sm font-semibold text-slate-700"><HelpTip id="inv.supplyPo.warnings">Warnings</HelpTip></div>
      <div className="grid gap-4 md:grid-cols-4">
        {([
          ['Unmapped parts (not in Katana)', 'A part SKU the rules produced that Katana doesn\'t have at this location. Usually naming drift; the demand is dropped.', (L: CycleResult['locations']['Utah']) => L.unmapped.map(u => `${u.sku}: ${qtyFmt(u.units)} units`)],
          ['Negative stock (after adjustments)', 'Usually a PO that arrived but wasn\'t received in Katana.', (L: CycleResult['locations']['Utah']) => L.negativeStock.map(n => `${n.sku}: ${qtyFmt(n.inStock)}`)],
          ['No cover', 'On the queue with zero stock, zero on order and zero safety stock. Not necessarily a buy, but worth a look.', (L: CycleResult['locations']['Utah']) => L.noCover.map(n => n.sku)],
          ['Designed pieces use more than Katana has', 'Designed, not-shipped frames need more of these than Katana shows in stock, so stock is counted as 0. Often a receipt or count to fix in Katana.', (L: CycleResult['locations']['Utah']) => (L.designedOverStock ?? []).map(d => `${d.sku}: ${qtyFmt(d.designedUse)} used vs ${qtyFmt(d.stock)}`)],
        ] as const).map(([title, help, pick]) => (
          <div key={title}>
            <div className="font-semibold text-slate-700">{title}</div>
            <div className="text-slate-400 mb-1">{help}</div>
            {sections.map(({ loc, L }) => {
              const items = pick(L);
              return items.length ? (
                <Fragment key={loc}>
                  <div className="text-slate-500 mt-1">{loc} ({items.length})</div>
                  <div className="font-mono text-slate-700 max-h-40 overflow-y-auto">{items.map(i => <div key={i}>{i}</div>)}</div>
                </Fragment>
              ) : null;
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

// ── History ──────────────────────────────────────────────────────────────────

function History({ state, onChanged }: { state: State; onChanged: () => void }) {
  const [form, setForm] = useState<{ kind: 'manual_cycle' | 'off_cycle'; poDate: string; total: string; note: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    if (!form) return;
    setError(null);
    try { await post('/api/supply-po', { action: 'logRun', kind: form.kind, poDate: form.poDate, total: Number(form.total), note: form.note }); setForm(null); onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  async function remove(id: string) {
    if (!window.confirm('Delete this logged PO from the history?')) return;
    try { await post('/api/supply-po', { action: 'deleteRun', id }); onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  const label = { cycle: 'Cycle (Drafts)', manual_cycle: 'Cycle (logged)', off_cycle: 'Off-cycle' } as const;
  return (
    <details className={card}>
      <summary className="px-4 py-3 cursor-pointer text-sm font-semibold text-slate-700">
        <HelpTip id="inv.supplyPo.history">PO history</HelpTip> <span className="font-normal text-slate-500">({state.runs.length})</span>
      </summary>
      <div className="px-4 pb-4 space-y-2 text-xs">
        {state.runsError && <div className="text-rose-600">History unavailable: {state.runsError}. Has the supply_po_runs migration been applied?</div>}
        {state.access.isAdmin && !form && (
          <button className="text-indigo-600 hover:underline" onClick={() => setForm({ kind: 'manual_cycle', poDate: today(), total: '', note: '' })}>
            + Log a PO made outside this tool
          </button>
        )}
        {form && (
          <div className="flex flex-wrap items-center gap-2">
            <select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value as 'manual_cycle' | 'off_cycle' })} className={input}>
              <option value="manual_cycle">Cycle placed by hand</option>
              <option value="off_cycle">Off-cycle PO</option>
            </select>
            <input type="date" value={form.poDate} onChange={e => setForm({ ...form, poDate: e.target.value })} className={input} />
            <input value={form.total} onChange={e => setForm({ ...form, total: e.target.value.replace(/[^\d.]/g, '') })} placeholder="Total $" className={`${input} w-28`} />
            <input value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} placeholder="Note (e.g. mini PO for 6x8 SB frames)" className={`${input} w-72`} />
            <button className="text-indigo-600 hover:underline" onClick={save}>Save</button>
            <button className="text-slate-500 hover:underline" onClick={() => setForm(null)}>Cancel</button>
          </div>
        )}
        {error && <div className="text-rose-600">{error}</div>}
        {state.runs.length > 0 && (
          <table className="min-w-full">
            <thead className="text-slate-500"><tr>
              {['PO date', 'Kind', 'Total', 'Target', 'Katana POs', 'Note', 'By', ''].map(h => <th key={h} className="px-2 py-1 text-left font-medium">{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {state.runs.map(run => (
                <tr key={run.id}>
                  <td className="px-2 py-1 whitespace-nowrap">{fmtDate(run.po_date)}</td>
                  <td className="px-2 py-1">{label[run.kind]}</td>
                  <td className="px-2 py-1">{money(run.total)}</td>
                  <td className="px-2 py-1 text-slate-500">{run.cycle_target !== null ? money(run.cycle_target) : ''}</td>
                  <td className="px-2 py-1">
                    {run.katana_pos.map(k => <a key={k.id} href={KATANA_PO_URL(k.id)} target="_blank" rel="noreferrer" className="block text-indigo-600 hover:underline">{k.order_no}</a>)}
                  </td>
                  <td className="px-2 py-1 text-slate-600">{run.note}</td>
                  <td className="px-2 py-1 text-slate-500 whitespace-nowrap">{run.created_by}</td>
                  <td className="px-2 py-1">{state.access.isAdmin && run.kind !== 'cycle' && <button className="text-rose-600 hover:underline" onClick={() => remove(run.id)}>Delete</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </details>
  );
}

// ── Targets & settings (admins) ──────────────────────────────────────────────

function TargetsAndSettings({ state, onChanged }: { state: State; onChanged: () => void }) {
  const [targets, setTargets] = useState(state.targets.map(t => ({ date: t.date, target: String(t.target) })));
  const [s, setS] = useState(state.settings);
  const [msg, setMsg] = useState<string | null>(null);
  const sum = targets.reduce((t, x) => t + (Number(x.target) || 0), 0);

  async function act(body: unknown, ok: string) {
    setMsg(null);
    try { await post('/api/supply-po', body); setMsg(ok); onChanged(); }
    catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
  }
  const num = (k: keyof Settings) => (
    <input value={String(s[k] ?? '')} onChange={e => setS({ ...s, [k]: e.target.value === '' ? null : Number(e.target.value) })} className={`${input} w-20`} />
  );
  const lead = (k: 'planningLeadWeeks' | 'actualLeadWeeks', sup: typeof BS | typeof INLINE) => (
    <input value={String(s[k][sup])} onChange={e => setS({ ...s, [k]: { ...s[k], [sup]: Number(e.target.value) } })} className={`${input} w-14`} />
  );

  return (
    <details className={card}>
      <summary className="px-4 py-3 cursor-pointer text-sm font-semibold text-slate-700">
        <HelpTip id="inv.supplyPo.settings">Spending targets &amp; settings</HelpTip>
        <span className="font-normal text-slate-500"> · {targets.length} POs, {money(sum)}{state.targetsEdited ? ' (edited)' : ' (plan seed)'}</span>
      </summary>
      <div className="px-4 pb-4 grid gap-6 lg:grid-cols-2 text-xs">
        <div className="space-y-2">
          <div className="font-semibold text-slate-700">&ldquo;Their curve at ~half&rdquo;: target per PO date</div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 max-w-md">
            {targets.map((t, i) => (
              <div key={i} className="flex items-center gap-1">
                <input type="date" value={t.date} onChange={e => setTargets(targets.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)))} className={`${input} text-xs`} />
                <input value={t.target} onChange={e => setTargets(targets.map((x, j) => (j === i ? { ...x, target: e.target.value.replace(/[^\d.]/g, '') } : x)))} className={`${input} w-20 text-xs`} />
                <button className="text-slate-400 hover:text-rose-600" title="Remove" onClick={() => setTargets(targets.filter((_, j) => j !== i))}>×</button>
              </div>
            ))}
          </div>
          <div className="flex gap-3 items-center">
            <button className="text-indigo-600 hover:underline" onClick={() => setTargets([...targets, { date: '', target: '' }])}>+ Add PO date</button>
            <button className={btn} onClick={() => act({ action: 'saveTargets', targets: targets.map(t => ({ date: t.date, target: Number(t.target) })) }, 'Targets saved.')}>Save targets</button>
            {state.targetsEdited && <button className="text-slate-500 hover:underline" onClick={() => window.confirm('Go back to the seeded plan values?') && act({ action: 'resetTargets' }, 'Targets reset to the plan seed.')}>Reset to plan seed</button>}
            <span className="text-slate-500">Total {money(sum)}</span>
          </div>
        </div>
        <div className="space-y-2">
          <div className="font-semibold text-slate-700">Settings</div>
          <table>
            <tbody className="[&_td]:py-0.5 [&_td]:pr-3">
              <tr><td>Planning lead time, weeks (sizes quantities)</td><td>B&amp;S {lead('planningLeadWeeks', BS)} InLine {lead('planningLeadWeeks', INLINE)}</td></tr>
              <tr><td>Actual lead time, weeks (arrival for flags)</td><td>B&amp;S {lead('actualLeadWeeks', BS)} InLine {lead('actualLeadWeeks', INLINE)}</td></tr>
              <tr><td>Cover for moved InLine parts, weeks</td><td>{num('movedCoverWeeks')}</td></tr>
              <tr><td>Cover search, weeks (min / max)</td><td>{num('minCoverWeeks')} {num('maxCoverWeeks')}</td></tr>
              <tr><td>Max over target, % (blank = no cap)</td><td>{num('overshootPct')}</td></tr>
              <tr><td>Minimum per location, $</td><td>{num('minPerLocation')}</td></tr>
              <tr><td>First week that can count as full</td><td><input type="date" value={s.firstFullWeek} onChange={e => setS({ ...s, firstFullWeek: e.target.value })} className={input} /></td></tr>
              <tr><td>A queue week is full at, % of plan lines</td><td>{num('fullWeekPct')}</td></tr>
              <tr><td>Bouquets-received window, weeks (length / ends before PO week)</td><td>{num('shareWindowWeeks')} {num('shareWindowLagWeeks')}</td></tr>
              <tr><td>&ldquo;Needed soon&rdquo; within, weeks after arrival</td><td>{num('neededSoonWeeks')}</td></tr>
              <tr><td>Demand horizon, weeks</td><td>{num('horizonWeeks')}</td></tr>
              <tr><td>Exact fill starts from</td><td>
                <select value={s.fillFrom} onChange={e => setS({ ...s, fillFrom: e.target.value as Settings['fillFrom'] })} className={input}>
                  <option value="coverMinus1">cover − 1 (finer)</option>
                  <option value="cover4">need-only (Nov/Dec scripts)</option>
                </select>
              </td></tr>
            </tbody>
          </table>
          <div className="flex gap-3 items-center">
            <button className={btn} onClick={() => act({ action: 'saveSettings', settings: s }, 'Settings saved. Rebuild to apply.')}>Save settings</button>
            <button className="text-slate-500 hover:underline" onClick={() => setS(state.defaults)}>Defaults</button>
          </div>
        </div>
        {msg && <div className="lg:col-span-2 text-slate-600">{msg}</div>}
      </div>
    </details>
  );
}

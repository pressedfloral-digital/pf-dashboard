'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DEPARTMENTS, DEPT_STATUSES, STATUS_LABELS, daysSince, inScope, summarize,
  type Department, type OwnershipScope, type StatusItem,
} from '@/lib/statusOwnership';

// Status ownership (in-progress view, visible only to users on
// PREVIEW_VIEW_USER_IDS — see src/lib/previewAccess.ts).
//
// For a manager: every status their department owns at their location, how
// many projects are in each, and how long those projects have been waiting.
// Click a status to list its projects, longest-waiting first.

interface ManagerOption extends OwnershipScope { id: string; name: string; role: string }
interface Payload { items: StatusItem[]; managers: ManagerOption[]; failedMonths: string[]; testOrdersHidden: number; generatedAt: string }

const LOCATIONS = ['Utah', 'Georgia'] as const;
const EVERYONE = '__all__';

const DEPT_STYLE: Record<Department, { box: string; text: string; ring: string }> = {
  Preservation: { box: 'bg-green-50 border-green-200',   text: 'text-green-800',  ring: 'ring-green-500' },
  Design:       { box: 'bg-indigo-50 border-indigo-200', text: 'text-indigo-800', ring: 'ring-indigo-500' },
  Fulfillment:  { box: 'bg-amber-50 border-amber-200',   text: 'text-amber-800',  ring: 'ring-amber-500' },
};

/** '2026-10' → 'Oct 2026' */
function fmtMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'short', year: 'numeric' });
}

function fmtAvg(d: number | null): string {
  return d === null ? '—' : `${d.toFixed(1)} d`;
}
function fmtWhole(d: number | null): string {
  return d === null ? '—' : `${Math.floor(d)} d`;
}

export default function PreviewPage() {
  const [data, setData]         = useState<Payload | null>(null);
  const [error, setError]       = useState<string | null>(null);
  const [loading, setLoading]   = useState(true);
  const [viewAs, setViewAs]     = useState(EVERYONE);
  const [location, setLocation] = useState<string>('All');
  const [open, setOpen]         = useState<string | null>(null);

  const fetchData = useCallback(() => {
    fetch('/api/preview/status-ownership')
      .then(async res => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
        return body as Payload;
      })
      .then(d => { setData(d); setError(null); })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);

  function load() {
    setLoading(true);
    setError(null);
    fetchData();
  }

  const manager = data?.managers.find(m => m.id === viewAs) ?? null;

  // A manager's location is fixed by their profile; "All managers" (and
  // managers with no location) can switch between locations.
  const scope: OwnershipScope = useMemo(() => {
    const loc = manager?.location ?? (location === 'All' ? null : location);
    return { location: loc, departments: manager ? manager.departments : [...DEPARTMENTS] };
  }, [manager, location]);

  const now = useMemo(() => (data ? new Date(data.generatedAt).getTime() : 0), [data]);
  const scoped = useMemo(() => (data?.items ?? []).filter(i => inScope(i, scope)), [data, scope]);
  // Projects the API has no location for can't be placed at Utah or Georgia.
  const noLocation = useMemo(
    () => (scope.location
      ? (data?.items ?? []).filter(i => !i.location && inScope({ ...i, location: scope.location as string }, scope)).length
      : 0),
    [data, scope],
  );

  function changeViewAs(id: string) { setViewAs(id); setOpen(null); }
  function changeLocation(loc: string) { setLocation(loc); setOpen(null); }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold text-slate-800">Status Ownership</h2>
          <span className="text-xs bg-amber-50 text-amber-700 px-2 py-0.5 rounded-full border border-amber-200">
            Only visible to you
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="text-slate-500" htmlFor="viewAs">View as</label>
          <select
            id="viewAs"
            className="border border-slate-200 rounded-lg px-3 py-1.5 bg-white"
            value={viewAs}
            onChange={e => changeViewAs(e.target.value)}
            disabled={!data}
          >
            <option value={EVERYONE}>All managers</option>
            {data?.managers.map(m => (
              <option key={m.id} value={m.id}>
                {m.name} — {m.departments.length === DEPARTMENTS.length ? 'GM' : m.departments.join(', ')}, {m.location ?? 'both locations'}
              </option>
            ))}
          </select>
          {!manager?.location && (
            <select
              className="border border-slate-200 rounded-lg px-3 py-1.5 bg-white"
              value={location}
              onChange={e => changeLocation(e.target.value)}
              aria-label="Location"
            >
              <option value="All">All locations</option>
              {LOCATIONS.map(l => <option key={l} value={l}>{l}</option>)}
            </select>
          )}
          <button
            onClick={load}
            disabled={loading}
            className="border border-slate-200 rounded-lg px-3 py-1.5 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {loading && !data && (
        <p className="text-sm text-slate-500">Loading every project&apos;s status. This scans 4 years of orders and takes about 30 seconds…</p>
      )}

      {data && (
        <>
          <p className="text-xs text-slate-500">
            Average days counts how long the projects in each status <em>right now</em> have been there, from the
            last time each project was updated (or its order date if it was never updated). An edit that doesn&apos;t
            change the status can reset that date. As of {new Date(data.generatedAt).toLocaleString()}.
            {data.failedMonths.length > 0 && (
              <span className="text-red-600">
                {' '}Orders from {data.failedMonths.map(fmtMonth).join(', ')} didn&apos;t load, so projects from
                {data.failedMonths.length === 1 ? ' that month' : ' those months'} are missing. Try Refresh.
              </span>
            )}
            {data.testOrdersHidden > 0 && (
              <span> {data.testOrdersHidden} test-order project{data.testOrdersHidden === 1 ? ' is' : 's are'} hidden.</span>
            )}
            {noLocation > 0 && (
              <span> {noLocation} project{noLocation === 1 ? ' has' : 's have'} no location set and only appear under All locations.</span>
            )}
          </p>

          {scope.departments.map(dept => {
            const statuses = DEPT_STATUSES[dept];
            const summaries = summarize(scoped, statuses, now);
            const style = DEPT_STYLE[dept];
            const openHere = open && statuses.includes(open) ? open : null;
            return (
              <section key={dept} className={`rounded-xl border p-4 space-y-3 ${style.box}`}>
                <h3 className={`text-sm font-semibold ${style.text}`}>
                  {dept} · {summaries.reduce((a, s) => a + s.count, 0)} projects
                </h3>
                <div className="grid gap-3 grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
                  {summaries.map(s => (
                    <button
                      key={s.status}
                      onClick={() => setOpen(open === s.status ? null : s.status)}
                      aria-expanded={open === s.status}
                      className={`text-left rounded-lg border border-slate-200 bg-white p-3 hover:shadow-sm transition ${open === s.status ? `ring-2 ${style.ring}` : ''}`}
                    >
                      <div className="text-xs font-medium text-slate-500">{STATUS_LABELS[s.status] ?? s.status}</div>
                      <div className="text-2xl font-semibold text-slate-800 tabular-nums">{s.count}</div>
                      <div className="text-xs text-slate-600 tabular-nums">avg {fmtAvg(s.avgDays)} in status</div>
                      <div className="text-xs text-slate-400 tabular-nums">longest {fmtWhole(s.maxDays)}</div>
                    </button>
                  ))}
                </div>
                {openHere && (
                  <StatusDrillDown
                    key={`${openHere}|${scope.location ?? 'all'}`}
                    status={openHere}
                    items={scoped.filter(i => i.status === openHere)}
                    now={now}
                    showLocation={!scope.location}
                  />
                )}
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}

type SortCol = 'days' | 'num' | 'eventDate';

// Remounted (via key) whenever the status or location changes, so staff
// is fetched once per list shown.
function StatusDrillDown({ status, items, now, showLocation }: { status: string; items: StatusItem[]; now: number; showLocation: boolean }) {
  const [staff, setStaff]           = useState<Record<string, string> | null>(items.length ? null : {});
  const [staffError, setStaffError] = useState(false);
  const [sort, setSort]             = useState<{ col: SortCol; dir: 1 | -1 }>({ col: 'days', dir: -1 });
  const [nums] = useState(() => [...new Set(items.map(i => i.num))]);

  useEffect(() => {
    if (!nums.length) return;
    let cancelled = false;
    fetch('/api/preview/status-ownership/staff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, nums }),
    })
      .then(res => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then(d => { if (!cancelled) setStaff(d.staff ?? {}); })
      .catch(() => { if (!cancelled) { setStaff({}); setStaffError(true); } });
    return () => { cancelled = true; };
  }, [status, nums]);

  const rows = useMemo(() => {
    const withDays = items.map(i => ({ ...i, days: daysSince(i.since, now) }));
    return withDays.sort((a, b) => {
      let c = 0;
      if (sort.col === 'days') c = (a.days ?? -1) - (b.days ?? -1);
      else if (sort.col === 'num') c = a.num.localeCompare(b.num, undefined, { numeric: true });
      else c = (a.eventDate || '9999').localeCompare(b.eventDate || '9999');
      return c * sort.dir;
    });
  }, [items, now, sort]);

  const th = (col: SortCol, label: string) => (
    <th className="px-3 py-2 text-left font-medium">
      <button
        className="hover:text-slate-800"
        onClick={() => setSort(s => ({ col, dir: s.col === col ? (s.dir === 1 ? -1 : 1) : col === 'days' ? -1 : 1 }))}
      >
        {label}{sort.col === col ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );

  return (
    <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
      <div className="px-3 py-2 text-sm font-medium text-slate-700 border-b border-slate-100 flex justify-between">
        <span>{STATUS_LABELS[status] ?? status} · {items.length} projects</span>
        {staffError && <span className="text-xs text-red-600">Couldn&apos;t load assigned staff</span>}
        {nums.length > 400 && <span className="text-xs text-slate-400">Assigned staff shown for the first 400 orders</span>}
      </div>
      {items.length === 0 ? (
        <p className="px-3 py-4 text-sm text-slate-500">No projects in this status.</p>
      ) : (
        <div className="max-h-[32rem] overflow-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 sticky top-0">
              <tr>
                {th('num', 'Project ID')}
                <th className="px-3 py-2 text-left font-medium">Customer</th>
                <th className="px-3 py-2 text-left font-medium">Variant</th>
                <th className="px-3 py-2 text-left font-medium">Assigned</th>
                {showLocation && <th className="px-3 py-2 text-left font-medium">Location</th>}
                {th('eventDate', 'Event date')}
                <th className="px-3 py-2 text-left font-medium">In status since</th>
                {th('days', 'Days in status')}
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.key} className="border-t border-slate-100">
                  <td className="px-3 py-1.5 font-medium text-slate-800 tabular-nums">{r.num}</td>
                  <td className="px-3 py-1.5 text-slate-700">{r.name || '—'}</td>
                  <td className="px-3 py-1.5 text-slate-500">{r.variant || '—'}</td>
                  <td className="px-3 py-1.5 text-slate-600">{staff === null ? '…' : staff[r.num] || '—'}</td>
                  {showLocation && <td className="px-3 py-1.5 text-slate-500">{r.location || '—'}</td>}
                  <td className="px-3 py-1.5 text-slate-500 tabular-nums">{r.eventDate || '—'}</td>
                  <td className="px-3 py-1.5 text-slate-500 tabular-nums whitespace-nowrap">
                    {r.since ? r.since.split('T')[0] : '—'}
                    {r.sinceIsOrderDate && r.since && (
                      <span className="ml-1 text-[10px] text-slate-400" title="Never updated, so this is the order date">(order date)</span>
                    )}
                  </td>
                  <td className="px-3 py-1.5 font-semibold text-slate-800 tabular-nums">{fmtWhole(r.days)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

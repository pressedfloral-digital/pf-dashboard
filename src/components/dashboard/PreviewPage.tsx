'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DEPARTMENTS, DEPT_STATUSES, STATUS_LABELS, STATUS_LOG_START, daysSince, inScope, summarize, usualDays,
  type Department, type OwnershipScope, type StatusItem, type UsualTime,
} from '@/lib/statusOwnership';
import { FLAGS, type Cleared, type FlagKey } from '@/lib/projectFlags';

// Status ownership (in-progress view, visible only to users on
// PREVIEW_VIEW_USER_IDS — see src/lib/previewAccess.ts).
//
// For a manager: every status their department owns at their location, how
// many projects are in each, and how long those projects have been waiting.
// Click a status to list its projects, longest-waiting first.
//
// Projects that clearly aren't work (cancelled, shipped, shipping labels…) are
// left out, and doubtful ones move to a "Needs review" bucket until someone
// marks them as fine; all can be listed. The rules are in src/lib/projectFlags.ts.

interface ManagerOption extends OwnershipScope { id: string; name: string; role: string }
interface Payload {
  items: StatusItem[]; managers: ManagerOption[]; failedMonths: string[]; testOrdersHidden: number; generatedAt: string;
  usual: UsualTime[];
  statusLog: { syncedThrough: string | null; caughtUp: boolean };
  statusLogError: string | null;
  shopify: { checkedAt: string | null; unchecked: number; adminUrl: string };
  shopifyError: string | null;
  reviewsError: string | null;
}

const LOCATIONS = ['Utah', 'Georgia'] as const;
const EVERYONE = '__all__';
const CLEARED = '__cleared__'; // `open` value for the "Marked as fine" list

/** A button on each row of a list. */
interface RowAction { label: string; run: (item: StatusItem) => void; saving: ReadonlySet<string> }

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

/** `atLeast` marks a minimum: '351+ d'. */
function fmtAvg(d: number | null, atLeast = false): string {
  return d === null ? '—' : `${d.toFixed(1)}${atLeast ? '+' : ''} d`;
}
function fmtWhole(d: number | null, atLeast = false): string {
  return d === null ? '—' : `${Math.floor(d)}${atLeast ? '+' : ''} d`;
}
/** Local calendar day of a timestamp, YYYY-MM-DD. */
function fmtDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-CA');
}

export default function PreviewPage() {
  const [data, setData]         = useState<Payload | null>(null);
  const [error, setError]       = useState<string | null>(null);
  const [loading, setLoading]   = useState(true);
  const [viewAs, setViewAs]     = useState(EVERYONE);
  const [location, setLocation] = useState<string>('All');
  const [open, setOpen]         = useState<string | null>(null);
  const [saving, setSaving]       = useState<ReadonlySet<string>>(new Set()); // uuids
  const [saveError, setSaveError] = useState<string | null>(null);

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

  // Marks a project in "Needs review" as fine, or undoes that. The page
  // updates once it's saved, without reloading everything.
  async function setReviewed(item: StatusItem, fine: boolean) {
    const id = item.uuid;
    if (!id || saving.has(id)) return;
    setSaving(s => new Set(s).add(id));
    setSaveError(null);
    try {
      const res = fine
        ? await fetch('/api/preview/status-ownership/reviews', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, flag: item.flag, status: item.status }),
          })
        : await fetch(`/api/preview/status-ownership/reviews?id=${id}`, { method: 'DELETE' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      const cleared: Cleared | null = fine ? body.cleared : null;
      setData(d => d && { ...d, items: d.items.map(i => (i.uuid === id ? { ...i, cleared } : i)) });
    } catch (e) {
      setSaveError(`Couldn't save #${item.num}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(s => { const next = new Set(s); next.delete(id); return next; });
    }
  }

  const manager = data?.managers.find(m => m.id === viewAs) ?? null;

  // A manager's location is fixed by their profile; "All managers" (and
  // managers with no location) can switch between locations.
  const scope: OwnershipScope = useMemo(() => {
    const loc = manager?.location ?? (location === 'All' ? null : location);
    return { location: loc, departments: manager ? manager.departments : [...DEPARTMENTS] };
  }, [manager, location]);

  const now = useMemo(() => (data ? new Date(data.generatedAt).getTime() : 0), [data]);
  const inView = useMemo(() => (data?.items ?? []).filter(i => inScope(i, scope)), [data, scope]);
  const scoped = useMemo(() => inView.filter(i => !i.flag || i.cleared), [inView]);
  const review = useMemo(() => inView.filter(i => i.flag && FLAGS[i.flag].action === 'review' && !i.cleared), [inView]);
  const cleared = useMemo(() => inView.filter(i => i.cleared), [inView]);
  const hidden = useMemo(() => inView.filter(i => i.flag && FLAGS[i.flag].action === 'hide'), [inView]);
  // Projects the API has no location for can't be placed at Utah or Georgia.
  const noLocation = useMemo(
    () => (scope.location
      ? (data?.items ?? []).filter(i => (!i.flag || i.cleared) && !i.location && inScope({ ...i, location: scope.location as string }, scope)).length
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
            Average days counts how long the projects in each status <em>right now</em> have been there, from the date
            each one moved into it. Usual is the median for projects that left the status in the last 90 days. A +
            means at least that long: some projects haven&apos;t moved since before 2026, when this log starts.
            As of {new Date(data.generatedAt).toLocaleString()}.
            {data.statusLogError ? (
              <span className="text-red-600"> Status dates didn&apos;t load, so days in status are blank: {data.statusLogError}</span>
            ) : !data.statusLog.caughtUp && (
              <span className="text-amber-700">
                {' '}Status dates are still being copied
                {data.statusLog.syncedThrough ? ` (done through ${fmtDay(data.statusLog.syncedThrough)})` : ''}, so days
                in status are incomplete for now.
              </span>
            )}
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

          {data.shopifyError ? (
            <p className="text-xs text-red-600">The Shopify check didn&apos;t load, so cancelled and shipped projects may be included: {data.shopifyError}</p>
          ) : data.shopify.unchecked > 0 && (
            <p className="text-xs text-amber-700">
              {data.shopify.unchecked} order{data.shopify.unchecked === 1 ? ' hasn’t' : 's haven’t'} been checked against Shopify yet. The check runs every 4 hours.
            </p>
          )}

          {data.reviewsError && (
            <p className="text-xs text-red-600">Projects marked as fine didn&apos;t load, so they&apos;re back in review for now: {data.reviewsError}</p>
          )}
          {saveError && (
            <div role="alert" className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 rounded-lg border border-red-200 bg-white px-4 py-2 text-sm text-red-600 shadow-lg">
              {saveError}
              <button onClick={() => setSaveError(null)} className="text-slate-500 hover:text-slate-800">Dismiss</button>
            </div>
          )}

          <FlagSection
            title="Needs review"
            note="Not counted in the departments below until someone marks them as fine."
            action={{ label: 'This one’s fine', run: i => setReviewed(i, true), saving }}
            items={review} now={now} showLocation={!scope.location} adminUrl={data.shopify.adminUrl}
            open={open} onOpen={setOpen}
            box="bg-rose-50 border-rose-200" text="text-rose-800" ring="ring-rose-500"
          />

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
                  {summaries.map(s => {
                    const usual = usualDays(data.usual, s.status, scope.location);
                    const inReview = review.filter(i => i.status === s.status).length;
                    return (
                    <button
                      key={s.status}
                      onClick={() => setOpen(open === s.status ? null : s.status)}
                      aria-expanded={open === s.status}
                      className={`flex flex-col items-start text-left rounded-lg border border-slate-200 bg-white p-3 hover:shadow-sm transition ${open === s.status ? `ring-2 ${style.ring}` : ''}`}
                    >
                      <div className="text-xs font-medium text-slate-500">{STATUS_LABELS[s.status] ?? s.status}</div>
                      <div className="text-2xl font-semibold text-slate-800 tabular-nums">{s.count}</div>
                      <div className="text-xs text-slate-600 tabular-nums">avg {fmtAvg(s.avgDays, s.atLeast)} in status</div>
                      {usual !== null && <div className="text-xs text-slate-500 tabular-nums">usually {fmtAvg(usual)}</div>}
                      <div className="text-xs text-slate-400 tabular-nums">longest {fmtWhole(s.maxDays, s.atLeast)}</div>
                      {s.unknown > 0 && s.avgDays !== null && <div className="text-xs text-slate-400 tabular-nums">{s.unknown} with no date</div>}
                      {inReview > 0 && <div className="text-xs text-rose-700 tabular-nums">+{inReview} in review</div>}
                    </button>
                    );
                  })}
                </div>
                {openHere && (
                  <StatusDrillDown
                    key={`${openHere}|${scope.location ?? 'all'}`}
                    status={openHere}
                    items={scoped.filter(i => i.status === openHere)}
                    now={now}
                    showLocation={!scope.location}
                    adminUrl={data.shopify.adminUrl}
                  />
                )}
              </section>
            );
          })}

          {cleared.length > 0 && (
            <section className="rounded-xl border p-4 space-y-3 bg-slate-50 border-slate-200">
              <button className="text-left" onClick={() => setOpen(open === CLEARED ? null : CLEARED)} aria-expanded={open === CLEARED}>
                <h3 className="text-sm font-semibold text-slate-600">
                  Marked as fine · {cleared.length} project{cleared.length === 1 ? '' : 's'} <span className="font-normal text-blue-700">{open === CLEARED ? 'Hide' : 'Show'}</span>
                </h3>
                <p className="text-xs text-slate-500">Counted in the departments above. One comes back for review if its reason or status changes.</p>
              </button>
              {open === CLEARED && (
                <StatusDrillDown
                  status={null} title="Marked as fine" items={cleared} now={now}
                  showLocation={!scope.location} adminUrl={data.shopify.adminUrl}
                  action={{ label: 'Undo', run: i => setReviewed(i, false), saving }}
                />
              )}
            </section>
          )}

          <FlagSection
            title="Hidden"
            note="Clearly not work to do, so left out of every count above."
            items={hidden} now={now} showLocation={!scope.location} adminUrl={data.shopify.adminUrl}
            open={open} onOpen={setOpen}
            box="bg-slate-50 border-slate-200" text="text-slate-600" ring="ring-slate-400"
          />
        </>
      )}
    </div>
  );
}

/** One bucket of flagged projects: a card per reason, click to list them. */
function FlagSection({ title, note, items, now, showLocation, adminUrl, open, onOpen, action, box, text, ring }: {
  title: string; note: string; items: StatusItem[]; now: number; showLocation: boolean; adminUrl: string;
  open: string | null; onOpen: (key: string | null) => void; action?: RowAction; box: string; text: string; ring: string;
}) {
  if (!items.length) return null;
  const reasons = (Object.keys(FLAGS) as FlagKey[])
    .map(flag => ({ flag, here: items.filter(i => i.flag === flag) }))
    .filter(r => r.here.length);
  const openReason = reasons.find(r => r.flag === open);
  return (
    <section className={`rounded-xl border p-4 space-y-3 ${box}`}>
      <div>
        <h3 className={`text-sm font-semibold ${text}`}>{title} · {items.length} projects</h3>
        <p className="text-xs text-slate-500">{note}</p>
      </div>
      <div className="grid gap-3 grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
        {reasons.map(({ flag, here }) => (
          <button
            key={flag}
            onClick={() => onOpen(open === flag ? null : flag)}
            aria-expanded={open === flag}
            className={`flex flex-col items-start text-left rounded-lg border border-slate-200 bg-white p-3 hover:shadow-sm transition ${open === flag ? `ring-2 ${ring}` : ''}`}
          >
            <div className="text-2xl font-semibold text-slate-800 tabular-nums">{here.length}</div>
            <div className="text-xs text-slate-600">{FLAGS[flag].label}</div>
          </button>
        ))}
      </div>
      {openReason && (
        <StatusDrillDown
          key={`${openReason.flag}|${showLocation}`}
          status={null}
          title={FLAGS[openReason.flag].label}
          items={openReason.here}
          now={now}
          showLocation={showLocation}
          adminUrl={adminUrl}
          action={action}
        />
      )}
    </section>
  );
}

type SortCol = 'days' | 'num' | 'eventDate';

// Remounted (via key) whenever the status or location changes, so staff
// is fetched once per list shown. A list of flagged projects spans statuses
// (status = null), so it shows each one's status instead of who's assigned.
function StatusDrillDown({ status, title, items, now, showLocation, adminUrl, action }: {
  status: string | null; title?: string; items: StatusItem[]; now: number; showLocation: boolean; adminUrl: string; action?: RowAction;
}) {
  const [staff, setStaff]           = useState<Record<string, string> | null>(items.length && status ? null : {});
  const [staffError, setStaffError] = useState(false);
  const [sort, setSort]             = useState<{ col: SortCol; dir: 1 | -1 }>({ col: 'days', dir: -1 });
  const [nums] = useState(() => [...new Set(items.map(i => i.num))]);

  useEffect(() => {
    if (!nums.length || !status) return;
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
        <span>{title ?? (status ? STATUS_LABELS[status] ?? status : '')} · {items.length} projects</span>
        {staffError && <span className="text-xs text-red-600">Couldn&apos;t load assigned staff</span>}
        {status && nums.length > 400 && <span className="text-xs text-slate-400">Assigned staff shown for the first 400 orders</span>}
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
                <th className="px-3 py-2 text-left font-medium">{status ? 'Variant' : 'Product'}</th>
                <th className="px-3 py-2 text-left font-medium">{status ? 'Assigned' : 'Status'}</th>
                {showLocation && <th className="px-3 py-2 text-left font-medium">Location</th>}
                {th('eventDate', 'Event date')}
                <th className="px-3 py-2 text-left font-medium">In status since</th>
                {th('days', 'Days in status')}
                {action && <th className="px-3 py-2"><span className="sr-only">Action</span></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.key} className="border-t border-slate-100">
                  <td className="px-3 py-1.5 font-medium text-slate-800 tabular-nums">
                    {r.shopifyId
                      ? <a href={adminUrl + r.shopifyId} target="_blank" rel="noreferrer" title="Open in Shopify" className="text-blue-700 hover:underline">{r.num}</a>
                      : r.num}
                  </td>
                  <td className="px-3 py-1.5 text-slate-700">{r.name || '—'}</td>
                  <td className="px-3 py-1.5 text-slate-500">{(status ? r.variant : [r.product, r.variant].filter(Boolean).join(' · ')) || '—'}</td>
                  <td className="px-3 py-1.5 text-slate-600">{!status ? STATUS_LABELS[r.status] ?? r.status : staff === null ? '…' : staff[r.num] || '—'}</td>
                  {showLocation && <td className="px-3 py-1.5 text-slate-500">{r.location || '—'}</td>}
                  <td className="px-3 py-1.5 text-slate-500 tabular-nums">{r.eventDate || '—'}</td>
                  <td className="px-3 py-1.5 text-slate-500 tabular-nums whitespace-nowrap">
                    {!r.since ? '—' : r.sinceIsAtLeast ? `before ${STATUS_LOG_START.slice(0, 10)}` : fmtDay(r.since)}
                  </td>
                  <td className="px-3 py-1.5 font-semibold text-slate-800 tabular-nums">{fmtWhole(r.days, r.sinceIsAtLeast)}</td>
                  {action && (
                    <td className="px-3 py-1.5 text-right whitespace-nowrap">
                      {r.cleared && r.flag && (
                        <span className="mr-2 text-slate-400">
                          {FLAGS[r.flag].label} · cleared{r.cleared.by ? ` by ${r.cleared.by}` : ''} {fmtDay(r.cleared.at)}
                        </span>
                      )}
                      {r.uuid && (
                        <button
                          onClick={() => action.run(r)}
                          disabled={action.saving.has(r.uuid)}
                          aria-label={`${action.label}: ${r.num}`}
                          className="rounded-md border border-slate-200 bg-white px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {action.saving.has(r.uuid) ? 'Saving…' : action.label}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

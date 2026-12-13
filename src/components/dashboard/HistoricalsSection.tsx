'use client';

import { useState, useMemo, useRef, useEffect } from 'react';
import { useActualsWithPayroll } from './useActualsWithPayroll';
import type { EnrichedActual } from './useActualsWithPayroll';
import { getMondayDate } from '@/lib/weekDates';
import { isActiveGm, activeGmNames } from '@/lib/managers';
import { MemberTierBadges } from './MemberTierBadge';
import { SyncedOrdersPopover } from './SyncedOrdersPopover';
import { PtoCpoInfo } from './PtoCpoInfo';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { ADJUSTMENT_EDIT_WINDOW_DAYS, netAdjustment, type OrderAdjustment } from '@/lib/orderAdjustments';
import { HelpTip } from './HelpTip';

interface TeamMember {
  id:           string;
  name:         string;
  payType:      'hourly' | 'salary';
  hourlyRate:   number;
  annualSalary: number;
  isManager?:        boolean;
  excludeFromCPO?:   boolean;
}

interface HistoricalsSectionProps {
  department:    'design' | 'preservation' | 'fulfillment' | 'resin';
  location:      'Utah' | 'Georgia';
  members:       TeamMember[];
  ordersLabel:   string;
  onRatioUpdate?: (memberId: string, ratio: number) => void;
  presActuals?:  Record<string, number>;
  onReceivedSaved?: () => void;
  canSeeManagerCPO?: (name: string) => boolean;
}

function fmt$(n: number): string {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
}

function isoDate(d: Date): string { return d.toISOString().split('T')[0]; }

function fmtWeek(iso: string): string {
  return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function getMonthKey(iso: string): string {
  return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

// employee_rate_history/rippling_employees department casing — Title Case,
// distinct from the lowercase-except-Resin convention team_member_week_actuals
// uses (see `actualsDept` below).
const RIPPLING_DEPT: Record<HistoricalsSectionProps['department'], string> = {
  design: 'Design', preservation: 'Preservation', fulfillment: 'Fulfillment', resin: 'Resin',
};

function getAllWeeks(): string[] {
  const start = new Date('2025-12-29T12:00:00');
  const thisMonday = getMondayDate(0);
  const weeks: string[] = [];
  const cur = new Date(start);
  while (cur <= thisMonday) {
    weeks.push(isoDate(cur));
    cur.setDate(cur.getDate() + 7);
  }
  return weeks;
}

// Week-range choices for the weekly grid. A shorter range trims older columns
// off the left-hand side.
const RANGE_OPTIONS: { value: number | 'all'; label: string }[] = [
  { value: 8,     label: '8 wks' },
  { value: 12,    label: '12 wks' },
  { value: 26,    label: '6 mo' },
  { value: 'all', label: 'All' },
];

export function HistoricalsSection({ department, location, members, ordersLabel, onRatioUpdate, presActuals = {}, onReceivedSaved, canSeeManagerCPO = () => false }: HistoricalsSectionProps) {
  const { enrichedActuals, laborRows, loading, refresh, getWeekCosts, getRateForWeek, getManagerDeptCost, getPtoAdjustments } = useActualsWithPayroll(location);
  // Only admins may override an auto-synced order count (enforced again in
  // /api/actuals); everyone else can open the drill-down to see its orders.
  const { user } = useCurrentUser();
  // Manager PTO details (info bubble + full-pay CPO) show a manager's pay:
  // admins and this location's GM only — same rule as /api/kpis.
  const canSeePto = user?.profile.role === 'admin' ||
    (user?.profile.role === 'general_manager' && user.profile.location === location);
  const isAdmin = user?.profile.role === 'admin';
  // Admins, and managers/GMs of this location, can add or remove order
  // numbers from a synced count (enforced again in /api/order-adjustments).
  // Non-admins are held to the same 31-day window as other Historicals edits.
  const canAdjustLocation = isAdmin || (
    (user?.profile.role === 'manager' || user?.profile.role === 'general_manager') &&
    user?.profile.location === location
  );
  const [loadedAt] = useState(() => Date.now());
  const canAdjustWeek = (weekOf: string) =>
    canAdjustLocation && (isAdmin || (loadedAt - new Date(weekOf + 'T12:00:00').getTime()) / 86_400_000 <= ADJUSTMENT_EDIT_WINDOW_DAYS);
  const [adjustments, setAdjustments] = useState<OrderAdjustment[]>([]);
  const loadAdjustments = () => {
    if (department === 'resin') return;
    fetch(`/api/order-adjustments?location=${location}`)
      .then(res => res.ok ? res.json() : { adjustments: [] })
      .then(json => setAdjustments(json.adjustments ?? []))
      .catch(() => {});
  };
  useEffect(loadAdjustments, [location, department]);
  const adjustmentsFor = (weekOf: string, name: string) =>
    adjustments.filter(a => a.department === actualsDept && a.week_of === weekOf && a.member_name === name);
  // team_member_week_actuals stores resin rows as 'Resin' (capitalized) — the
  // other three departments store lowercase. This is the one place that
  // casing difference needs to be bridged.
  const actualsDept = department === 'resin' ? 'Resin' : department;
  const ripplingDept = RIPPLING_DEPT[department];
  const [localEdits, setLocalEdits] = useState<Record<string, Record<string, { hours: number; orders: number }>>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  // Text of the hours cell being typed in. The cell shows Preservation + C&U,
  // so while typing we hold the raw text instead of re-deriving it each key.
  const [hoursDraft, setHoursDraft] = useState<{ key: string; text: string } | null>(null);
  const [managerHours, setManagerHours] = useState<Record<string, number>>({});
  const saveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  // Whether the orders cell was typed in since the last save, per cell — the
  // debounce can fold an orders edit and an hours edit into one request.
  const ordersTouched = useRef<Record<string, boolean>>({});
  const [saveError, setSaveError] = useState<string | null>(null);

  const [receivedEdits, setReceivedEdits] = useState<Record<string, number>>({});
  const [savingReceived, setSavingReceived] = useState<string | null>(null);
  const receivedTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  // Compute sum of presSettings.dailyReceived for a given week
  // (passed in via presActuals prop pathway — we use a simple sum of Mon-Fri)
  function getDailySum(weekOf: string): number | null {
    // presActuals keyed by week_of won't have daily data here;
    // daily sums are computed from presSettings.dailyReceived passed via parent
    // For now we return null (parent can override via presActuals)
    return null;
  }

  function handleReceivedEdit(weekOf: string, val: number) {
    setReceivedEdits(prev => ({ ...prev, [weekOf]: val }));
    if (receivedTimers.current[weekOf]) clearTimeout(receivedTimers.current[weekOf]);
    receivedTimers.current[weekOf] = setTimeout(async () => {
      setSavingReceived(weekOf);
      try {
        await fetch('/api/actuals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'preservation', location, weekOf, received: val }),
        });
        onReceivedSaved?.();
      } catch {}
      setSavingReceived(null);
    }, 800);
  }

  const allWeeks = useMemo(() => getAllWeeks(), []);
  const today = getMondayDate(0);

  const [range, setRange] = useState<number | 'all'>(12);
  const [showInactive, setShowInactive] = useState(false);
  const [syncedDetail, setSyncedDetail] = useState<{ name: string; weekOf: string } | null>(null);
  const [addOrderPick, setAddOrderPick] = useState<{ name: string; weekOf: string } | null>(null);
  // Oldest → newest, trimmed to the most recent `range` weeks.
  const visibleWeeks = useMemo(
    () => (range === 'all' ? allWeeks : allWeeks.slice(-range)),
    [allWeeks, range],
  );
  // Newest data lives on the right, spreadsheet-style — so open both tables
  // scrolled all the way right, and snap back there when the range changes.
  const weeklyScrollRef = useRef<HTMLDivElement>(null);
  const monthlyScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (loading) return;
    for (const el of [weeklyScrollRef.current, monthlyScrollRef.current]) {
      if (el) el.scrollLeft = el.scrollWidth;
    }
  }, [loading, range]);
  // A column starts a new month group when its month differs from the column
  // to its left — the first column of each group gets the thicker border and
  // month label.
  const monthStartWeeks = useMemo(() => {
    const set = new Set<string>();
    visibleWeeks.forEach((w, i) => {
      if (i === 0 || getMonthKey(visibleWeeks[i - 1]) !== getMonthKey(w)) set.add(w);
    });
    return set;
  }, [visibleWeeks]);

  // Filter to this dept — for preservation also include checks_unboxing rows
  const deptActuals = useMemo(() =>
    enrichedActuals.filter(r =>
      r.department === actualsDept ||
      (department === 'preservation' && r.department === 'checks_unboxing')
    ),
    [enrichedActuals, department, actualsDept]
  );

  // Separate checks_unboxing rows for display tinting
  const checksUnboxingActuals = useMemo(() =>
    department === 'preservation'
      ? enrichedActuals.filter(r => r.department === 'checks_unboxing')
      : [],
    [enrichedActuals, department]
  );

  // Auto-update roster ratios
  useMemo(() => {
    if (!onRatioUpdate || deptActuals.length === 0) return;
    const todayIso = new Date().toISOString().split('T')[0];
    members.forEach(m => {
      const last4 = deptActuals
        .filter(r => r.week_of < todayIso && r.member_name === m.name)
        .sort((a, b) => b.week_of.localeCompare(a.week_of))
        .slice(0, 4);
      const totalHours  = last4.reduce((s, r) => s + r.actual_hours, 0);
      const totalOrders = last4.reduce((s, r) => s + r.actual_orders, 0);
      if (totalOrders > 0 && totalHours > 0) {
        onRatioUpdate(m.id, Math.round((totalHours / totalOrders) * 100) / 100);
      }
    });
  }, [deptActuals]); // eslint-disable-line react-hooks/exhaustive-deps

  // The person's own dept row — never their checks_unboxing row, which
  // deptActuals also holds for Preservation. It sorts first, so picking it
  // up hid the person's Preservation hours and orders for that week and
  // showed their C&U hours twice.
  function getActual(weekOf: string, name: string): EnrichedActual | undefined {
    return deptActuals.find(r => r.week_of === weekOf && r.member_name === name && r.department !== 'checks_unboxing');
  }

  // Checks & Unboxing hours for this person/week (Preservation only).
  function getCUHours(weekOf: string, name: string): number {
    return checksUnboxingActuals
      .filter(r => r.week_of === weekOf && r.member_name === name)
      .reduce((s, r) => s + r.actual_hours, 0);
  }

  // Preservation labor = Preservation + Checks & Unboxing. Payroll files C&U
  // pay under its own department, so it never matches a person's
  // 'preservation' actuals row in enrich() — add it to their Preservation
  // cost here, keyed `${weekOf}|${name}`.
  const checksUnboxingPay = useMemo(() => {
    const map: Record<string, number> = {};
    if (department !== 'preservation') return map;
    for (const r of laborRows) {
      const d = r.department.toLowerCase();
      if (!d.includes('checks') && !d.includes('unboxing')) continue;
      const key = `${r.week_of}|${r.employee}`;
      map[key] = (map[key] ?? 0) + r.gross_pay;
    }
    return map;
  }, [laborRows, department]);

  function getEntry(weekOf: string, name: string): { hours: number; orders: number; cost: number; isActual: boolean; ordersSource?: string } {
    const edit = localEdits[weekOf]?.[name];
    const actual = getActual(weekOf, name);
    const hours  = edit?.hours  ?? actual?.actual_hours  ?? 0;
    const orders = edit?.orders ?? actual?.actual_orders ?? 0;
    const isActual = !edit && (actual?.isActual ?? false);
    // A pending local edit to the order count means the user is typing over
    // this cell — treat it as manual immediately rather than waiting on the
    // save round-trip. An hours-only edit leaves the synced count as-is.
    const ordersSource = edit && edit.orders !== (actual?.actual_orders ?? 0) ? 'manual' : actual?.orders_source;
    // Cost: use enriched cost if actual, else estimate from rate
    let cost = 0;
    if (isActual && actual) {
      cost = actual.cost;
    } else {
      const m = members.find(m => m.name === name);
      if (m) {
        // Use the rate that was actually in effect for this week, not
        // whatever the roster currently shows — otherwise a later rate
        // change would retroactively change past estimated weeks.
        const hist = getRateForWeek(name, ripplingDept, weekOf);
        const payType      = hist?.payType      ?? m.payType;
        const hourlyRate   = hist?.hourlyRate   ?? m.hourlyRate;
        const annualSalary = hist?.annualSalary ?? m.annualSalary;
        if (payType === 'salary') cost = annualSalary / 52;
        else cost = hours * hourlyRate;
        if (m.isManager) {
          const extraHrs = managerHours[`${weekOf}:${name}`] ?? 0;
          if (payType === 'hourly') cost = (hours + extraHrs) * hourlyRate;
          else {
            // A salaried manager's flat weekly-salary/52 estimate above is
            // meaningless once they're split across departments — it makes
            // this cell's cost (and CPO) swing with order count alone rather
            // than reflecting the hours actually worked here. Replace it
            // with the home/away split (see getManagerDeptCost) whenever
            // this person is a known salary manager for this week.
            const split = getManagerDeptCost(name, ripplingDept, weekOf);
            if (split) cost = split.cost;
          }
        }
      }
    }
    cost += checksUnboxingPay[`${weekOf}|${name}`] ?? 0;
    return { hours, orders, cost, isActual, ordersSource };
  }

  function handleEdit(weekOf: string, name: string, field: 'hours' | 'orders', val: number) {
    const existing = getEntry(weekOf, name);
    const updated = { hours: existing.hours, orders: existing.orders, [field]: val };
    setLocalEdits(prev => ({ ...prev, [weekOf]: { ...(prev[weekOf] ?? {}), [name]: updated } }));
    const key = `${weekOf}:${name}`;
    if (field === 'orders') ordersTouched.current[key] = true;
    if (saveTimers.current[key]) clearTimeout(saveTimers.current[key]);
    saveTimers.current[key] = setTimeout(async () => {
      setSavingKey(key);
      const ordersEdited = ordersTouched.current[key] ?? false;
      delete ordersTouched.current[key];
      let error: string | null = null;
      try {
        const res = await fetch('/api/actuals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'team', location, weekOf, department: actualsDept, memberName: name, actualHours: updated.hours, actualOrders: updated.orders, ordersEdited }),
        });
        if (!res.ok) error = (await res.json().catch(() => null))?.error ?? `Save failed (${res.status})`;
        // No refresh() on success — localEdits already reflects the change, avoids disrupting input focus
      } catch {
        error = 'Save failed — check your connection';
      }
      if (error) {
        // Show the saved value again rather than a number that didn't save.
        setLocalEdits(prev => {
          const week = { ...(prev[weekOf] ?? {}) };
          delete week[name];
          return { ...prev, [weekOf]: week };
        });
        setSaveError(`${name}, week of ${fmtWeek(weekOf)}: ${error}`);
      } else {
        setSaveError(null);
      }
      setSavingKey(null);
    }, 800);
  }

  const hasRates = members.some(m =>
    (m.payType === 'hourly' && m.hourlyRate > 0) || (m.payType === 'salary' && m.annualSalary > 0)
  );

  // Also include flex workers (people with hours in this dept not on roster)
  const flexNames = useMemo(() => {
    const rosterNames = new Set(members.map(m => m.name));
    return [...new Set(deptActuals.filter(r => r.actual_hours > 0 && !rosterNames.has(r.member_name)).map(r => r.member_name))];
  }, [deptActuals, members]);

  // Monthly aggregation. totalOrders/totalHours and per-member cost stay
  // fully inclusive of the department manager (CPO should reflect their real
  // cost and production) — ratioHours/ratioOrders exclude them, mirroring
  // the Week-total row's nonMgrHours/nonMgrOrders below, since a salaried
  // manager's own production shouldn't dilute the team's h/ord ratio.
  // totalCost additionally excludes a GM's own pay for any week they were
  // actively in that role — a GM's cost only ever belongs in the flat
  // Incl.-GM combined metric, never a department's CPO (see isActiveGm).
  // The department's total cost for one week — shared by the Week-total row
  // and the Month-total row so the two can never disagree. Department payroll
  // from weekly_labor_cost (for Preservation that includes Checks & Unboxing)
  // plus salaried managers, via getWeekCosts, less an active GM's own pay;
  // falls back to summing each person's cost when no payroll is uploaded yet.
  function weekTeamCost(w: string): { cost: number; isActual: boolean } {
    const weekCosts = getWeekCosts(w);
    const deptKey = department.charAt(0).toUpperCase() + department.slice(1);
    const deptEntry = weekCosts.find(wc => wc.department === deptKey);
    const deptCost = deptEntry?.totalCost ?? 0;
    const memberCost = [...members.map(m => m.name), ...flexNames].reduce((s, name) => {
      const m = members.find(m => m.name === name);
      if (m?.excludeFromCPO) return s;
      if (isActiveGm(location, name, w)) return s;
      return s + getEntry(w, name).cost;
    }, 0);
    const excludedCost = activeGmNames(location, w).reduce((s, name) => s + getEntry(w, name).cost, 0);
    return {
      cost:     deptCost > 0 ? Math.max(0, deptCost - excludedCost) : memberCost,
      isActual: weekCosts.length > 0 && (deptEntry?.isActual ?? false),
    };
  }

  const monthlyData = useMemo(() => {
    const map: Record<string, {
      byMember: Record<string, { hours: number; orders: number; cost: number; isActual: boolean }>;
      totalOrders: number; totalCost: number; totalHours: number; allActual: boolean;
      ratioOrders: number; ratioHours: number;
    }> = {};
    allWeeks.forEach(w => {
      const mk = getMonthKey(w);
      if (!map[mk]) map[mk] = { byMember: {}, totalOrders: 0, totalCost: 0, totalHours: 0, allActual: true, ratioOrders: 0, ratioHours: 0 };
      // Same team cost as that week's Week-total row, so the Month total is
      // exactly the sum of its weeks (and matches All KPIs).
      map[mk].totalCost += weekTeamCost(w).cost;
      [...members, ...flexNames.map(n => ({ id: n, name: n, payType: 'hourly' as const, hourlyRate: 0, annualSalary: 0 }))].forEach(m => {
        const e = getEntry(w, m.name);
        // Preservation hours = Preservation + Checks & Unboxing, for every
        // hours total and ratio, same as the weekly cells.
        const hours = e.hours + getCUHours(w, m.name);
        if (!map[mk].byMember[m.name]) map[mk].byMember[m.name] = { hours: 0, orders: 0, cost: 0, isActual: true };
        map[mk].byMember[m.name].hours  += hours;
        map[mk].byMember[m.name].orders += e.orders;
        map[mk].byMember[m.name].cost   += e.cost;
        if (!e.isActual && e.hours > 0) map[mk].byMember[m.name].isActual = false;
        map[mk].totalOrders += e.orders;
        map[mk].totalHours  += hours;
        if (!('isManager' in m) || !m.isManager) {
          map[mk].ratioOrders += e.orders;
          map[mk].ratioHours  += hours;
        }
        if (!e.isActual && e.hours > 0) map[mk].allActual = false;
      });
    });
    return map;
  }, [allWeeks, deptActuals, localEdits, members, managerHours, flexNames, location, checksUnboxingPay, checksUnboxingActuals, getWeekCosts]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading) return <div className="text-xs text-slate-400 p-4">Loading historicals…</div>;

  // Everyone, for the totals rows. Hidden members only ever have zero data in
  // the visible range, but totals use the full list so they can never drift.
  const allDisplayMembers = [...members.map(m => m.name), ...flexNames];

  // A member is active if they have any orders, hours, C&U hours, or manager
  // hours in the visible weeks. Everyone else is hidden unless showInactive.
  const isActiveInRange = (name: string) => visibleWeeks.some(w => {
    const e = getEntry(w, name);
    if (e.hours > 0 || e.orders > 0) return true;
    if ((managerHours[`${w}:${name}`] ?? 0) > 0) return true;
    return getCUHours(w, name) > 0;
  });
  const activeMembers = allDisplayMembers.filter(isActiveInRange);
  const inactiveCount = allDisplayMembers.length - activeMembers.length;
  const rowMembers = showInactive ? allDisplayMembers : activeMembers;
  const visibleMonths = [...new Set(visibleWeeks.map(getMonthKey))];

  // Synced orders credited to someone who isn't on this roster and has no
  // hours here (e.g. a lead who bulk-assigns Preservation to themselves in the
  // app). They're rightly left out of this table and every rollup (see
  // historicalsRows.ts), but say so — otherwise those orders just vanish.
  const hiddenOrderRows = deptActuals
    .filter(r =>
      r.department === actualsDept &&
      r.actual_orders > 0 &&
      visibleWeeks.includes(r.week_of) &&
      !allDisplayMembers.includes(r.member_name))
    .sort((a, b) => b.week_of.localeCompare(a.week_of) || a.member_name.localeCompare(b.member_name));


  return (
    <div className="space-y-6">
      {syncedDetail && department !== 'resin' && (() => {
        const row = getActual(syncedDetail.weekOf, syncedDetail.name);
        const rowAdjustments = adjustmentsFor(syncedDetail.weekOf, syncedDetail.name);
        const adjustedCount = row?.actual_orders ?? 0;
        // Rows synced before synced_orders existed: back the adjustments out.
        const syncedCount = row?.synced_orders ?? Math.max(0, adjustedCount - netAdjustment(rowAdjustments));
        return (
          <SyncedOrdersPopover
            name={syncedDetail.name}
            department={department}
            start={syncedDetail.weekOf}
            end={(() => { const d = new Date(syncedDetail.weekOf + 'T12:00:00'); d.setDate(d.getDate() + 6); return isoDate(d); })()}
            syncedCount={syncedCount}
            weeklySync
            adjust={{
              location,
              weekOf: syncedDetail.weekOf,
              adjustments: rowAdjustments,
              adjustedCount,
              canAdjust: canAdjustWeek(syncedDetail.weekOf),
              onChanged: () => {
                loadAdjustments();
                refresh();
                // The refreshed row is authoritative; drop any stale typed value.
                setLocalEdits(prev => {
                  const week = { ...(prev[syncedDetail.weekOf] ?? {}) };
                  delete week[syncedDetail.name];
                  return { ...prev, [syncedDetail.weekOf]: week };
                });
              },
            }}
            onClose={() => setSyncedDetail(null)}
          />
        );
      })()}

      {addOrderPick && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-4" onClick={() => setAddOrderPick(null)}>
          <form
            className="w-full max-w-xs rounded-xl bg-white shadow-xl border border-slate-200 p-4 space-y-3 text-xs"
            onClick={e => e.stopPropagation()}
            onSubmit={e => {
              e.preventDefault();
              if (!addOrderPick.name || !addOrderPick.weekOf) return;
              setSyncedDetail(addOrderPick);
              setAddOrderPick(null);
            }}
          >
            <h3 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.adjustOrder">Add or remove an order number</HelpTip></h3>
            <label className="block">
              <span className="text-slate-500">Who did the work</span>
              <select value={addOrderPick.name} onChange={e => setAddOrderPick({ ...addOrderPick, name: e.target.value })}
                className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5">
                <option value="">Choose a person…</option>
                {[...new Set([...members.map(m => m.name), ...flexNames])].sort().map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="text-slate-500">Week</span>
              <select value={addOrderPick.weekOf} onChange={e => setAddOrderPick({ ...addOrderPick, weekOf: e.target.value })}
                className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5">
                {[...allWeeks].reverse().filter(canAdjustWeek).map(w => <option key={w} value={w}>Week of {fmtWeek(w)}</option>)}
              </select>
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAddOrderPick(null)} className="px-3 py-1.5 text-slate-500 hover:text-slate-700">Cancel</button>
              <button type="submit" disabled={!addOrderPick.name}
                className="rounded bg-violet-600 px-3 py-1.5 font-medium text-white hover:bg-violet-700 disabled:opacity-50">Next</button>
            </div>
          </form>
        </div>
      )}

      {hiddenOrderRows.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-5 py-3 text-xs text-amber-800">
          <p className="font-semibold">
            {hiddenOrderRows.reduce((s, r) => s + r.actual_orders, 0)} synced orders aren&apos;t counted below
          </p>
          <p className="mt-0.5 text-amber-700">
            The production app credits them to people who aren&apos;t on the {location} {department} roster and have no hours here.
            Reassign them in the app to whoever did the work (then re-sync), or add the person to the roster.
          </p>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            {hiddenOrderRows.map(r => (
              <li key={`${r.week_of}|${r.member_name}`}>{r.member_name} · {fmtWeek(r.week_of)} · {r.actual_orders}</li>
            ))}
          </ul>
        </div>
      )}

      {/* ── WEEKLY TABLE ── */}
      <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.historicals">Weekly — {department} · {location}</HelpTip></h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Oldest → newest. <span className="text-amber-600 font-medium">Amber</span> = missing actuals.{' '}
              <span className="text-sky-600 font-medium">Blue orders</span> = auto-synced from the production app — click &quot;synced&quot; to see the orders{canAdjustLocation && department !== 'resin' ? ' and add or remove order numbers' : ''}{isAdmin ? ' (admins can also type over the count)' : ''}.{' '}
              <span className="text-violet-600 font-medium">Purple ±</span> = orders a manager added or removed.{' '}
              <span className="text-green-600 font-medium">Green CPO</span> = from Rippling payroll.{' '}
              <span className="text-amber-600 font-medium">Amber CPO</span> = estimated from rate.
            </p>
          </div>
          <div className="flex items-center gap-3">
            {savingKey && <span className="text-xs text-slate-400 italic">Saving…</span>}
            {!savingKey && saveError && (
              <span role="alert" className="text-xs font-medium text-red-600">Not saved — {saveError}</span>
            )}
            {canAdjustLocation && department !== 'resin' && (
              <button
                type="button"
                onClick={() => setAddOrderPick({ name: '', weekOf: [...allWeeks].reverse().find(canAdjustWeek) ?? allWeeks[allWeeks.length - 1] })}
                className="text-xs font-medium text-violet-600 hover:text-violet-800 border border-violet-200 rounded-lg px-2.5 py-1 whitespace-nowrap"
              >
                + Add order #
              </button>
            )}
            {inactiveCount > 0 && (
              <button
                type="button"
                onClick={() => setShowInactive(v => !v)}
                className="text-xs text-slate-500 hover:text-slate-700 underline-offset-2 hover:underline whitespace-nowrap"
              >
                {showInactive ? `Hide ${inactiveCount} inactive` : `Show ${inactiveCount} inactive`}
              </button>
            )}
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
              {RANGE_OPTIONS.map(o => (
                <button
                  key={String(o.value)}
                  type="button"
                  onClick={() => setRange(o.value)}
                  className={`px-2.5 py-1 text-xs rounded-md whitespace-nowrap ${range === o.value ? 'bg-white text-slate-800 font-medium shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <style>{`
          .hist-input::-webkit-inner-spin-button,
          .hist-input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
          .hist-input { -moz-appearance: textfield; }
          .hist-cell:focus-within { background: #eef2ff; }
        `}</style>

        <div ref={weeklyScrollRef} className="overflow-x-auto">
          <table className="min-w-full text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50">
                <th className="sticky left-0 bg-slate-50 px-4 py-2 text-left font-medium text-slate-500 whitespace-nowrap min-w-[150px] border-b border-r border-slate-200">Member</th>
                {visibleWeeks.map(w => {
                  const mk = getMonthKey(w);
                  const isFirst = monthStartWeeks.has(w);
                  return (
                    <th key={w} className={`px-2 py-1.5 text-center whitespace-nowrap min-w-[68px] border-b border-slate-200 ${isFirst ? 'border-l-2 border-l-slate-300' : 'border-l border-l-slate-100'}`}>
                      <div className="font-medium text-slate-600">{fmtWeek(w)}</div>
                      {isFirst && <div className="text-[9px] text-indigo-500 font-semibold">{mk.split(' ')[0].toUpperCase()}</div>}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rowMembers.map((name, mi) => {
                const isFlex = !members.find(m => m.name === name);
                const member = members.find(m => m.name === name);
                return (
                  <tr key={name} className={`${mi % 2 === 0 ? 'bg-white' : 'bg-slate-50/40'} ${isFlex ? 'border-t border-dashed border-slate-200' : ''}`}>
                    <td className={`sticky left-0 z-10 ${mi % 2 === 0 ? 'bg-white' : 'bg-slate-50'} px-4 py-2 whitespace-nowrap border-r border-slate-200 border-b border-b-slate-100`}>
                      <div className="font-medium text-slate-700">{name}</div>
                      <MemberTierBadges name={name} location={location} dept={department} fallbackIsManager={member?.isManager} notOnRoster={isFlex} />
                      {member?.payType === 'salary' && <div className="text-[10px] text-amber-600">salary</div>}
                    </td>
                    {visibleWeeks.map(w => {
                      const isPast = new Date(w + 'T12:00:00') <= today;
                      const e = getEntry(w, name);
                      // Shown hours = Preservation + Checks & Unboxing; the
                      // ratio uses the same total. Hover shows the split.
                      const cuHours = getCUHours(w, name);
                      const totalHours = e.hours + cuHours;
                      const hoursTitle = cuHours > 0
                        ? `${Math.round(e.hours * 100) / 100}h Preservation + ${Math.round(cuHours * 100) / 100}h Checks & Unboxing`
                        : undefined;
                      const hasData = totalHours > 0 || e.orders > 0;
                      const isMissing = isPast && !hasData;
                      const isSaving = savingKey === `${w}:${name}`;
                      const isFirst = monthStartWeeks.has(w);
                      const cpo = e.orders > 0 && e.cost > 0 ? e.cost / e.orders : null;
                      return (
                        <td key={w}
                          className={`hist-cell p-0 border-b border-b-slate-100 ${isFirst ? 'border-l-2 border-l-slate-200' : 'border-l border-l-slate-100'} ${isMissing ? 'bg-amber-50' : ''} ${isSaving ? 'opacity-50' : ''}`}>
                          <div className="flex flex-col">
                            <input type="number" min="0" step="0.01"
                              value={e.orders > 0 ? e.orders : ''}
                              placeholder=""
                              readOnly={e.ordersSource === 'auto' && !isAdmin}
                              title={e.ordersSource === 'auto' ? (isAdmin ? 'Auto-synced from production app — edit to override' : 'Auto-synced from production app — click "synced" to see the orders, and ask an admin if it needs changing') : undefined}
                              onChange={ev => handleEdit(w, name, 'orders', parseFloat(ev.target.value) || 0)}
                              className={`hist-input w-full px-2 py-1 text-center text-[11px] font-semibold bg-transparent border-none outline-none focus:bg-indigo-50 ${isMissing && !hasData ? 'text-amber-400' : e.ordersSource === 'auto' ? 'text-sky-600' : 'text-indigo-700'}`}
                            />
                            {e.ordersSource === 'auto' && (
                              department === 'resin' ? (
                                <div className="text-[8px] leading-none text-sky-500 text-center -mt-0.5" title="Auto-synced from production app">synced</div>
                              ) : (() => {
                                const net = netAdjustment(adjustmentsFor(w, name));
                                return (
                                  <button type="button"
                                    onClick={() => setSyncedDetail({ name, weekOf: w })}
                                    className="text-[8px] leading-none text-sky-500 text-center -mt-0.5 underline decoration-dotted underline-offset-2 hover:text-sky-700 cursor-pointer"
                                    title={net !== 0 ? 'Synced from production app, with orders a manager added or removed — click to see them' : 'Auto-synced from production app — click to see the orders'}>
                                    synced{net !== 0 && <span className="text-violet-600 font-semibold no-underline"> {net > 0 ? '+' : '−'}{Math.abs(net)}</span>}
                                  </button>
                                );
                              })()
                            )}
                            <div className="relative group">
                            <input type="number" min="0" step="0.5"
                              value={hoursDraft?.key === `${w}:${name}` ? hoursDraft.text : totalHours > 0 ? Math.round(totalHours * 100) / 100 : ''}
                              placeholder=""
                              // Edits change the Preservation part only; C&U
                              // hours come from the hours upload.
                              onChange={ev => {
                                setHoursDraft({ key: `${w}:${name}`, text: ev.target.value });
                                handleEdit(w, name, 'hours', Math.max(0, (parseFloat(ev.target.value) || 0) - cuHours));
                              }}
                              onBlur={() => setHoursDraft(null)}
                              className={`hist-input w-full px-2 py-0.5 text-center text-[10px] bg-transparent border-none outline-none border-t border-t-slate-100 focus:bg-indigo-50 ${totalHours > 0 && (e.isActual || e.hours === 0) ? 'text-green-600 font-medium' : isMissing && !hasData ? 'text-amber-300' : 'text-slate-400'}`}
                            />
                            {hoursTitle && (
                              <div className="pointer-events-none absolute left-1/2 -translate-x-1/2 bottom-full mb-1 z-30 hidden group-hover:block whitespace-nowrap rounded bg-slate-800 px-2 py-1 text-[10px] font-normal text-white shadow-lg">
                                {hoursTitle}
                              </div>
                            )}
                            </div>
                            {/* Only Checks & Unboxing that week — no bouquets, so no h/ord or CPO by design. */}
                            {cuHours > 0 && e.hours === 0 && e.orders === 0 && (
                              <div className="text-[8px] leading-none text-slate-400 text-center pb-0.5" title="Only Checks & Unboxing hours this week — no bouquets pressed, so no h/ord or CPO">
                                C&amp;U only
                              </div>
                            )}
                            {/* Orders credited but no hours filed under this department — usually a
                                flex helper whose payroll hours all went to their home department. */}
                            {e.orders > 0 && totalHours === 0 && (
                              <div className="text-[8px] leading-none text-amber-500 text-center pb-0.5" title="Orders were credited this week, but payroll filed no hours under this department — usually all of the person's hours went to their home department. Type hours here to calculate h/ord.">
                                no hours logged
                              </div>
                            )}
                            {totalHours > 0 && e.orders > 0 && (
                              <div className={`text-[9px] px-1 text-center ${(totalHours / e.orders) <= 1.0 ? 'text-green-700' : (totalHours / e.orders) <= 2.0 ? 'text-amber-700' : 'text-red-700'}`}>
                                {(totalHours / e.orders).toFixed(2)} h/ord
                              </div>
                            )}
                            {cpo !== null && hasRates && (!member?.isManager || canSeeManagerCPO(name)) && (
                              <div className={`text-[9px] px-1 pb-0.5 text-center font-semibold ${e.isActual ? 'text-green-700' : 'text-amber-600'}`}>
                                {fmt$(cpo)}
                              </div>
                            )}
                            {member?.isManager && member.payType === 'hourly' && (
                              <input type="number" min="0" step="0.5"
                                value={managerHours[`${w}:${name}`] ?? ''}
                                placeholder="mgr h"
                                title="Additional manager hours (non-production)"
                                onChange={ev => setManagerHours(prev => ({ ...prev, [`${w}:${name}`]: parseFloat(ev.target.value) || 0 }))}
                                className="hist-input w-full px-2 py-0.5 text-center text-[9px] bg-violet-50 border-none outline-none border-t border-t-violet-100 text-violet-500 placeholder:text-violet-300"
                              />
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}

              {/* Bouquets received row — preservation only */}
              {department === 'preservation' && (
                <tr className="bg-emerald-50/40 border-t-2 border-emerald-100">
                  <td className="sticky left-0 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-700 border-r border-slate-200 whitespace-nowrap">
                    Bouquets received
                  </td>
                  {visibleWeeks.map(w => {
                    const isPast = new Date(w + 'T12:00:00') <= today;
                    const weekTotal = allDisplayMembers.reduce((s, name) => s + getEntry(w, name).orders, 0);
                    const isOverridden = receivedEdits[w] !== undefined || presActuals[w] !== undefined;
                    const val = receivedEdits[w] ?? presActuals[w] ?? weekTotal;
                    const isSavingThis = savingReceived === w;
                    const isFirst = monthStartWeeks.has(w);
                    return (
                      <td key={w} className={`p-0 ${isFirst ? 'border-l-2 border-l-slate-300' : 'border-l border-l-slate-100'} ${isSavingThis ? 'opacity-50' : ''}`}>
                        {isPast ? (
                          <input
                            type="number" min="0"
                            value={val > 0 ? val : ''}
                            placeholder=""
                            onChange={ev => handleReceivedEdit(w, parseInt(ev.target.value) || 0)}
                            className={`hist-input w-full px-2 py-2 text-center text-[11px] font-semibold bg-transparent border-none outline-none focus:bg-emerald-100 ${isOverridden ? 'text-emerald-700' : 'text-indigo-400'}`}
                          />
                        ) : (
                          <span className="block text-center text-slate-200 py-2">—</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              )}

              {/* Week totals */}
              <tr className="bg-slate-50 font-semibold border-t-2 border-slate-200">
                <td className="sticky left-0 bg-slate-50 px-4 py-2 text-xs text-slate-600 border-r border-slate-200">Week total</td>
                {visibleWeeks.map(w => {
                  const totalOrders = allDisplayMembers.reduce((s, name) => s + getEntry(w, name).orders, 0);
                  const nonMgrOrders = allDisplayMembers.reduce((s, name) => {
                    const m = members.find(m => m.name === name);
                    if (m?.isManager) return s;
                    return s + getEntry(w, name).orders;
                  }, 0);
                  const nonMgrHours = allDisplayMembers.reduce((s, name) => {
                    const m = members.find(m => m.name === name);
                    if (m?.isManager) return s;
                    // Include checks_unboxing hours in ratio calc for preservation
                    return s + getEntry(w, name).hours + getCUHours(w, name);
                  }, 0);
                  const weekRatio = nonMgrOrders > 0 && nonMgrHours > 0 ? nonMgrHours / nonMgrOrders : null;
                  const { cost: totalCost, isActual: allActual } = weekTeamCost(w);
                  const teamCPO = totalOrders > 0 && totalCost > 0 ? totalCost / totalOrders : null;
                  // A salaried manager's recorded PTO this week — show what
                  // CPO would be at their full pay, plus how it was adjusted.
                  const ptoAdjustments = canSeePto ? getPtoAdjustments(department.charAt(0).toUpperCase() + department.slice(1), w) : [];
                  const ptoCredit = ptoAdjustments.reduce((s, a) => s + a.fullCost - a.adjustedCost, 0);
                  const fullPayCPO = teamCPO !== null ? (totalCost + ptoCredit) / totalOrders : null;
                  const isFirst = monthStartWeeks.has(w);
                  return (
                    <td key={w} className={`px-2 py-2 text-center ${isFirst ? 'border-l-2 border-l-slate-300' : 'border-l border-l-slate-100'}`}>
                      {totalOrders > 0 ? (
                        <>
                          <div className="text-indigo-700">{totalOrders}</div>
                          {weekRatio !== null && (
                            <div className={`text-[9px] ${weekRatio <= 1.0 ? 'text-green-700' : weekRatio <= 2.0 ? 'text-amber-700' : 'text-red-700'}`}>
                              {weekRatio.toFixed(2)} h/ord
                            </div>
                          )}
                          {hasRates && teamCPO !== null && (
                            <div className={`text-[9px] font-semibold ${allActual ? 'text-green-700' : 'text-amber-600'}`}>
                              {fmt$(teamCPO)}
                              {ptoAdjustments.length > 0 && fullPayCPO !== null && (
                                <PtoCpoInfo
                                  periodLabel={`week of ${new Date(w + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`}
                                  department={department.charAt(0).toUpperCase() + department.slice(1)}
                                  adjustments={ptoAdjustments}
                                  totalOrders={totalOrders}
                                  adjustedCpo={teamCPO}
                                  fullCpo={fullPayCPO}
                                />
                              )}
                            </div>
                          )}
                          {hasRates && ptoCredit > 0.005 && fullPayCPO !== null && (
                            <div className="text-[8px] font-normal text-slate-400" title="CPO with the manager's full pay for the week, before the PTO adjustment">
                              {fmt$(fullPayCPO)} full pay
                            </div>
                          )}
                        </>
                      ) : <span className="text-slate-200">—</span>}
                    </td>
                  );
                })}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* ── MONTHLY SUMMARY ── */}
      <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-100">
          <h3 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.monthlySummary">Monthly summary</HelpTip></h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Total {ordersLabel}, hours, ratio. <span className="text-green-600 font-medium">Green CPO</span> = from Rippling payroll. <span className="text-amber-600 font-medium">Amber</span> = estimated.
          </p>
        </div>
        <div ref={monthlyScrollRef} className="overflow-x-auto">
          <table className="min-w-full text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200">
                <th className="sticky left-0 bg-slate-50 px-4 py-2 text-left font-medium text-slate-500 whitespace-nowrap min-w-[150px] border-r border-slate-200">Member</th>
                {visibleMonths.map(mk => (
                  <th key={mk} className="px-3 py-2 text-center font-medium text-slate-500 whitespace-nowrap min-w-[90px] border-l border-slate-100">
                    {mk.split(' ')[0]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rowMembers.map((name, mi) => {
                const isFlex = !members.find(m => m.name === name);
                const member = members.find(m => m.name === name);
                return (
                  <tr key={name} className={`border-b border-slate-100 ${mi % 2 === 0 ? 'bg-white' : 'bg-slate-50/40'}`}>
                    <td className={`sticky left-0 z-10 ${mi % 2 === 0 ? 'bg-white' : 'bg-slate-50'} px-4 py-2 whitespace-nowrap border-r border-slate-200`}>
                      <div className="font-medium text-slate-700">{name}</div>
                      <MemberTierBadges name={name} location={location} dept={department} fallbackIsManager={member?.isManager} notOnRoster={isFlex} />
                    </td>
                    {visibleMonths.map(mk => [mk, monthlyData[mk]] as const).map(([mk, md]) => {
                      const d = md.byMember[name];
                      if (!d || (d.orders === 0 && d.hours === 0)) return <td key={mk} className="px-3 py-2 text-center text-slate-200 border-l border-slate-100">—</td>;
                      const ratio = d.hours > 0 && d.orders > 0 ? d.hours / d.orders : null;
                      const cpo   = d.orders > 0 && d.cost > 0 ? d.cost / d.orders : null;
                      return (
                        <td key={mk} className="px-3 py-2 text-center border-l border-slate-100">
                          {d.orders > 0 && <div className="font-semibold text-indigo-700">{d.orders}</div>}
                          {d.hours > 0 && <div className="text-slate-400">{Math.round(d.hours * 10) / 10}h</div>}
                          {ratio !== null && (
                            <div className={`text-[10px] ${ratio <= 1.0 ? 'text-green-700' : ratio <= 2.0 ? 'text-amber-700' : 'text-red-700'}`}>
                              {ratio.toFixed(2)} h/ord
                            </div>
                          )}
                          {cpo !== null && (!member?.isManager || canSeeManagerCPO(name)) && (
                            <div className={`text-[10px] font-semibold ${d.isActual ? 'text-green-700' : 'text-amber-600'}`}>
                              {fmt$(cpo)}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}

              {/* Monthly team totals */}
              <tr className="border-t-2 border-slate-200 bg-indigo-50/30 font-semibold">
                <td className="sticky left-0 bg-indigo-50/30 px-4 py-2 text-slate-700 border-r border-slate-200">Month total</td>
                {visibleMonths.map(mk => [mk, monthlyData[mk]] as const).map(([mk, md]) => {
                  const cpo   = md.totalOrders > 0 && md.totalCost > 0 ? md.totalCost / md.totalOrders : null;
                  const ratio = md.ratioOrders > 0 && md.ratioHours > 0 ? md.ratioHours / md.ratioOrders : null;
                  return (
                    <td key={mk} className="px-3 py-2 text-center border-l border-slate-100">
                      <div className="text-indigo-700">{md.totalOrders || '—'}</div>
                      {ratio !== null && (
                        <div className={`text-[10px] ${ratio <= 1.0 ? 'text-green-700' : ratio <= 2.0 ? 'text-amber-700' : 'text-red-700'}`}>
                          {ratio.toFixed(2)} h/ord
                        </div>
                      )}
                      {cpo !== null && (
                        <div className={`text-[11px] font-semibold ${md.allActual ? 'text-green-700' : 'text-amber-600'}`}>
                          {fmt$(cpo)}
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

    </div>
  );
}

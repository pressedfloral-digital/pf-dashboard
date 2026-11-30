import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { supabase } from '@/lib/supabase';
import { DEPARTMENT_MANAGERS, getSalaryMgrCostSplitForWeeks, isActiveGm, PTO_RATE_TRAILING_WEEKS } from '@/lib/managers';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { filterToHistoricalsRows, HISTORICALS_ROSTER_KEYS } from '@/lib/historicalsRows';
import { hasBearerSecret } from '@/lib/bearerSecret';
import { indexRosterHistory, buildManagerLookup, type RosterHistoryRow } from '@/lib/rosterHistory';

// ── Types ─────────────────────────────────────────────────────────────────────

interface LaborRow {
  employee: string;
  location: string;
  department: string;
  week_of: string;
  gross_pay: number;
}

interface ActualRow {
  week_of: string;
  member_name: string;
  department: string;
  location: string;
  actual_hours: number;
  actual_orders: number;
}

interface RosterSettingRow {
  location: string;
  key:      string;
  value:    unknown;
}

// Pre-dashboard history from the Ops Google Sheet — same tables and rule as
// kpis/route.ts (SheetBackfillRow / RatioSheetBackfillRow there): a sheet row
// only counts for a location+week the dashboard has no labor or actuals rows of
// its own for. The cost sheet's cost already includes salaried managers.
interface SheetBackfillRow {
  week_of:    string;
  location:   string;
  department: string;
  labor_cost: number;
  production: number | null;
}

interface RatioSheetBackfillRow {
  week_of:          string;
  location:         string;
  department:       string;
  ratio_hours:      number;
  ratio_production: number;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// Months that belong to a given week_of (Monday attribution — matches dashboard)
function weekMonth(weekOf: string): string {
  // e.g. "2026-03-30" → "2026-03"
  return weekOf.slice(0, 7);
}

// Monday of the week containing the given date, as "YYYY-MM-DD"
function getMondayOf(d: Date): string {
  const dow  = d.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  const monday = new Date(d);
  monday.setDate(d.getDate() + diff);
  return `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
}

// All week_of dates whose Monday falls in a given month key ("2026-03")
function weeksInMonth(weekOfs: string[], monthKey: string): string[] {
  return weekOfs.filter(w => weekMonth(w) === monthKey);
}

// Manager pay/role definitions live in src/lib/managers.ts (single source of
// truth shared with kpis/route.ts, useActualsWithPayroll.ts, and
// useHistoricalMetrics.ts). Update that file when a manager changes.

// Which team_member_week_actuals rows belong to a manager, so Combined ratio
// can exclude their hours AND their production: buildManagerLookup in
// src/lib/rosterHistory.ts, shared with /api/kpis — the roster's isManager
// flag as it was in each row's own week.

// Departments included in blended CPO (all except Resin)
const BLENDED_DEPTS = ['Design', 'Preservation', 'Fulfillment', 'G&A'];
// All departments that have their own CPO
const ALL_CPO_DEPTS = ['Design', 'Preservation', 'Fulfillment', 'G&A', 'Resin'];

// Production metric for each dept (matches dashboard conventions)
// Design → frames (actual_orders in design historicals)
// Preservation → bouquets (actual_orders in preservation historicals)
// Fulfillment → orders (actual_orders in fulfillment historicals)
// G&A → no production metric (cost only, spread across total blended orders)
// Resin → actual_orders in resin historicals

// ── GET /api/scorecard ────────────────────────────────────────────────────────
// Query params:
//   location  = Utah | Georgia | both (default: both)
//   month     = YYYY-MM (default: last complete month)
//   months    = number of months to return (default: 13 for YTD + prev)

export async function GET(req: NextRequest) {
  const isSyncCaller = hasBearerSecret(req.headers.get('authorization'), process.env.SCORECARDS_SYNC_SECRET);
  if (!isSyncCaller) {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const locationParam = req.nextUrl.searchParams.get('location') ?? 'both';
  const monthParam    = req.nextUrl.searchParams.get('month');   // "2026-03"
  const monthsBack    = parseInt(req.nextUrl.searchParams.get('months') ?? '13');

  // Build month range
  const now = new Date();
  // Business-month convention: "current" is whichever calendar month
  // contains the Monday of the current week (matches weekMonth's Monday
  // attribution for bucketing weeks, and kpis/route.ts's est-current/MTD).
  const currentMonth = weekMonth(getMondayOf(now));
  const targetMonth  = monthParam ?? (() => {
    const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  })();

  // Date range: from 13 months back to end of current month
  const fromDate = (() => {
    const d = new Date(now.getFullYear(), now.getMonth() - monthsBack, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  })();

  const locations: string[] = locationParam === 'both'
    ? ['Utah', 'Georgia']
    : [locationParam];

  try {
    // ── Fetch labor cost data ─────────────────────────────────────────────────
    // fetchAllRows, not a plain .select() — weekly_labor_cost/
    // team_member_week_actuals are past (or closing in on) Postgrest's
    // silent 1000-row cap, and this route's default 13-month, both-locations
    // window is exactly the kind of broad query that cap truncates without
    // any error. See src/lib/fetchAllRows.ts.
    const laborRows = await fetchAllRows<LaborRow>((from, to) => {
      let q = supabase
        .from('weekly_labor_cost')
        .select('employee,location,department,week_of,gross_pay')
        .gte('week_of', fromDate);
      if (locationParam !== 'both') q = q.eq('location', locationParam);
      return q.range(from, to);
    });

    // ── Fetch team actuals (hours + production) ───────────────────────────────
    // PTO_RATE_TRAILING_WEEKS earlier than fromDate, so a manager's PTO week
    // in the first months can still find their normal cost per order (see
    // ptoAdjustedHomeCost). Only that adjustment reads the extra weeks.
    const actualsFrom = (() => {
      const d = new Date(fromDate + 'T12:00:00');
      d.setDate(d.getDate() - PTO_RATE_TRAILING_WEEKS * 7);
      return d.toISOString().split('T')[0];
    })();
    const rawActualRows = await fetchAllRows<ActualRow>((from, to) => {
      let q = supabase
        .from('team_member_week_actuals')
        .select('week_of,member_name,department,location,actual_hours,actual_orders')
        .gte('week_of', actualsFrom);
      if (locationParam !== 'both') q = q.eq('location', locationParam);
      return q.range(from, to);
    });

    // ── Fetch goals ───────────────────────────────────────────────────────────
    const { data: goalsData, error: goalsError } = await supabase
      .from('scorecard_goals')
      .select('*')
      .gte('month_key', fromDate.slice(0, 7));
    if (goalsError) throw goalsError;

    // ── Fetch roster (manager exclusion on Combined ratio + Historicals gate) ─
    const { data: rosterData, error: rosterError } = await supabase
      .from('schedule_settings')
      .select('location,key,value')
      .in('key', HISTORICALS_ROSTER_KEYS);
    if (rosterError) throw rosterError;
    // Optional, like the sheet backfill below: without the table, past weeks
    // use the live roster's manager flags as before.
    const rosterHistoryRows = await fetchAllRows<RosterHistoryRow>((from, to) =>
      supabase
        .from('roster_member_history')
        .select('location,roster_key,member_id,effective_week,name,ratio,role,is_manager,pay_type,hourly_rate,annual_salary,removed,source')
        .order('id')
        .range(from, to)
    ).catch(e => {
      console.warn('roster_member_history unavailable, using the live roster for past weeks:', e);
      return [] as RosterHistoryRow[];
    });
    const isManager = buildManagerLookup(rosterData ?? [], indexRosterHistory(rosterHistoryRows));

    // ── Fetch Ops-sheet backfill (pre-dashboard weeks) ───────────────────────
    // Optional history, same as /api/kpis: if a table isn't there the
    // scorecard still loads, just without the backfill.
    const [sheetRows, ratioSheetRows] = await Promise.all([
      fetchAllRows<SheetBackfillRow>((from, to) => {
        let q = supabase
          .from('cpo_sheet_backfill')
          .select('week_of,location,department,labor_cost,production')
          .gte('week_of', fromDate);
        if (locationParam !== 'both') q = q.eq('location', locationParam);
        return q.range(from, to);
      }).catch(e => {
        console.warn('cpo_sheet_backfill unavailable, skipping sheet backfill:', e);
        return [] as SheetBackfillRow[];
      }),
      fetchAllRows<RatioSheetBackfillRow>((from, to) => {
        let q = supabase
          .from('ratio_sheet_backfill')
          .select('week_of,location,department,ratio_hours,ratio_production')
          .gte('week_of', fromDate);
        if (locationParam !== 'both') q = q.eq('location', locationParam);
        return q.range(from, to);
      }).catch(e => {
        console.warn('ratio_sheet_backfill unavailable, skipping ratio sheet backfill:', e);
        return [] as RatioSheetBackfillRow[];
      }),
    ]);

    // Raw (unfiltered) labor + actuals, so a week the dashboard tracked at
    // all — even one Historicals filters down — never falls back to the sheet.
    const realWeekKeys = new Set<string>();
    for (const r of laborRows)     realWeekKeys.add(`${r.location}|${r.week_of}`);
    for (const r of rawActualRows) if (r.week_of >= fromDate) realWeekKeys.add(`${r.location}|${r.week_of}`);
    const isSheetWeek = (r: { location: string; week_of: string }) => !realWeekKeys.has(`${r.location}|${r.week_of}`);
    const usableSheetRows      = sheetRows.filter(isSheetWeek);
    const usableRatioSheetRows = ratioSheetRows.filter(isSheetWeek);

    // Historicals is the source of truth — count exactly the rows it shows,
    // same as All KPIs (see src/lib/historicalsRows.ts). Every production,
    // hours, ratio, and Individual Ratios figure below reads from this.
    const actualRowsWithLookback = filterToHistoricalsRows(rawActualRows, rosterData ?? []);
    const actualRows = actualRowsWithLookback.filter(r => r.week_of >= fromDate);

    // ── Compute monthly actuals per location ──────────────────────────────────
    const allWeekOfs = [...new Set([
      ...laborRows.map(r => r.week_of),
      ...actualRows.map(r => r.week_of),
      ...usableSheetRows.map(r => r.week_of),
      ...usableRatioSheetRows.map(r => r.week_of),
    ])].sort();

    // Build month list
    const monthSet = new Set(allWeekOfs.map(weekMonth));
    monthSet.add(targetMonth);
    monthSet.add(currentMonth);
    const monthList = [...monthSet].sort();

    const result: Record<string, unknown> = {
      months:      monthList,
      targetMonth,
      currentMonth,
      byLocation:  {} as Record<string, unknown>,
      blended:     {} as Record<string, unknown>,
      goals:       goalsData ?? [],
    };

    // Per-location monthly metrics
    for (const loc of locations) {
      const locResult: Record<string, unknown> = {};

      for (const month of monthList) {
        const weekOfs = weeksInMonth(allWeekOfs, month);

        // ── Labor cost by dept this month ─────────────────────────────────────
        const laborByDept: Record<string, number> = {};
        // Hourly staff from weekly_labor_cost upload. A GM's own row for a week
        // they held the role is left out — GM cost never counts toward a
        // department's CPO (same as /api/kpis, see isActiveGm).
        for (const row of laborRows.filter(r =>
          r.location === loc && weekOfs.includes(r.week_of) &&
          !isActiveGm(loc, r.employee, r.week_of)
        )) {
          const dept = normalizeDeptForScorecard(row.department);
          laborByDept[dept] = (laborByDept[dept] ?? 0) + row.gross_pay;
        }
        // Salary managers — computed from annual salary, never in weekly_labor_cost.
        // Hours-aware like /api/kpis: pay for hours a manager clocked outside
        // their home department follows them there. Sheet weeks are skipped —
        // the sheet's cost already includes salaried managers.
        const locSheetRows      = usableSheetRows.filter(r => r.location === loc && weekOfs.includes(r.week_of));
        const locRatioSheetRows = usableRatioSheetRows.filter(r => r.location === loc && weekOfs.includes(r.week_of));
        const sheetWeeks = new Set(locSheetRows.map(r => r.week_of));
        const mgrCostByDept = getSalaryMgrCostSplitForWeeks(
          DEPARTMENT_MANAGERS, loc, weekOfs.filter(w => !sheetWeeks.has(w)),
          actualRowsWithLookback.filter(r => r.location === loc),
          normalizeDeptForScorecard
        );
        for (const [dept, mgrCost] of Object.entries(mgrCostByDept)) {
          if (mgrCost > 0) laborByDept[dept] = (laborByDept[dept] ?? 0) + mgrCost;
        }

        // ── Production by dept this month (from team_member_week_actuals) ──────
        const productionByDept: Record<string, number> = {};
        const hoursByDept:      Record<string, number> = {};
        // ratioHoursByDept / ratioProductionByDept mirror the above but skip
        // manager rows entirely — Combined ratio counts neither a manager's
        // hours nor their production, while productionByDept/hoursByDept stay
        // fully inclusive for CPO/cost purposes.
        const ratioHoursByDept:      Record<string, number> = {};
        const ratioProductionByDept: Record<string, number> = {};
        for (const row of actualRows.filter(r => r.location === loc && weekOfs.includes(r.week_of))) {
          const dept = normalizeDeptForScorecard(row.department);
          productionByDept[dept] = (productionByDept[dept] ?? 0) + row.actual_orders;
          hoursByDept[dept]      = (hoursByDept[dept]      ?? 0) + row.actual_hours;
          const isMgr = isManager(loc, dept, row.member_name, row.week_of);
          if (!isMgr) {
            ratioHoursByDept[dept]      = (ratioHoursByDept[dept]      ?? 0) + row.actual_hours;
            ratioProductionByDept[dept] = (ratioProductionByDept[dept] ?? 0) + row.actual_orders;
          }
        }

        // Sheet backfill: the cost sheet has cost + production but no hours, so
        // it stays out of hours and the ratio. The ratio sheet's hours/
        // production are already manager-free, so they feed only the ratio
        // sums — not production, which would double-count the cost sheet's.
        for (const row of locSheetRows) {
          const dept = normalizeDeptForScorecard(row.department);
          laborByDept[dept] = (laborByDept[dept] ?? 0) + row.labor_cost;
          if (row.production != null) productionByDept[dept] = (productionByDept[dept] ?? 0) + row.production;
        }
        for (const row of locRatioSheetRows) {
          const dept = normalizeDeptForScorecard(row.department);
          ratioHoursByDept[dept]      = (ratioHoursByDept[dept]      ?? 0) + row.ratio_hours;
          ratioProductionByDept[dept] = (ratioProductionByDept[dept] ?? 0) + row.ratio_production;
        }

        // ── Per-dept CPO ──────────────────────────────────────────────────────
        // G&A has no production of its own — its CPO is its cost spread over
        // the three production depts' orders, same as /api/kpis.
        const gaOrders = (['Design', 'Preservation', 'Fulfillment'] as const)
          .reduce((s, d) => s + (productionByDept[d] ?? 0), 0);
        const deptCPO: Record<string, number | null> = {};
        for (const dept of ALL_CPO_DEPTS) {
          const cost   = laborByDept[dept]      ?? 0;
          const orders = dept === 'G&A' ? gaOrders : (productionByDept[dept] ?? 0);
          deptCPO[dept] = (cost > 0 && orders > 0) ? cost / orders : null;
        }

        // ── Blended CPO (excludes Resin) ─────────────────────────────────────
        // = (Preservation cost / Preservation orders)
        // + (Design cost / Design orders)
        // + (Fulfillment cost / Fulfillment orders)
        // + (G&A cost / all production orders combined)
        //
        // Each dept contributes its own CPO to the sum. G&A has no production
        // of its own so it divides by the total of the three production depts.
        const PROD_DEPTS_FOR_BLEND = ['Design', 'Preservation', 'Fulfillment'] as const;
        const totalProductionOrders = PROD_DEPTS_FOR_BLEND.reduce(
          (s, d) => s + (productionByDept[d] ?? 0), 0
        );

        let blendedCPO: number | null = null;
        let blendedCPOSum = 0;
        let blendedHasData = false;

        for (const dept of PROD_DEPTS_FOR_BLEND) {
          const cost   = laborByDept[dept]      ?? 0;
          const orders = productionByDept[dept] ?? 0;
          if (cost > 0 && orders > 0) {
            blendedCPOSum += cost / orders;
            blendedHasData = true;
          }
        }

        // G&A: divide by total production orders across all three depts
        const gaCost = laborByDept['G&A'] ?? 0;
        if (gaCost > 0 && totalProductionOrders > 0) {
          blendedCPOSum += gaCost / totalProductionOrders;
          blendedHasData = true;
        }

        if (blendedHasData) blendedCPO = blendedCPOSum;

        // ── Combined location ratio ───────────────────────────────────────────
        // = (Preservation hours / Preservation orders)
        // + (Design hours / Design orders)
        // + (Fulfillment hours / Fulfillment orders)
        // + (G&A hours / all production orders combined)
        // Uses ratioHoursByDept/ratioProductionByDept throughout — manager
        // hours and manager production are excluded entirely, not just hours.
        let combinedRatio: number | null = null;
        let combinedRatioSum = 0;
        let combinedHasData  = false;

        const ratioTotalProductionOrders = PROD_DEPTS_FOR_BLEND.reduce(
          (s, d) => s + (ratioProductionByDept[d] ?? 0), 0
        );

        for (const dept of PROD_DEPTS_FOR_BLEND) {
          const hrs    = ratioHoursByDept[dept]      ?? 0;
          const orders = ratioProductionByDept[dept] ?? 0;
          if (hrs > 0 && orders > 0) {
            combinedRatioSum += hrs / orders;
            combinedHasData   = true;
          }
        }

        // G&A has no manager-exclusion roster of its own (buildManagerLookup
        // only covers Design/Preservation/Fulfillment) — its hours stay as-is.
        const gaHours = ratioHoursByDept['G&A'] ?? 0;
        if (gaHours > 0 && ratioTotalProductionOrders > 0) {
          combinedRatioSum += gaHours / ratioTotalProductionOrders;
          combinedHasData   = true;
        }

        if (combinedHasData) combinedRatio = combinedRatioSum;

        // Keep these for company-wide rollup (summing per-loc blendedCPO components)
        const blendedCost   = BLENDED_DEPTS.reduce((s, d) => s + (laborByDept[d] ?? 0), 0);
        const blendedOrders = totalProductionOrders;

        // ── Per-member ratios ─────────────────────────────────────────────────
        const memberRatios: Array<{
          name: string; department: string;
          hours: number; orders: number; ratio: number | null;
        }> = [];

        // Group by member+dept
        const memberDeptMap: Record<string, { hours: number; orders: number }> = {};
        for (const row of actualRows.filter(r => r.location === loc && weekOfs.includes(r.week_of))) {
          const key = `${row.member_name}||${normalizeDeptForScorecard(row.department)}`;
          if (!memberDeptMap[key]) memberDeptMap[key] = { hours: 0, orders: 0 };
          memberDeptMap[key].hours  += row.actual_hours;
          memberDeptMap[key].orders += row.actual_orders;
        }
        for (const [key, vals] of Object.entries(memberDeptMap)) {
          const [name, dept] = key.split('||');
          memberRatios.push({
            name, department: dept,
            hours:  vals.hours,
            orders: vals.orders,
            ratio:  (vals.hours > 0 && vals.orders > 0) ? vals.hours / vals.orders : null,
          });
        }

        locResult[month] = {
          laborByDept,
          productionByDept,
          hoursByDept,
          ratioHoursByDept,
          ratioProductionByDept,
          deptCPO,
          blendedCPO,
          combinedRatio,
          blendedCost,
          blendedOrders,
          memberRatios,
          hasData: Object.keys(laborByDept).length > 0 || Object.keys(productionByDept).length > 0,
        };
      }

      (result.byLocation as Record<string, unknown>)[loc] = locResult;
    }

    // ── Company-wide blended (Utah + Georgia combined) ────────────────────────
    // Company blended CPO = sum of per-dept CPOs across both locations combined.
    // We recompute from the raw totals so we don't double-count by adding two
    // already-summed blendedCPOs together.
    // Formula: same additive pattern, but pooling Utah + Georgia labor & production.
    for (const month of monthList) {
      type LocMonthData = {
        laborByDept: Record<string, number>;
        productionByDept: Record<string, number>;
        hoursByDept: Record<string, number>;
        ratioHoursByDept: Record<string, number>;
        ratioProductionByDept: Record<string, number>;
      };
      const locData = (result.byLocation as Record<string, Record<string, LocMonthData>>);

      // Pool labor and production across locations
      const pooledLabor: Record<string, number> = {};
      const pooledProd:  Record<string, number> = {};
      const pooledHours: Record<string, number> = {};
      // Manager-free pools, for Combined ratio only — see per-location comment above.
      const pooledRatioHours: Record<string, number> = {};
      const pooledRatioProd:  Record<string, number> = {};

      for (const loc of locations) {
        const m = locData[loc]?.[month];
        if (!m) continue;
        for (const [dept, val] of Object.entries(m.laborByDept ?? {})) {
          pooledLabor[dept] = (pooledLabor[dept] ?? 0) + val;
        }
        for (const [dept, val] of Object.entries(m.productionByDept ?? {})) {
          pooledProd[dept]  = (pooledProd[dept]  ?? 0) + val;
        }
        for (const [dept, val] of Object.entries(m.hoursByDept ?? {})) {
          pooledHours[dept] = (pooledHours[dept] ?? 0) + val;
        }
        for (const [dept, val] of Object.entries(m.ratioHoursByDept ?? {})) {
          pooledRatioHours[dept] = (pooledRatioHours[dept] ?? 0) + val;
        }
        for (const [dept, val] of Object.entries(m.ratioProductionByDept ?? {})) {
          pooledRatioProd[dept] = (pooledRatioProd[dept] ?? 0) + val;
        }
      }

      const PROD_DEPTS_BLEND = ['Design', 'Preservation', 'Fulfillment'] as const;
      const pooledTotalOrders = PROD_DEPTS_BLEND.reduce((s, d) => s + (pooledProd[d] ?? 0), 0);
      const pooledRatioTotalOrders = PROD_DEPTS_BLEND.reduce((s, d) => s + (pooledRatioProd[d] ?? 0), 0);

      let companyBlendedCPO: number | null = null;
      let companyBlendedSum = 0;
      let companyHasData    = false;

      for (const dept of PROD_DEPTS_BLEND) {
        const cost   = pooledLabor[dept] ?? 0;
        const orders = pooledProd[dept]  ?? 0;
        if (cost > 0 && orders > 0) { companyBlendedSum += cost / orders; companyHasData = true; }
      }
      const gaPooled = pooledLabor['G&A'] ?? 0;
      if (gaPooled > 0 && pooledTotalOrders > 0) {
        companyBlendedSum += gaPooled / pooledTotalOrders;
        companyHasData = true;
      }
      if (companyHasData) companyBlendedCPO = companyBlendedSum;

      // Company combined ratio: same additive structure, manager-free pools
      let companyCombinedRatio: number | null = null;
      let companyCombinedSum = 0;
      let companyCombinedHasData = false;

      for (const dept of PROD_DEPTS_BLEND) {
        const hrs    = pooledRatioHours[dept] ?? 0;
        const orders = pooledRatioProd[dept]  ?? 0;
        if (hrs > 0 && orders > 0) { companyCombinedSum += hrs / orders; companyCombinedHasData = true; }
      }
      const gaHoursPooled = pooledRatioHours['G&A'] ?? 0;
      if (gaHoursPooled > 0 && pooledRatioTotalOrders > 0) {
        companyCombinedSum += gaHoursPooled / pooledRatioTotalOrders;
        companyCombinedHasData = true;
      }
      if (companyCombinedHasData) companyCombinedRatio = companyCombinedSum;

      (result.blended as Record<string, unknown>)[month] = {
        blendedCPO:    companyBlendedCPO,
        combinedRatio: companyCombinedRatio,
        totalOrders:   pooledTotalOrders,
        pooledLabor,
        pooledProd,
      };
    }

    return NextResponse.json(result);
  } catch (e) {
    console.error('Scorecard error:', e);
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// ── POST /api/scorecard ───────────────────────────────────────────────────────
// Upsert a scorecard goal
// Body: { monthKey, location, department, goalCPO, minCPO, notes }
export async function POST(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await req.json() as {
      monthKey:   string;
      location:   string;  // 'Utah' | 'Georgia' | 'Company'
      department: string;  // 'Design' | 'Preservation' | 'Fulfillment' | 'G&A' | 'Resin' | 'Blended'
      goalCPO:    number | null;
      minCPO:     number | null;
      notes?:     string;
    };

    const { error } = await supabase
      .from('scorecard_goals')
      .upsert({
        month_key:  body.monthKey,
        location:   body.location,
        department: body.department,
        goal_cpo:   body.goalCPO,
        min_cpo:    body.minCPO,
        notes:      body.notes ?? null,
        updated_by: userId,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'month_key,location,department' });

    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// Normalize department names to scorecard keys
function normalizeDeptForScorecard(raw: string): string {
  const l = raw.toLowerCase();
  if (l.includes('design'))                         return 'Design';
  if (l.includes('preservation'))                   return 'Preservation';
  // Preservation labor = Preservation + Checks & Unboxing (pay and hours) —
  // same as /api/kpis, Historicals and Scheduling.
  if (l.includes('checks') || l.includes('unboxing')) return 'Preservation';
  if (l.includes('fulfillment'))                    return 'Fulfillment';
  // Checked before the G&A/admin branch below — "Resin - Admin" contains
  // "admin" too, and its labor cost belongs in Resin's CPO, not G&A's.
  if (l.includes('resin'))                          return 'Resin';
  if (l.includes('general') || l.includes('admin') || l === 'g&a') return 'G&A';
  return raw;
}

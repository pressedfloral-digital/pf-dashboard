import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { supabase } from '@/lib/supabase';
import { DEPARTMENT_MANAGERS, isActiveGm, getSalaryMgrCostSplitForWeeks, getGmCostForWeeks, PTO_RATE_TRAILING_WEEKS, type WeekPtoAdjustment } from '@/lib/managers';
import { getWeekMondays } from '@/lib/weekDates';
import { projectDept, buildManagerHomeDept, type DesignRosterEntry, type PresRosterEntry, type HoursMap, type DailyHoursMap } from '@/lib/scheduleProjection';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { filterToHistoricalsRows, HISTORICALS_ROSTER_KEYS } from '@/lib/historicalsRows';
import { hasBearerSecret } from '@/lib/bearerSecret';
import { indexRosterHistory, rosterAsOf, buildManagerLookup, type RosterHistory, type RosterHistoryRow, type ManagerLookup } from '@/lib/rosterHistory';

// MTD/QTD/YTD figures need to reflect whatever's in weekly_labor_cost right
// now — a payroll upload landing mid-month should show up on next load, not
// wait for a deploy or a cache TTL. Force dynamic + no-store so nothing
// (Next's route cache, Vercel's edge, or the browser) ever serves a stale
// KPI snapshot.
export const dynamic = 'force-dynamic';

// ── Types ─────────────────────────────────────────────────────────────────────

interface LaborRow {
  employee:   string;
  location:   string;
  department: string;
  week_of:    string;
  gross_pay:  number;
}

interface ActualRow {
  week_of:       string;
  member_name:   string;
  department:    string;
  location:      string;
  actual_hours:  number;
  actual_orders: number;
}

// Monthly performance bonuses -- only fetched/injected for the Monthly
// series (see the `monthlySeries` block in GET below). location/department
// are null for rows whose employee didn't match rippling_employees at
// upload time; those are excluded from department attribution here.
interface BonusRow {
  location:    string | null;
  department:  string | null;
  bonus_month: string;   // ISO date, first-of-month
  gross_pay:   number;
}

interface ScheduleSettingRow {
  location: string;
  key:      string;
  value:    unknown;
}

// Pre-dashboard weekly cost + production per dept, backfilled from the Ops
// Google Sheet (see the cpo_sheet_backfill migration). Already includes
// salaried managers, so salary injection is skipped for weeks it's used.
interface SheetBackfillRow {
  week_of:    string;
  location:   string;
  department: string;
  labor_cost: number;
  production: number | null;
  // true for pre-W/C 2025-08-11 rows, whose cost is estimated from sheet
  // hours × pay rates rather than real payroll (see the
  // cpo_estimate_backfill migration). Absent until that migration runs.
  is_estimate?: boolean;
}

// Pre-dashboard weekly manager-free hours + production per dept, backfilled
// from each location's master-calculations Google Sheet (see the
// ratio_sheet_backfill migration) — feeds the ratio only.
interface RatioSheetBackfillRow {
  week_of:          string;
  location:         string;
  department:       string;
  ratio_hours:      number;
  ratio_production: number;
}

// What buildWindowResult needs to fold sheet history into a window: the
// sheet rows plus every `${location}|${week_of}` the dashboard has its own
// labor or actuals rows for — a sheet week is only ever used where that
// set has no entry, so dashboard-tracked data always wins.
interface SheetBackfill {
  rows:          SheetBackfillRow[];
  ratioRows:     RatioSheetBackfillRow[];
  realWeekKeys:  Set<string>;
}

// Weeks of a window, per location, that came from a sheet backfill.
interface SheetBackfillCount {
  totalWeeks: number;
  utah:       number;
  georgia:    number;
  // Of those, weeks whose cost is an estimate (SheetBackfillRow.is_estimate).
  // CPO only; absent when none are.
  estimated?: { utah: number; georgia: number };
}

export interface KpiMetrics {
  hours:        number;
  production:   number;
  laborCost:    number;
  // Monthly performance bonus $ attributed to this dept (0 outside the
  // Monthly-series window — see buildWindowResult/computePeriodKpis).
  // Unlike GM cost, bonus IS attributable per department (per-employee
  // data joined to the directory at upload time), so it folds directly
  // into each dept's own laborCost rather than being spread org-wide.
  bonusCost:    number;
  // ratio excludes managers entirely — neither their hours nor their
  // production count toward it. A manager's hours mix in non-production
  // (managerial/admin) time that would skew hrs/frame, so ratioHours/
  // ratioProduction track a manager-free subset used only to derive `ratio`;
  // hours/production above stay inclusive for cost, CPO, and totals.
  ratioHours:      number;
  ratioProduction: number;
  ratio:        number | null;   // ratioHours / ratioProduction
  cpo:          number | null;   // laborCost / production
  cpoWithGM:    number | null;   // (laborCost + GM salary) / production — combined only
  cpoWithBonus:   number | null; // (laborCost + bonusCost) / production
  cpoWithGMBonus: number | null; // (laborCost + bonusCost + GM share) / production — combined only
  hasData:      boolean;
  // A salaried manager's recorded PTO lowered this dept's laborCost (see
  // ptoAdjustmentDetail): the adjustments, plus CPO at their full pay. It
  // reveals manager pay, so GET strips it for anyone but admins and that
  // location's GM — see stripPtoForViewer.
  pto?: { adjustments: WeekPtoAdjustment[]; fullCpo: number | null };
}

export interface PeriodKpis {
  design:            KpiMetrics;
  preservation:      KpiMetrics;
  fulfillment:       KpiMetrics;
  resin:             KpiMetrics;
  ga:                KpiMetrics;   // cost only — no production, no ratio
  combined:          KpiMetrics;   // Design + Preservation + Fulfillment (+ G&A cost spread)
}

export interface WindowResult {
  label:       string;
  periodStart: string;
  periodEnd:   string;
  utah:        PeriodKpis;
  georgia:     PeriodKpis;
  combined:    PeriodKpis;   // Utah + Georgia pooled
  // What that same period's own saved schedule (schedule_settings, which
  // keeps every past week's hours indefinitely — see designHours' "past
  // weeks kept as historical record" comment in SchedulePage.tsx) implied
  // for CPO/ratio — the same Estimate/Expected/Goal math used for
  // est-current/est-next (see projectDept's `mode`), just pointed at a past
  // window instead of a future one. Weekly/monthly/quarterly series only
  // (see buildWindowResult's plannedCtx param); undefined for MTD/QTD/YTD.
  planned?:    PlannedResult;
  // How many of this window's weeks came from the Ops Google Sheet backfill
  // (cpo_sheet_backfill) rather than dashboard-tracked payroll/production,
  // per location, out of `totalWeeks`. Weekly/monthly/quarterly series only;
  // absent when no week in the window used the sheet.
  sheetBackfill?: SheetBackfillCount;
  // Same, for the ratio's hours/production (ratio_sheet_backfill — the
  // per-location master-calculations sheets, which reach back further).
  ratioSheetBackfill?: SheetBackfillCount;
}

export interface PlannedResult {
  estimate: RatioVariantResult;
  expected: RatioVariantResult;
  goal:     RatioVariantResult;
}

export interface RatioVariantResult {
  utah:     PeriodKpis;
  georgia:  PeriodKpis;
  combined: PeriodKpis;
}

export interface EstimatedMonthResult {
  label:          string;
  monthStart:     string;
  isSnapshot:     boolean;
  // The 3 trailing calendar months G&A cost was averaged from, e.g. ['Apr 2026','May 2026','Jun 2026']
  gaSourceMonths: string[];
  // "estimate" = each member's own roster ratio (today's behavior).
  // "expected" = each member's role-tier target ratio (Master/Senior/Specialist), ignoring their roster ratio.
  // "goal"     = min(roster ratio, tier target) per member — whichever is stricter.
  estimate:       RatioVariantResult;
  expected:       RatioVariantResult;
  goal:           RatioVariantResult;
}

// ── Salary managers ───────────────────────────────────────────────────────────
// Manager pay/role definitions live in src/lib/managers.ts (single source of
// truth shared with scorecard/route.ts, useActualsWithPayroll.ts, and
// useHistoricalMetrics.ts). Update that file when a manager changes.

const SALARY_MANAGERS = DEPARTMENT_MANAGERS;

// A GM's own logged pay (e.g. covering a shift) should never count toward any
// department's CPO for the weeks they actually held the GM role — their cost
// only ever shows up as the flat annual-salary GM cost folded into the
// combined "Incl. GM" metric (getGmCostForWeeks). Time-aware via isActiveGm,
// not a flat name exclusion, so an employee's pre/post-GM hourly pay (e.g.
// Sloane James's production work before becoming Utah's GM) still counts.
// Production/hours in team_member_week_actuals are untouched either way —
// see the laborRows filter below, which only strips cost.

// ── Date helpers ──────────────────────────────────────────────────────────────

function isoDate(d: Date): string {
  return d.toISOString().split('T')[0];
}

function getMondayOf(dateStr: string): string {
  const d   = new Date(dateStr + 'T12:00:00');
  const dow = d.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  d.setDate(d.getDate() + diff);
  return isoDate(d);
}

function getSundayOf(mondayStr: string): string {
  const d = new Date(mondayStr + 'T12:00:00');
  d.setDate(d.getDate() + 6);
  return isoDate(d);
}

// The n Mondays immediately before `monday` (nearest first) — the trailing
// lookback window buildTrailingRatioOverrides uses to find each member's
// recent actual ratio as of a given period's start.
function getMondaysBefore(monday: string, n: number): string[] {
  const out: string[] = [];
  for (let i = 1; i <= n; i++) {
    const d = new Date(monday + 'T12:00:00');
    d.setDate(d.getDate() - i * 7);
    out.push(isoDate(d));
  }
  return out;
}

function getQuarterStart(date: Date): Date {
  const q = Math.floor(date.getMonth() / 3);
  return new Date(date.getFullYear(), q * 3, 1);
}

function getQuarterLabel(date: Date): string {
  const q = Math.floor(date.getMonth() / 3) + 1;
  return `Q${q} ${date.getFullYear()}`;
}

function monthLabel(yyyymm: string): string {
  const [y, m] = yyyymm.split('-');
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return `${months[parseInt(m) - 1]} ${y}`;
}

function weekLabel(monday: string): string {
  const d = new Date(monday + 'T12:00:00');
  return `W/C ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

// ── Dept normalization ────────────────────────────────────────────────────────

function normDept(raw: string): string {
  const l = raw.toLowerCase();
  if (l.includes('design'))                                         return 'Design';
  if (l.includes('preservation'))                                   return 'Preservation';
  // Preservation labor = Preservation + Checks & Unboxing, everywhere: pay
  // (payroll's "Checks & Unboxing" department), hours ('checks_unboxing'
  // actuals rows) and bonuses — same as Historicals and Scheduling.
  if (l.includes('checks') || l.includes('unboxing'))               return 'Preservation';
  if (l.includes('fulfillment'))                                    return 'Fulfillment';
  // Checked before the G&A/admin branch below — "Resin - Admin" contains
  // "admin" too, and its labor cost belongs in Resin's CPO, not G&A's.
  if (l.includes('resin'))                                          return 'Resin';
  if (l.includes('general') || l.includes('admin') || l === 'g&a') return 'G&A';
  return raw;
}

// Which team_member_week_actuals rows belong to a manager, so the actuals
// ratio can exclude their hours (but keep their production) — a
// ManagerLookup (src/lib/rosterHistory.ts): the roster's isManager flag as it
// was in each row's own week, so flagging someone a manager today doesn't
// change past weeks' ratios. Separate from SALARY_MANAGERS above, which is
// time-aware for the specific hardcoded salary managers.

// ── Core computation ──────────────────────────────────────────────────────────

function computePeriodKpis(
  laborRows:    LaborRow[],
  actualRows:   ActualRow[],
  location:     string,
  weekOfs:      string[],
  isManager:    ManagerLookup,  // see buildManagerLookup
  bonusByDept?: Record<string, number>,  // dept -> $ — Monthly-series callers only, see buildWindowResult
  sheetRows:    SheetBackfillRow[] = [],  // this location's sheet rows for weeks with no dashboard data — see sheetRowsFor
  sheetRatioRows: RatioSheetBackfillRow[] = []  // same, for the ratio
): PeriodKpis {
  const PROD_DEPTS = ['Design', 'Preservation', 'Fulfillment'] as const;
  const ALL_DEPTS  = [...PROD_DEPTS, 'G&A', 'Resin'] as const;

  // Sum labor cost from weekly_labor_cost. A GM's own row for a week they
  // actively held the role is excluded here regardless of department — their
  // cost belongs only in the flat GM-cost formula (see isActiveGm above),
  // never in a department's CPO.
  const laborByDept: Record<string, number> = {};
  for (const row of laborRows.filter(r =>
    r.location === location && weekOfs.includes(r.week_of) &&
    !isActiveGm(location, r.employee, r.week_of)
  )) {
    const dept = normDept(row.department);
    laborByDept[dept] = (laborByDept[dept] ?? 0) + row.gross_pay;
  }

  // Inject salary manager costs (never in weekly_labor_cost). Hours-aware:
  // a manager's pay follows them to any department they actually clocked
  // hours in that week that isn't their home department — see
  // getSalaryMgrCostSplitForWeeks. Sheet-backfilled weeks are skipped — the
  // sheet's cost already includes salaried managers.
  const sheetWeeks = new Set(sheetRows.map(r => r.week_of));
  const ptoAdjustments: WeekPtoAdjustment[] = [];
  const mgrCostByDept = getSalaryMgrCostSplitForWeeks(
    SALARY_MANAGERS, location, weekOfs.filter(w => !sheetWeeks.has(w)),
    actualRows.filter(r => r.location === location),
    normDept,
    ptoAdjustments
  );
  for (const [dept, mgrCost] of Object.entries(mgrCostByDept)) {
    if (mgrCost > 0) laborByDept[dept] = (laborByDept[dept] ?? 0) + mgrCost;
  }

  // Sum hours + production from team_member_week_actuals. ratioHoursByDept /
  // ratioProdByDept mirror hoursByDept / prodByDept but skip manager rows
  // entirely — neither a manager's hours nor their production count toward
  // the ratio — unlike hoursByDept/prodByDept themselves, which stay fully
  // inclusive for cost/CPO/total-hours purposes.
  const hoursByDept:      Record<string, number> = {};
  const ratioHoursByDept: Record<string, number> = {};
  const prodByDept:       Record<string, number> = {};
  const ratioProdByDept:  Record<string, number> = {};
  for (const row of actualRows.filter(r => r.location === location && weekOfs.includes(r.week_of))) {
    const dept = normDept(row.department);
    hoursByDept[dept] = (hoursByDept[dept] ?? 0) + row.actual_hours;
    prodByDept[dept]  = (prodByDept[dept]  ?? 0) + row.actual_orders;
    const isMgr = isManager(location, dept, row.member_name, row.week_of);
    if (!isMgr) {
      ratioHoursByDept[dept] = (ratioHoursByDept[dept] ?? 0) + row.actual_hours;
      ratioProdByDept[dept]  = (ratioProdByDept[dept]  ?? 0) + row.actual_orders;
    }
  }

  // Sheet backfill: the cost sheet has cost + production but no hours, so it
  // stays out of hours and the ratio. The ratio sheet's hours/production are
  // already manager-free, so they feed only the ratio sums — not hours/
  // production, which would double-count the cost sheet's production.
  for (const row of sheetRows) {
    const dept = normDept(row.department);
    laborByDept[dept] = (laborByDept[dept] ?? 0) + row.labor_cost;
    if (row.production != null) prodByDept[dept] = (prodByDept[dept] ?? 0) + row.production;
  }
  for (const row of sheetRatioRows) {
    const dept = normDept(row.department);
    ratioHoursByDept[dept] = (ratioHoursByDept[dept] ?? 0) + row.ratio_hours;
    ratioProdByDept[dept]  = (ratioProdByDept[dept]  ?? 0) + row.ratio_production;
  }

  function makeMetrics(dept: string, overrideProduction?: number): KpiMetrics {
    const hours          = hoursByDept[dept] ?? 0;
    const production     = overrideProduction ?? (prodByDept[dept] ?? 0);
    const laborCost      = laborByDept[dept] ?? 0;
    const bonusCost       = bonusByDept?.[dept] ?? 0;
    const ratioHours      = ratioHoursByDept[dept] ?? 0;
    const ratioProduction = ratioProdByDept[dept] ?? 0;
    const deptPto         = ptoAdjustments.filter(a => a.department === dept);
    const ptoCredit       = deptPto.reduce((s, a) => s + a.fullCost - a.adjustedCost, 0);
    return {
      ...(deptPto.length > 0 && {
        pto: { adjustments: deptPto, fullCpo: (laborCost + ptoCredit > 0 && production > 0) ? (laborCost + ptoCredit) / production : null },
      }),
      hours,
      production,
      laborCost,
      bonusCost,
      ratioHours,
      ratioProduction,
      ratio:          (ratioHours > 0 && ratioProduction > 0) ? ratioHours / ratioProduction : null,
      cpo:            (laborCost > 0 && production > 0) ? laborCost / production : null,
      cpoWithGM:      null,
      cpoWithBonus:   ((laborCost + bonusCost) > 0 && production > 0) ? (laborCost + bonusCost) / production : null,
      cpoWithGMBonus: null,
      hasData:        hours > 0 || production > 0 || laborCost > 0 || bonusCost > 0 || ratioHours > 0,
    };
  }

  const design       = makeMetrics('Design');
  const preservation = makeMetrics('Preservation');
  const fulfillment  = makeMetrics('Fulfillment');
  const resin        = makeMetrics('Resin');

  // Combined = Design + Preservation + Fulfillment (Resin excluded from blended CPO)
  const totalProdOrders = design.production + preservation.production + fulfillment.production;

  // G&A CPO = G&A labor cost / total production orders (no production of its own)
  const ga           = makeMetrics('G&A', totalProdOrders);
  const totalHours      = design.hours      + preservation.hours      + fulfillment.hours;
  const gaCost          = ga.laborCost;

  // Blended CPO: sum of per-dept CPOs + G&A spread across total production orders
  let blendedCPO: number | null = null;
  let blendedSum = 0;
  let blendedHasData = false;
  for (const m of [design, preservation, fulfillment]) {
    if (m.cpo !== null) { blendedSum += m.cpo; blendedHasData = true; }
  }
  if (gaCost > 0 && totalProdOrders > 0) {
    blendedSum += gaCost / totalProdOrders;
    blendedHasData = true;
  }
  if (blendedHasData) blendedCPO = blendedSum;

  // GM cost is location-wide, not per-department — compute once per location
  // and spread across total production orders (never sum once per dept).
  const gmCostPerLocation = getGmCostForWeeks(location, weekOfs);

  const blendedCPOWithGM =
    blendedCPO !== null && totalProdOrders > 0
      ? blendedCPO + gmCostPerLocation / totalProdOrders
      : blendedCPO !== null
        ? blendedCPO
        : null;

  // Bonus-inclusive blended CPO, mirroring the GM-inclusive block above but
  // additive per-dept (bonus IS attributable per department, unlike GM).
  let blendedCPOWithBonus: number | null = null;
  let blendedSumWithBonus = 0;
  let blendedHasDataWithBonus = false;
  for (const m of [design, preservation, fulfillment]) {
    if (m.cpoWithBonus !== null) { blendedSumWithBonus += m.cpoWithBonus; blendedHasDataWithBonus = true; }
  }
  const gaCostWithBonus = gaCost + ga.bonusCost;
  if (gaCostWithBonus > 0 && totalProdOrders > 0) {
    blendedSumWithBonus += gaCostWithBonus / totalProdOrders;
    blendedHasDataWithBonus = true;
  }
  if (blendedHasDataWithBonus) blendedCPOWithBonus = blendedSumWithBonus;

  const blendedCPOWithGMBonus =
    blendedCPOWithBonus !== null && totalProdOrders > 0
      ? blendedCPOWithBonus + gmCostPerLocation / totalProdOrders
      : blendedCPOWithBonus;

  const combinedBonusCost = design.bonusCost + preservation.bonusCost + fulfillment.bonusCost + ga.bonusCost;

  // Combined ratio: sum of per-dept ratios (additive, mirrors scorecard)
  let combinedRatio: number | null = null;
  let ratioSum = 0; let ratioHasData = false;
  for (const m of [design, preservation, fulfillment]) {
    if (m.ratio !== null) { ratioSum += m.ratio; ratioHasData = true; }
  }
  if (ratioHasData) combinedRatio = ratioSum;

  const combinedLaborCost = design.laborCost + preservation.laborCost + fulfillment.laborCost + gaCost;
  const combinedRatioHours      = design.ratioHours      + preservation.ratioHours      + fulfillment.ratioHours;
  const combinedRatioProduction = design.ratioProduction + preservation.ratioProduction + fulfillment.ratioProduction;

  const combined: KpiMetrics = {
    hours:      totalHours,
    production: totalProdOrders,
    laborCost:  combinedLaborCost,
    bonusCost:  combinedBonusCost,
    ratioHours:      combinedRatioHours,
    ratioProduction: combinedRatioProduction,
    ratio:      combinedRatio,
    cpo:        blendedCPO,
    cpoWithGM:  blendedCPOWithGM,
    cpoWithBonus:   blendedCPOWithBonus,
    cpoWithGMBonus: blendedCPOWithGMBonus,
    hasData:    totalHours > 0 || totalProdOrders > 0 || combinedLaborCost > 0 || combinedRatioHours > 0,
  };

  return { design, preservation, fulfillment, resin, ga, combined };
}

function poolLocations(utah: PeriodKpis, georgia: PeriodKpis): PeriodKpis {
  function poolMetrics(a: KpiMetrics, b: KpiMetrics): KpiMetrics {
    const hours          = a.hours          + b.hours;
    const production     = a.production     + b.production;
    const laborCost      = a.laborCost      + b.laborCost;
    const bonusCost       = a.bonusCost      + b.bonusCost;
    const ratioHours      = a.ratioHours      + b.ratioHours;
    const ratioProduction = a.ratioProduction + b.ratioProduction;
    return {
      hours, production, laborCost, bonusCost, ratioHours, ratioProduction,
      ratio:          (ratioHours > 0 && ratioProduction > 0) ? ratioHours / ratioProduction : null,
      cpo:            (laborCost > 0 && production > 0) ? laborCost / production : null,
      cpoWithGM:      null,
      cpoWithBonus:   ((laborCost + bonusCost) > 0 && production > 0) ? (laborCost + bonusCost) / production : null,
      cpoWithGMBonus: null,
      hasData:        hours > 0 || production > 0 || laborCost > 0 || bonusCost > 0 || ratioHours > 0,
    };
  }

  const design       = poolMetrics(utah.design,       georgia.design);
  const preservation = poolMetrics(utah.preservation, georgia.preservation);
  const fulfillment  = poolMetrics(utah.fulfillment,  georgia.fulfillment);
  const resin        = poolMetrics(utah.resin,        georgia.resin);
  const ga           = poolMetrics(utah.ga,           georgia.ga);

  const totalProdOrders = design.production + preservation.production + fulfillment.production;

  // Re-derive blended CPO additively from pooled dept metrics (don't sum two blendedCPOs)
  let blendedCPO: number | null = null;
  let blendedSum = 0; let blendedHasData = false;
  for (const m of [design, preservation, fulfillment]) {
    if (m.cpo !== null) { blendedSum += m.cpo; blendedHasData = true; }
  }
  if (ga.laborCost > 0 && totalProdOrders > 0) {
    blendedSum += ga.laborCost / totalProdOrders; blendedHasData = true;
  }
  if (blendedHasData) blendedCPO = blendedSum;

  // Combined GM cost = Utah GM + Georgia GM
  const utahGMCost    = utah.combined.cpoWithGM !== null && utah.combined.cpo !== null && utah.combined.production > 0
    ? (utah.combined.cpoWithGM    - utah.combined.cpo)    * utah.combined.production    : 0;
  const georgiaGMCost = georgia.combined.cpoWithGM !== null && georgia.combined.cpo !== null && georgia.combined.production > 0
    ? (georgia.combined.cpoWithGM - georgia.combined.cpo) * georgia.combined.production : 0;
  const totalGMCost   = utahGMCost + georgiaGMCost;

  const blendedCPOWithGM =
    blendedCPO !== null && totalProdOrders > 0
      ? blendedCPO + totalGMCost / totalProdOrders
      : blendedCPO;

  // Bonus is already additive per pooled dept (no reverse-derivation needed
  // the way GM cost requires, since bonusCost isn't spread org-wide).
  let blendedCPOWithBonus: number | null = null;
  let blendedSumWithBonus = 0; let blendedHasDataWithBonus = false;
  for (const m of [design, preservation, fulfillment]) {
    if (m.cpoWithBonus !== null) { blendedSumWithBonus += m.cpoWithBonus; blendedHasDataWithBonus = true; }
  }
  const gaCostWithBonus = ga.laborCost + ga.bonusCost;
  if (gaCostWithBonus > 0 && totalProdOrders > 0) {
    blendedSumWithBonus += gaCostWithBonus / totalProdOrders; blendedHasDataWithBonus = true;
  }
  if (blendedHasDataWithBonus) blendedCPOWithBonus = blendedSumWithBonus;

  const blendedCPOWithGMBonus =
    blendedCPOWithBonus !== null && totalProdOrders > 0
      ? blendedCPOWithBonus + totalGMCost / totalProdOrders
      : blendedCPOWithBonus;

  const combinedBonusCost = design.bonusCost + preservation.bonusCost + fulfillment.bonusCost + ga.bonusCost;

  let combinedRatio: number | null = null;
  let ratioSum = 0; let ratioHasData = false;
  for (const m of [design, preservation, fulfillment]) {
    if (m.ratio !== null) { ratioSum += m.ratio; ratioHasData = true; }
  }
  if (ratioHasData) combinedRatio = ratioSum;

  const combinedLaborCost = design.laborCost + preservation.laborCost + fulfillment.laborCost + ga.laborCost;
  const totalHours        = design.hours + preservation.hours + fulfillment.hours;
  const combinedRatioHours      = design.ratioHours      + preservation.ratioHours      + fulfillment.ratioHours;
  const combinedRatioProduction = design.ratioProduction + preservation.ratioProduction + fulfillment.ratioProduction;

  const combined: KpiMetrics = {
    hours: totalHours, production: totalProdOrders, laborCost: combinedLaborCost,
    bonusCost: combinedBonusCost,
    ratioHours: combinedRatioHours, ratioProduction: combinedRatioProduction,
    ratio: combinedRatio, cpo: blendedCPO, cpoWithGM: blendedCPOWithGM,
    cpoWithBonus: blendedCPOWithBonus, cpoWithGMBonus: blendedCPOWithGMBonus,
    hasData: totalHours > 0 || totalProdOrders > 0,
  };

  return { design, preservation, fulfillment, resin, ga, combined };
}

// Context needed to also compute a window's `planned` comparison — only
// passed by the weekly/monthly/quarterly series (see the GET handler),
// since MTD/QTD/YTD are "where do we stand right now" cards, not the
// completed-period comparison "planned vs actual" is about.
interface PlannedCtx {
  settings:        ScheduleSettingRow[];
  paidHolidays:    string[];
  managerHomeDept: Map<string, Set<string>>;
  // For Preservation's estimated check time — see checksPerUnitBefore.
  actualRows:      ActualRow[];
  isManager:       ManagerLookup;
  // Each roster member's goal inputs week by week — see rosterHistory.ts.
  rosterHistory:   RosterHistory;
}

// A location's actual check/unboxing hours per Preservation bouquet over the
// 4 completed weeks before `periodStart`, managers left out as in the actual
// ratio. projectDept adds this to planned bouquets that come from a
// press-only roster ratio, so planned and actual ratios both count checks.
function checksPerUnitBefore(ctx: PlannedCtx, location: string, periodStart: string, lookbackWeeks = 4): number {
  const weeks = new Set(getMondaysBefore(periodStart, lookbackWeeks));
  let checkHours = 0, bouquets = 0;
  for (const row of ctx.actualRows) {
    if (row.location !== location || !weeks.has(row.week_of)) continue;
    if (normDept(row.department) !== 'Preservation') continue;
    if (ctx.isManager(location, 'Preservation', row.member_name, row.week_of)) continue;
    const l = row.department.toLowerCase();
    if (l.includes('checks') || l.includes('unboxing')) checkHours += row.actual_hours;
    else bouquets += row.actual_orders;
  }
  return checkHours > 0 && bouquets > 0 ? checkHours / bouquets : 0;
}

function buildWindowResult(
  label:        string,
  start:        string,
  end:          string,
  laborRows:    LaborRow[],
  actualRows:   ActualRow[],
  isManager:    ManagerLookup,
  bonusByLocDept?: Record<string, Record<string, number>>,  // location -> dept -> $ — Monthly-series only
  plannedCtx?:  PlannedCtx,
  sheet?:       SheetBackfill   // weekly/monthly/quarterly series only
): WindowResult {
  const weekOfs = getWeekMondays(start, end);
  const utahSheet         = sheetRowsFor(sheet, sheet?.rows,      'Utah',    weekOfs);
  const georgiaSheet      = sheetRowsFor(sheet, sheet?.rows,      'Georgia', weekOfs);
  const utahRatioSheet    = sheetRowsFor(sheet, sheet?.ratioRows, 'Utah',    weekOfs);
  const georgiaRatioSheet = sheetRowsFor(sheet, sheet?.ratioRows, 'Georgia', weekOfs);
  const utah    = computePeriodKpis(laborRows, actualRows, 'Utah',    weekOfs, isManager, bonusByLocDept?.['Utah'],    utahSheet,    utahRatioSheet);
  const georgia = computePeriodKpis(laborRows, actualRows, 'Georgia', weekOfs, isManager, bonusByLocDept?.['Georgia'], georgiaSheet, georgiaRatioSheet);
  const result: WindowResult = { label, periodStart: start, periodEnd: end, utah, georgia, combined: poolLocations(utah, georgia) };
  if (plannedCtx) result.planned = buildPlannedWindowResult(plannedCtx, weekOfs, actualRows, utah.ga.laborCost, georgia.ga.laborCost);
  result.sheetBackfill      = countSheetWeeks(weekOfs, utahSheet,      georgiaSheet);
  result.ratioSheetBackfill = countSheetWeeks(weekOfs, utahRatioSheet, georgiaRatioSheet);
  return result;
}

// A location's sheet-backfill rows (from either sheet table) for the given
// weeks, limited to weeks the dashboard has no labor or actuals rows of its
// own for that location.
function sheetRowsFor<T extends { location: string; week_of: string }>(
  sheet: SheetBackfill | undefined, rows: T[] | undefined, location: string, weekOfs: string[]
): T[] {
  if (!sheet || !rows) return [];
  const weeks = new Set(weekOfs);
  return rows.filter(r =>
    r.location === location && weeks.has(r.week_of) && !sheet.realWeekKeys.has(`${location}|${r.week_of}`));
}

// undefined when no week in the window used the sheet.
function countSheetWeeks(
  weekOfs: string[],
  utahRows:    { week_of: string; is_estimate?: boolean }[],
  georgiaRows: { week_of: string; is_estimate?: boolean }[]
): SheetBackfillCount | undefined {
  if (utahRows.length === 0 && georgiaRows.length === 0) return undefined;
  const weeks = (rows: { week_of: string }[]) => new Set(rows.map(r => r.week_of)).size;
  const estUtah    = weeks(utahRows.filter(r => r.is_estimate));
  const estGeorgia = weeks(georgiaRows.filter(r => r.is_estimate));
  return {
    totalWeeks: weekOfs.length,
    utah:       weeks(utahRows),
    georgia:    weeks(georgiaRows),
    ...(estUtah > 0 || estGeorgia > 0 ? { estimated: { utah: estUtah, georgia: estGeorgia } } : {}),
  };
}

// A member's own ratio can improve (or slip) fast enough that today's
// roster ratio is a poor stand-in for what it was months ago — so Estimated/
// Goal's "own ratio" component, for a past window, uses each member's own
// actual ratio (hours-weighted: sum(actual_hours)/sum(actual_orders), not an
// average of weekly ratios, since a single 0-production week would otherwise
// spike or void it) over the 4 completed weeks immediately before that
// window starts, rather than their current roster ratio. 4 (not a longer
// lookback) so a big jump in someone's pace shows up in the comparison
// promptly instead of getting smoothed out — especially for a wide window
// like a full month, where the ratio at the window's start can otherwise be
// stale by the time the window ends. Falls back to the roster ratio for
// anyone with no actuals in that lookback (new hire, or a window early
// enough that 4 prior weeks of tracked actuals don't exist yet). Keyed
// `${dept}|${name}` (dept = the same 'Design'/'Preservation'/'Fulfillment'/
// 'Resin' strings projectDept is called with) since one map covers every
// department's roster in a single pass.
function buildTrailingRatioOverrides(
  actualRows:  ActualRow[],
  location:    string,
  periodStart: string,
  lookbackWeeks = 4,
): Map<string, number> {
  const trailingWeeks = new Set(getMondaysBefore(periodStart, lookbackWeeks));
  const hoursByKey: Record<string, number> = {};
  const prodByKey:  Record<string, number> = {};
  for (const row of actualRows) {
    if (row.location !== location || !trailingWeeks.has(row.week_of)) continue;
    const key = `${normDept(row.department)}|${row.member_name.trim().toLowerCase()}`;
    hoursByKey[key] = (hoursByKey[key] ?? 0) + row.actual_hours;
    prodByKey[key]  = (prodByKey[key]  ?? 0) + row.actual_orders;
  }
  const overrides = new Map<string, number>();
  for (const key of Object.keys(hoursByKey)) {
    const hours = hoursByKey[key], production = prodByKey[key];
    if (hours > 0 && production > 0) overrides.set(key, hours / production);
  }
  return overrides;
}

// What this same window's own saved schedule implied for CPO/ratio, in all
// three modes projectPeriodForLocation supports — mirrors est-current/
// est-next's Estimate/Expected/Goal exactly, just pointed at a past window
// instead of a future one (and, unlike that future-facing call, feeding it
// each member's trailing-actual ratio in place of their current roster
// ratio — see buildTrailingRatioOverrides). G&A has no schedule to project
// from in either direction; unlike a future month (which has to fall back to
// a trailing actual average, see averageGaCostForMonths), a past window's
// real G&A spend is already known, so that actual figure is reused as-is
// here rather than inventing a "planned G&A cost" that doesn't exist — this
// only lets planned G&A *production* (the org's projected order/frame/
// bouquet total) differ from actual, which is the only lever a schedule can
// pull anyway.
function buildPlannedWindowResult(
  ctx:            PlannedCtx,
  weekOfs:        string[],
  actualRows:     ActualRow[],
  utahGaCost:     number,
  georgiaGaCost:  number,
): PlannedResult {
  const periodStart          = weekOfs[0];
  const utahRatioOverride    = periodStart ? buildTrailingRatioOverrides(actualRows, 'Utah',    periodStart) : undefined;
  const georgiaRatioOverride = periodStart ? buildTrailingRatioOverrides(actualRows, 'Georgia', periodStart) : undefined;
  const utahChecks    = periodStart ? checksPerUnitBefore(ctx, 'Utah',    periodStart) : 0;
  const georgiaChecks = periodStart ? checksPerUnitBefore(ctx, 'Georgia', periodStart) : 0;
  function variant(mode: 'estimate' | 'expected' | 'goal'): RatioVariantResult {
    const utah    = projectPeriodForLocation(ctx.settings, 'Utah',    weekOfs, utahGaCost,    ctx.paidHolidays, mode, ctx.managerHomeDept, utahRatioOverride,    utahChecks,    ctx.rosterHistory);
    const georgia = projectPeriodForLocation(ctx.settings, 'Georgia', weekOfs, georgiaGaCost, ctx.paidHolidays, mode, ctx.managerHomeDept, georgiaRatioOverride, georgiaChecks, ctx.rosterHistory);
    return { utah, georgia, combined: poolLocations(utah, georgia) };
  }
  return { estimate: variant('estimate'), expected: variant('expected'), goal: variant('goal') };
}

// Trailing N-completed-calendar-months average of actual G&A labor cost for a
// location. Used to project G&A into estimated months, which have no actuals
// of their own to draw from. Reuses computePeriodKpis so any G&A salary-manager
// cost injection stays consistent with historical months automatically. No
// actual rows are passed in (G&A cost only), so manager names don't matter here.
function averageGaCostForMonths(
  laborRows: LaborRow[],
  location:  string,
  now:       Date,
  months = 3
): { avg: number; monthKeys: string[] } {
  let total = 0;
  const monthKeys: string[] = [];
  for (let i = months; i >= 1; i--) {
    const first   = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const last    = new Date(now.getFullYear(), now.getMonth() - i + 1, 0);
    const weekOfs = getWeekMondays(isoDate(first), isoDate(last));
    total += computePeriodKpis(laborRows, [], location, weekOfs, () => false).ga.laborCost;
    monthKeys.push(isoDate(first).slice(0, 7));
  }
  return { avg: months > 0 ? total / months : 0, monthKeys };
}

// Schedule -> cost projection (projectDept) lives in src/lib/scheduleProjection.ts,
// shared with /api/labor-forecast.

function buildRatioVariant(
  settings:      ScheduleSettingRow[],
  monthKey:      string,
  utahGaCost:    number,
  georgiaGaCost: number,
  paidHolidays:  string[],
  mode:          'estimate' | 'expected' | 'goal',
  managerHomeDept: Map<string, Set<string>>,
  checksPerUnit: { utah: number; georgia: number } = { utah: 0, georgia: 0 },
): RatioVariantResult {
  const utah    = projectMonthForLocation(settings, 'Utah',    monthKey, utahGaCost,    paidHolidays, mode, managerHomeDept, checksPerUnit.utah);
  const georgia = projectMonthForLocation(settings, 'Georgia', monthKey, georgiaGaCost, paidHolidays, mode, managerHomeDept, checksPerUnit.georgia);
  return { utah, georgia, combined: poolLocations(utah, georgia) };
}

// Month-based wrapper for est-current/est-next — computes weekOfs from a
// calendar month and defers to projectPeriodForLocation below.
function projectMonthForLocation(
  settings:   ScheduleSettingRow[],
  location:   string,
  monthStart: string,
  gaCost:     number,
  paidHolidays: string[],
  mode:       'estimate' | 'expected' | 'goal',
  managerHomeDept: Map<string, Set<string>>,
  checksPerUnit = 0,
): PeriodKpis {
  const monthEnd = new Date(monthStart + 'T12:00:00');
  monthEnd.setMonth(monthEnd.getMonth() + 1);
  monthEnd.setDate(0);
  const weekOfs = getWeekMondays(monthStart, isoDate(monthEnd));
  return projectPeriodForLocation(settings, location, weekOfs, gaCost, paidHolidays, mode, managerHomeDept, undefined, checksPerUnit);
}

// What a location's saved schedule (schedule_settings) implies for
// CPO/ratio over an arbitrary set of weeks — future (est-current/est-next,
// via projectMonthForLocation above) or past (buildPlannedWindowResult
// below, for the Historicals "planned vs actual" comparison). weekOfs need
// not be a calendar month; a past window's own saved designHours/
// designDailyHours entries are read the same way regardless of how old
// they are (see SchedulePage.tsx's "past weeks kept as historical record").
function projectPeriodForLocation(
  settings:   ScheduleSettingRow[],
  location:   string,
  weekOfs:    string[],
  gaCost:     number,
  paidHolidays: string[],
  mode:       'estimate' | 'expected' | 'goal',
  managerHomeDept: Map<string, Set<string>>,
  ratioOverride?: Map<string, number>,  // see projectDept's own param of the same name
  checksPerUnit = 0,                    // Preservation only — see checksPerUnitBefore
  // Past windows only: project each week with the roster as it stood that
  // week (ratio, tier, manager flag, pay — see rosterHistory.ts) instead of
  // today's. Future months leave it out and use the live roster.
  rosterHistory?: RosterHistory,
): PeriodKpis {
  const holidaySet = new Set(paidHolidays);

  const get = (key: string) => settings.find(r => r.location === location && r.key === key)?.value ?? {};

  const designHours      = get('designHours')      as HoursMap;
  const presHours        = get('presHours')        as HoursMap;
  const ffHours          = get('ffHours')          as HoursMap;
  const designDailyHours = get('designDailyHours') as DailyHoursMap;
  const presDailyHours   = get('presDailyHours')   as DailyHoursMap;
  const ffDailyHours     = get('ffDailyHours')     as DailyHoursMap;
  // Hourly managers' true total work hours (management + production combined),
  // entered separately from their production hours in Scheduling — e.g. a
  // design manager scheduled for 26 production hours but paid for a full
  // 40hr/week. Keyed by memberId, one shared map across all departments.
  // Falls back to production hours per week if a manager has no entry here.
  const mgrTotalHours    = get('mgrTotalHours')    as HoursMap;
  const resinHours       = get('resinHours')       as HoursMap;
  const resinDailyHours  = get('resinDailyHours')  as DailyHoursMap;
  // Scheduled check/unboxing hours are paid Preservation time (not production).
  const presCheckHours   = get('presCheckHours')   as DailyHoursMap;

  // The roster for a set of weeks: live, or (rosterHistory given) as it
  // stood in that one week.
  const rosterFor = (key: 'designRoster' | 'presRoster' | 'ffRoster' | 'resinRoster', week?: string): unknown =>
    rosterHistory && week ? rosterAsOf(get(key), rosterHistory, location, key, week) : get(key);

  // Resin's roster is stored as a plain array (see ResinPage.tsx), not the
  // memberId-keyed Record the other three departments use — key it the same
  // way before handing it to projectDept, which otherwise reuses the exact
  // same roster-entry shape (ratio/payType/hourlyRate/annualSalary/isManager/
  // standardWeeklyHours/standardTotalWeeklyHours/employment dates) with no
  // other changes needed.
  // Resin is a single shared (Utah-only) roster in practice, so this reads
  // as empty/zero for Georgia rather than needing a special case.
  const keyedResin = (raw: unknown): Record<string, DesignRosterEntry> => {
    const arr = Array.isArray(raw) ? raw as (DesignRosterEntry & { id: string })[] : [];
    return Object.fromEntries(arr.map(m => [m.id, m]));
  };

  type DeptProjection = ReturnType<typeof projectDept>;
  function projectWeeks(weeks: string[], week?: string) {
    return {
      design: projectDept(rosterFor('designRoster', week) as Record<string, DesignRosterEntry>, designHours, designDailyHours, weeks, location, 'Design',       holidaySet, mode, mgrTotalHours, managerHomeDept, ratioOverride),
      pres:   projectDept(rosterFor('presRoster',   week) as Record<string, PresRosterEntry>,   presHours,   presDailyHours,   weeks, location, 'Preservation', holidaySet, mode, mgrTotalHours, managerHomeDept, ratioOverride, undefined, presCheckHours, checksPerUnit),
      ff:     projectDept(rosterFor('ffRoster',     week) as Record<string, PresRosterEntry>,   ffHours,     ffDailyHours,     weeks, location, 'Fulfillment',  holidaySet, mode, mgrTotalHours, managerHomeDept, ratioOverride),
      resin:  projectDept(keyedResin(rosterFor('resinRoster', week)),                           resinHours,  resinDailyHours,  weeks, location, 'Resin',        holidaySet, mode, mgrTotalHours, managerHomeDept, ratioOverride),
    };
  }
  const addProj = (a: DeptProjection, b: DeptProjection): DeptProjection => ({
    hours: a.hours + b.hours, production: a.production + b.production, laborCost: a.laborCost + b.laborCost,
    ratioHours: a.ratioHours + b.ratioHours, ratioProduction: a.ratioProduction + b.ratioProduction,
  });
  let designMetrics: DeptProjection, presMetrics: DeptProjection, ffMetrics: DeptProjection, resinMetrics: DeptProjection;
  if (rosterHistory && rosterHistory.size > 0) {
    // Week by week, each with its own roster — every projectDept output is a
    // plain sum over weeks, so adding the weeks up gives the window.
    const zero: DeptProjection = { hours: 0, production: 0, laborCost: 0, ratioHours: 0, ratioProduction: 0 };
    designMetrics = presMetrics = ffMetrics = resinMetrics = zero;
    for (const w of weekOfs) {
      const p = projectWeeks([w], w);
      designMetrics = addProj(designMetrics, p.design);
      presMetrics   = addProj(presMetrics,   p.pres);
      ffMetrics     = addProj(ffMetrics,     p.ff);
      resinMetrics  = addProj(resinMetrics,  p.resin);
    }
  } else {
    const p = projectWeeks(weekOfs);
    designMetrics = p.design; presMetrics = p.pres; ffMetrics = p.ff; resinMetrics = p.resin;
  }

  function toMetrics(m: { hours: number; production: number; laborCost: number; ratioHours: number; ratioProduction: number }): KpiMetrics {
    return {
      hours:      m.hours,
      production: m.production,
      laborCost:  m.laborCost,
      bonusCost:  0,   // est-current/est-next never have bonus data by design
      ratioHours:      m.ratioHours,
      ratioProduction: m.ratioProduction,
      ratio:      m.ratioHours > 0 && m.ratioProduction > 0 ? m.ratioHours / m.ratioProduction : null,
      cpo:        m.laborCost > 0 && m.production > 0 ? m.laborCost / m.production : null,
      cpoWithGM:  null,
      cpoWithBonus:   null,
      cpoWithGMBonus: null,
      hasData:    m.hours > 0 || m.production > 0 || m.laborCost > 0,
    };
  }

  const design       = toMetrics(designMetrics);
  const preservation = toMetrics(presMetrics);
  const fulfillment  = toMetrics(ffMetrics);
  const resin        = toMetrics(resinMetrics);

  // Resin is intentionally excluded from totalProdOrders/combined/ga below —
  // matches its existing treatment everywhere else in this route (e.g.
  // computePeriodKpis' ALL_DEPTS-based org totals), not a side effect of
  // adding it here. It's still returned as its own field for the Resin tab.
  const totalProdOrders = design.production + preservation.production + fulfillment.production;

  // G&A has no production of its own — mirror computePeriodKpis, which spreads
  // it across total org production so its CPO ($/unit) is computable.
  const ga: KpiMetrics = {
    hours: 0, production: totalProdOrders, laborCost: gaCost,
    bonusCost: 0,
    ratioHours: 0, ratioProduction: 0,
    ratio: null,
    cpo: gaCost > 0 && totalProdOrders > 0 ? gaCost / totalProdOrders : null,
    cpoWithGM: null,
    cpoWithBonus: null,
    cpoWithGMBonus: null,
    hasData: gaCost > 0,
  };

  const totalHours        = design.hours       + preservation.hours       + fulfillment.hours;
  const combinedLaborCost = design.laborCost   + preservation.laborCost   + fulfillment.laborCost + ga.laborCost;

  let blendedCPO: number | null = null;
  let blendedSum = 0; let blendedHasData = false;
  for (const m of [design, preservation, fulfillment]) {
    if (m.cpo !== null) { blendedSum += m.cpo; blendedHasData = true; }
  }
  if (gaCost > 0 && totalProdOrders > 0) {
    blendedSum += gaCost / totalProdOrders;
    blendedHasData = true;
  }
  if (blendedHasData) blendedCPO = blendedSum;

  // GM cost for projected month
  const gmCostTotal = getGmCostForWeeks(location, weekOfs);

  const blendedCPOWithGM =
    blendedCPO !== null && totalProdOrders > 0
      ? blendedCPO + gmCostTotal / totalProdOrders
      : blendedCPO;

  let combinedRatio: number | null = null;
  let ratioSum = 0; let ratioHasData = false;
  for (const m of [design, preservation, fulfillment]) {
    if (m.ratio !== null) { ratioSum += m.ratio; ratioHasData = true; }
  }
  if (ratioHasData) combinedRatio = ratioSum;

  const combinedRatioHours      = design.ratioHours      + preservation.ratioHours      + fulfillment.ratioHours;
  const combinedRatioProduction = design.ratioProduction + preservation.ratioProduction + fulfillment.ratioProduction;

  const combined: KpiMetrics = {
    hours: totalHours, production: totalProdOrders, laborCost: combinedLaborCost,
    bonusCost: 0,
    ratioHours: combinedRatioHours, ratioProduction: combinedRatioProduction,
    ratio: combinedRatio, cpo: blendedCPO, cpoWithGM: blendedCPOWithGM,
    cpoWithBonus: null, cpoWithGMBonus: null,
    hasData: totalHours > 0 || totalProdOrders > 0 || combinedLaborCost > 0,
  };

  return { design, preservation, fulfillment, resin, ga, combined };
}

// ── GET /api/kpis ─────────────────────────────────────────────────────────────
//
// Query params:
//   windows = comma-separated list of:
//     mtd, qtd, ytd
//     weekly-N     (last N completed weeks,    default 12)
//     monthly-N    (last N completed months,   default 12)
//     quarterly-N  (last N completed quarters, default 4)
//     est-current  (estimated current month)
//     est-next     (estimated next month)
//
// Returns: { windows: WindowResult[], estimated: { current?, next? } }

// Manager PTO details show a manager's pay, so they only go to admins and the
// GM of that manager's location — never other managers, the other
// location's GM, or the Scorecards sync caller. Mutates `windows` in place.
function stripPtoForViewer(windows: WindowResult[], visibleLocations: Set<string>) {
  for (const w of windows) {
    for (const [loc, kpis] of [['Utah', w.utah], ['Georgia', w.georgia]] as const) {
      if (visibleLocations.has(loc)) continue;
      for (const m of Object.values(kpis)) delete (m as KpiMetrics).pto;
    }
  }
}

export async function GET(req: NextRequest) {
  const isSyncCaller = hasBearerSecret(req.headers.get('authorization'), process.env.SCORECARDS_SYNC_SECRET);
  const ptoVisibleLocations = new Set<string>();
  if (!isSyncCaller) {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const { data: viewer } = await supabase
      .from('user_profiles')
      .select('role, location')
      .eq('clerk_user_id', userId)
      .maybeSingle();
    if (viewer?.role === 'admin') { ptoVisibleLocations.add('Utah'); ptoVisibleLocations.add('Georgia'); }
    else if (viewer?.role === 'general_manager' && viewer.location) ptoVisibleLocations.add(viewer.location);
  }

  const windowsParam = req.nextUrl.searchParams.get('windows')
    ?? 'mtd,qtd,ytd,weekly-12,monthly-12,quarterly-4,est-current,est-next';
  const requested = windowsParam.split(',').map(s => s.trim());

  const now   = new Date();
  const today = isoDate(now);

  // Business-month convention: the "current" month is whichever calendar
  // month contains the Monday of the current week — the same first-Monday
  // attribution getWeekMondays already uses to bucket weeks into months.
  // Without this, MTD/estimates flip over to the next calendar month a day
  // or two before the business week that owns those trailing days is done.
  const businessMonthKey    = getMondayOf(today).slice(0, 7); // "YYYY-MM"
  const [businessYear, businessMonthNum] = businessMonthKey.split('-').map(Number); // businessMonthNum is 1-indexed
  const businessMonthDate   = new Date(businessYear, businessMonthNum - 1, 1);

  // Determine how far back we need data
  const monthsBack   = Math.max(...requested.filter(w => w.startsWith('monthly-')).map(w => parseInt(w.split('-')[1]) || 12),   12);
  const quartersBack = Math.max(...requested.filter(w => w.startsWith('quarterly-')).map(w => parseInt(w.split('-')[1]) || 4), 4);
  const weeksBack    = Math.max(...requested.filter(w => w.startsWith('weekly-')).map(w => parseInt(w.split('-')[1]) || 12),    12);

  const earliestDate = [
    `${now.getFullYear()}-01-01`,
    isoDate(getQuarterStart(now)),
    isoDate(new Date(now.getFullYear(), now.getMonth() - monthsBack,       1)),
    isoDate(new Date(now.getFullYear(), now.getMonth() - quartersBack * 3, 1)),
    isoDate(new Date(now.getTime() - weeksBack * 7 * 24 * 60 * 60 * 1000)),
  ].sort()[0];
  // Actuals reach PTO_RATE_TRAILING_WEEKS further back than everything else,
  // so a manager's PTO week early in range can still find their normal cost
  // per order (see ptoAdjustedHomeCost). Every other actuals use is bounded
  // to its own weeks, so the extra rows only feed that — and realWeekKeys
  // below skips them.
  const actualsStart = isoDate(new Date(new Date(earliestDate + 'T12:00:00').getTime() - PTO_RATE_TRAILING_WEEKS * 7 * 24 * 60 * 60 * 1000));

  try {
    // Single set of queries — all computation happens in memory. Roster is
    // fetched here (not just inside the est-current/est-next block below) so
    // the actuals windows can also identify which team_member_week_actuals
    // rows belong to a manager, for the ratio's manager-hours exclusion.
    //
    // fetchAllRows, not a plain .select() — weekly_labor_cost and
    // team_member_week_actuals are well past (or, for actuals, closing in
    // on) Postgrest's silent 1000-row cap, and earliestDate here can span
    // up to a year. A plain unranged .select() was silently dropping
    // whichever rows landed past row 1000 (arbitrary order, no error), which
    // is what made Georgia Design's MTD CPO read a third of its real value.
    const [laborRows, actualRows, rosterRes, bonusRows, sheetRows, ratioSheetRows, rosterHistoryRows] = await Promise.all([
      fetchAllRows<LaborRow>((from, to) =>
        supabase
          .from('weekly_labor_cost')
          .select('employee,location,department,week_of,gross_pay')
          .gte('week_of', earliestDate)
          .range(from, to)
      ),
      fetchAllRows<ActualRow>((from, to) =>
        supabase
          .from('team_member_week_actuals')
          .select('week_of,member_name,department,location,actual_hours,actual_orders')
          .gte('week_of', actualsStart)
          .range(from, to)
      ),
      supabase
        .from('schedule_settings')
        .select('location,key,value')
        .in('key', HISTORICALS_ROSTER_KEYS),
      // Only ever consumed by the Monthly series below — fetched here
      // alongside everything else so it's available for that block.
      fetchAllRows<BonusRow>((from, to) =>
        supabase
          .from('monthly_bonus')
          .select('location,department,bonus_month,gross_pay')
          .gte('bonus_month', earliestDate)
          .range(from, to)
      ),
      // Pre-dashboard history from the Ops Google Sheet — weekly/monthly/
      // quarterly series only, see SheetBackfill. Optional history: if the
      // table isn't there (migration not applied yet) KPIs still load,
      // just without the backfill.
      fetchAllRows<SheetBackfillRow>((from, to) =>
        supabase
          .from('cpo_sheet_backfill')
          // '*' rather than naming is_estimate, so the backfill still loads
          // if the cpo_estimate_backfill migration hasn't run yet.
          .select('*')
          .gte('week_of', earliestDate)
          .range(from, to)
      ).catch(e => {
        console.warn('cpo_sheet_backfill unavailable, skipping sheet backfill:', e);
        return [] as SheetBackfillRow[];
      }),
      fetchAllRows<RatioSheetBackfillRow>((from, to) =>
        supabase
          .from('ratio_sheet_backfill')
          .select('week_of,location,department,ratio_hours,ratio_production')
          .gte('week_of', earliestDate)
          .range(from, to)
      ).catch(e => {
        console.warn('ratio_sheet_backfill unavailable, skipping ratio sheet backfill:', e);
        return [] as RatioSheetBackfillRow[];
      }),
      // Roster goal inputs week by week (see rosterHistory.ts). If the
      // migration hasn't run yet, past weeks fall back to the live roster.
      fetchAllRows<RosterHistoryRow>((from, to) =>
        supabase
          .from('roster_member_history')
          .select('location,roster_key,member_id,effective_week,name,ratio,role,is_manager,pay_type,hourly_rate,annual_salary,removed,source')
          .order('id')
          .range(from, to)
      ).catch(e => {
        console.warn('roster_member_history unavailable, using the live roster for past weeks:', e);
        return [] as RosterHistoryRow[];
      }),
    ]);

    if (rosterRes.error)  throw rosterRes.error;

    const rosterHistory = indexRosterHistory(rosterHistoryRows);
    const isManager = buildManagerLookup(rosterRes.data ?? [], rosterHistory);

    // All KPIs counts exactly the production/hours Historicals shows — see
    // src/lib/historicalsRows.ts for the rule (shared with Scorecards).
    const confirmedActualRows = filterToHistoricalsRows(actualRows, rosterRes.data ?? []);

    // Raw (unfiltered) labor + actuals, so a week the dashboard tracked at
    // all — even one Historicals filters down — never falls back to the sheet.
    const realWeekKeys = new Set<string>();
    for (const r of laborRows)  realWeekKeys.add(`${r.location}|${r.week_of}`);
    for (const r of actualRows) if (r.week_of >= earliestDate) realWeekKeys.add(`${r.location}|${r.week_of}`);
    const sheet: SheetBackfill = { rows: sheetRows, ratioRows: ratioSheetRows, realWeekKeys };
    const dashboardStart = [...realWeekKeys].map(k => k.split('|')[1]).sort()[0] ?? null;

    const results: WindowResult[] = [];

    // MTD/QTD/YTD count finished weeks only (Mon–Sun, through last Sunday),
    // the same weeks the weekly series shows. The week in progress has no
    // production yet (actuals sync Monday for the week before) and no hourly
    // payroll, but salaried managers would still be charged for it — which
    // made a department's MTD CPO read far above its finished weeks.
    const lastFullWeekEnd = getSundayOf(isoDate(new Date(new Date(getMondayOf(today) + 'T12:00:00').getTime() - 7 * 24 * 60 * 60 * 1000)));

    // ── MTD ───────────────────────────────────────────────────────────────────
    if (requested.includes('mtd')) {
      const mtdStart = `${businessMonthKey}-01`;
      results.push(buildWindowResult(`${monthLabel(mtdStart.slice(0, 7))} MTD`, mtdStart, lastFullWeekEnd, laborRows, confirmedActualRows, isManager));
    }

    // ── QTD ───────────────────────────────────────────────────────────────────
    if (requested.includes('qtd')) {
      const qtdStart = isoDate(getQuarterStart(now));
      results.push(buildWindowResult(`${getQuarterLabel(now)} QTD`, qtdStart, lastFullWeekEnd, laborRows, confirmedActualRows, isManager));
    }

    // ── YTD ───────────────────────────────────────────────────────────────────
    if (requested.includes('ytd')) {
      results.push(buildWindowResult(`${now.getFullYear()} YTD`, `${now.getFullYear()}-01-01`, lastFullWeekEnd, laborRows, confirmedActualRows, isManager));
    }

    // ── Schedule projection context — needed by the weekly/monthly/quarterly
    // series' `planned` comparison (schedule_settings never prunes past
    // weeks — see designHours' "past weeks kept as historical record") and
    // by est-current/est-next's Estimate/Expected/Goal. Fetched once,
    // shared by both. ────────────────────────────────────────────────────────
    let plannedCtx: PlannedCtx | undefined;
    const needsSchedule = requested.some(w =>
      w.startsWith('weekly-') || w.startsWith('monthly-') || w.startsWith('quarterly-') ||
      w === 'est-current' || w === 'est-next');

    if (needsSchedule) {
      const { data: settingsData, error: settingsError } = await supabase
        .from('schedule_settings')
        .select('location,key,value');
      if (settingsError) throw settingsError;
      const liveSettings: ScheduleSettingRow[] = settingsData ?? [];

      const paidHolidays = (liveSettings.find(r => r.location === 'Global' && r.key === 'paidHolidays')?.value as string[]) ?? [];

      // A manager can legitimately be scheduled to flex-help another
      // department without that making it the department they manage —
      // their pay should only ever land in the one department Rippling
      // actually has them under. Without this, a manager placed on a
      // second roster (helping out, or a stale sync fallback carrying
      // their real title onto a roster row for a department they have no
      // real record in) gets their full pay counted there too, double-
      // counting a single salary/rate across two departments' CPO.
      const { data: managerEmpRows } = await supabase
        .from('rippling_employees')
        .select('full_name,location,department,title')
        .eq('active', true);
      // name|location -> the department(s) Rippling actually has them under
      // with a manager title. Absence of a person from this map means "no
      // Rippling info either way" — cost still counts wherever the roster
      // says (avoids under-counting a manager not yet uploaded); presence
      // means we know their real department(s), so cost is skipped anywhere
      // else they're flagged isManager on a roster.
      const managerHomeDept = buildManagerHomeDept(managerEmpRows ?? []);

      plannedCtx = { settings: liveSettings, paidHolidays, managerHomeDept, actualRows: confirmedActualRows, isManager, rosterHistory };
    }

    // ── Weekly series ─────────────────────────────────────────────────────────
    const weeklySeries = requested.find(w => w.startsWith('weekly-'));
    if (weeklySeries) {
      const n = parseInt(weeklySeries.split('-')[1]) || 12;
      const thisMonday = getMondayOf(today);
      for (let i = n; i >= 1; i--) {
        const d = new Date(thisMonday + 'T12:00:00');
        d.setDate(d.getDate() - i * 7);
        const monday = isoDate(d);
        const sunday = getSundayOf(monday);
        results.push(buildWindowResult(weekLabel(monday), monday, sunday, laborRows, confirmedActualRows, isManager, undefined, plannedCtx, sheet));
      }
    }

    // ── Monthly series ────────────────────────────────────────────────────────
    const monthlySeries = requested.find(w => w.startsWith('monthly-'));
    if (monthlySeries) {
      // location -> monthKey ("YYYY-MM") -> dept -> $. Unmatched employees
      // (null location/department at upload time) are excluded here — see
      // monthly-bonus-upload's `unmatched` response field for reconciliation.
      const bonusByLocDeptMonth: Record<string, Record<string, Record<string, number>>> = {};
      for (const row of bonusRows) {
        if (!row.location || !row.department) continue;
        const monthKey = row.bonus_month.slice(0, 7);
        const dept     = normDept(row.department);
        bonusByLocDeptMonth[row.location] ??= {};
        bonusByLocDeptMonth[row.location][monthKey] ??= {};
        bonusByLocDeptMonth[row.location][monthKey][dept] =
          (bonusByLocDeptMonth[row.location][monthKey][dept] ?? 0) + row.gross_pay;
      }

      const n = parseInt(monthlySeries.split('-')[1]) || 12;
      for (let i = n; i >= 1; i--) {
        const first = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const last  = new Date(now.getFullYear(), now.getMonth() - i + 1, 0);
        const key   = isoDate(first).slice(0, 7);
        const bonusForMonth = {
          Utah:    bonusByLocDeptMonth['Utah']?.[key],
          Georgia: bonusByLocDeptMonth['Georgia']?.[key],
        };
        results.push(buildWindowResult(monthLabel(key), isoDate(first), isoDate(last), laborRows, confirmedActualRows, isManager, bonusForMonth, plannedCtx, sheet));
      }
    }

    // ── Quarterly series ──────────────────────────────────────────────────────
    const quarterlySeries = requested.find(w => w.startsWith('quarterly-'));
    if (quarterlySeries) {
      const n = parseInt(quarterlySeries.split('-')[1]) || 4;
      for (let i = n; i >= 1; i--) {
        const qDate  = new Date(now.getFullYear(), now.getMonth() - i * 3, 1);
        const qStart = getQuarterStart(qDate);
        const qEnd   = new Date(qStart.getFullYear(), qStart.getMonth() + 3, 0);
        results.push(buildWindowResult(getQuarterLabel(qStart), isoDate(qStart), isoDate(qEnd), laborRows, confirmedActualRows, isManager, undefined, plannedCtx, sheet));
      }
    }

    // ── Estimated projections ─────────────────────────────────────────────────
    let estimated: { current?: EstimatedMonthResult; next?: EstimatedMonthResult } | null = null;

    if (plannedCtx && (requested.includes('est-current') || requested.includes('est-next'))) {
      const { settings: liveSettings, paidHolidays, managerHomeDept } = plannedCtx;

      // G&A has no schedule/roster to project from — use a trailing 3-month
      // actual average instead. Same window applies to both current and next
      // month estimates (there's no actual G&A data for either to draw on).
      const utahGa    = averageGaCostForMonths(laborRows, 'Utah',    businessMonthDate);
      const georgiaGa = averageGaCostForMonths(laborRows, 'Georgia', businessMonthDate);
      const gaSourceMonths = utahGa.monthKeys.map(monthLabel);

      estimated = {};
      // Check time per bouquet as of this week (the last 4 completed weeks),
      // for Preservation's planned ratio — see checksPerUnitBefore.
      const estMonday = getMondayOf(today);
      const estChecks = { utah: checksPerUnitBefore(plannedCtx, 'Utah', estMonday), georgia: checksPerUnitBefore(plannedCtx, 'Georgia', estMonday) };

      if (requested.includes('est-current')) {
        const currentMonthKey = `${businessMonthKey}-01`;

        // Try month-end snapshot first (locked, immutable)
        const { data: snapData } = await supabase
          .from('monthly_schedule_snapshots')
          .select('location,settings_json')
          .eq('snapshot_month', currentMonthKey);

        const snapSettings: ScheduleSettingRow[] = (snapData ?? []).flatMap(snap =>
          Object.entries(snap.settings_json as Record<string, unknown>).map(([key, value]) => ({
            location: snap.location as string,
            key,
            value,
          }))
        );

        const useSettings     = snapSettings.length > 0 ? snapSettings : liveSettings;
        const isSnapshot      = snapSettings.length > 0;

        estimated.current = {
          label:      `Est. ${monthLabel(currentMonthKey.slice(0, 7))}`,
          monthStart: currentMonthKey,
          isSnapshot,
          gaSourceMonths,
          estimate: buildRatioVariant(useSettings, currentMonthKey, utahGa.avg, georgiaGa.avg, paidHolidays, 'estimate', managerHomeDept, estChecks),
          expected: buildRatioVariant(useSettings, currentMonthKey, utahGa.avg, georgiaGa.avg, paidHolidays, 'expected', managerHomeDept, estChecks),
          goal:     buildRatioVariant(useSettings, currentMonthKey, utahGa.avg, georgiaGa.avg, paidHolidays, 'goal', managerHomeDept, estChecks),
        };
      }

      if (requested.includes('est-next')) {
        // businessMonthNum is the 1-indexed current month, which is also
        // next month's 0-indexed Date value — no +1 needed here.
        const nextMonthDate = new Date(businessYear, businessMonthNum, 1);
        const nextMonthKey  = isoDate(nextMonthDate);

        estimated.next = {
          label:      `Est. ${monthLabel(nextMonthKey.slice(0, 7))}`,
          monthStart: nextMonthKey,
          isSnapshot: false,
          gaSourceMonths,
          estimate: buildRatioVariant(liveSettings, nextMonthKey, utahGa.avg, georgiaGa.avg, paidHolidays, 'estimate', managerHomeDept, estChecks),
          expected: buildRatioVariant(liveSettings, nextMonthKey, utahGa.avg, georgiaGa.avg, paidHolidays, 'expected', managerHomeDept, estChecks),
          goal:     buildRatioVariant(liveSettings, nextMonthKey, utahGa.avg, georgiaGa.avg, paidHolidays, 'goal', managerHomeDept, estChecks),
        };
      }
    }

    stripPtoForViewer(results, ptoVisibleLocations);
    return NextResponse.json({
      ok:        true,
      windows:   results,
      estimated,
      // Where the sheet backfill hands off to dashboard-tracked data, for the
      // "backfilled from Google Sheets" marker on the historical tables.
      sheetBackfill: { dashboardStart },
      meta: { generatedAt: new Date().toISOString(), windowCount: results.length },
    }, { headers: { 'Cache-Control': 'no-store, must-revalidate' } });

  } catch (e) {
    console.error('KPI route error:', e);
    // Supabase/Postgrest errors are plain {message,details,hint,code}
    // objects, not real Error instances — String(e) on one of those gives
    // the useless "[object Object]" (no custom toString), which the client
    // then wraps again into "Error: [object Object]". Pull the real message
    // off whichever shape actually threw.
    const message =
      e instanceof Error ? e.message :
      typeof (e as { message?: unknown })?.message === 'string' ? (e as { message: string }).message :
      String(e);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

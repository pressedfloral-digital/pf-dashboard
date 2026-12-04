'use client';
import ResinPage, { DEFAULT_RESIN_ROSTER, type ResinMember } from './ResinPage';
import BloomStockPage from './BloomStockPage';
import { DEFAULT_BLOOM_STOCK_ROSTER, type BloomStockMember } from '@/lib/bloomStock';
import { RipplingUpload } from './RipplingUpload';
import { EmployeeAutocomplete } from './EmployeeAutocomplete';
import type { RipplingEmployee } from './EmployeeAutocomplete';

import { Fragment, useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { HistoricalsSection } from './HistoricalsSection';
import { DisapprovalRateSection } from './DisapprovalRateSection';
import { DeptKpiBars } from './DeptKpiBars';
import { useKpiMetrics } from '@/hooks/useKpiMetrics';
import { useScheduleSettings, usePaidHolidays } from './useScheduleSettings';
import { getMondayDate, isoMonday, isoMondayFromDate, getWeekLabel, getMonthKey, getISOWeekNumber } from '@/lib/weekDates';
import { publishedDesignMonday } from '@/lib/publishedBloomUpdate';
import { InputModeToggle, round2, hoursFromOutput, type InputMode } from './InputModeToggle';
import { applyWrites, type BatchWrite } from '@/lib/batchGoals';
import { distributeHours, resolveDayHours, resolveWeekHours, resolveWeekHoursBoth, isWithinEmployment, applyTimeOff, hoursOffOn, baseDailyArray, WEEKDAY_LABELS, type DailyHoursMap, type ScheduleRule } from '@/lib/scheduleResolution';
import { BloomUpdateModal, BloomHistoryModal, type BloomUpdateRow } from './BloomUpdateModal';
import { EmploymentDatesEditor } from './EmploymentDatesEditor';
import { TimeOffCalendar, toTimeOffMember, type TimeOffPatch } from './TimeOffCalendar';
import { AddTimeOffButton } from './AddTimeOff';
import { MemberTierBadges, useIsFlexing } from './MemberTierBadge';
import { AddUnavailabilityButton, AvailabilityChips, ScheduledTimeBox, isUnavailableAllDay, useShowAvailability, standardHoursOn, dayAvailability, type UnavailabilityEntry } from './Unavailability';
import { GridViewMenu, useGridView, HIDE_WEEKEND } from './GridView';
import { ArchiveButton, ArchivedMembers, PersonCell, DayHead, InlineNumber, ShiftBlock, OffBlock, SHIFT_TONE, SHIFT_LABEL, useDraggableOrder, useRowDrag, type ShiftTone, HoursGoalLines, useCellSelection, SelectOverlay, BatchGoalButton, BatchGoalBar, type SelectedCell, type BatchContext } from './ScheduleBlocks';
import { useVisibleManagerCPO } from '@/hooks/useVisibleManagerCPO';
import {
  addDays, UTAH_HISTORICAL_INTAKE, GEORGIA_HISTORICAL_INTAKE,
  computeActualIntakeByWeek, computeCombinedIntakeByWeek, computeRollingMultiplier,
  projectLocationIntake, estimateLocationBouquets, type IntakeProjectionInputs,
  type TeamActualRow,
} from '@/lib/intakeHistory';
import { useGrowthSettings } from '@/hooks/useGrowthSettings';
import { useDistributionEstimate } from '@/hooks/useDistributionEstimate';
import { useProductionAssignmentCounts } from '@/hooks/useProductionAssignmentCounts';
import { ProductionActual, ProductionActualsStatus, actualGoalTone, sumActuals } from './ProductionActual';
import { isNonProductionStaff } from '@/lib/nonProductionStaff';
import { ratioFromActuals, syncRosterRatios, type RatioActualRow } from '@/lib/rosterRatio';
import { HelpTip } from './HelpTip';
import { WeekCell, WeekHead } from './WeekCell';
import { ReadOnlyGate } from './PermissionGate';
import { PreservationFlowTab, TurnaroundDots, type PresFlowWeek } from './PreservationFlowTab';
import { DEFAULT_FLOW_DAY_PCTS, simulateFlowWeek, splitArrivals, type FlowDayInput } from '@/lib/preservationFlow';

// ─── Types ─────────────────────────────────────────────────────────────────────

type PayType = 'hourly' | 'salary';

interface Designer {
  id:           string;
  name:         string;
  ratio:        number;
  payType:      PayType;
  hourlyRate:   number;
  annualSalary: number;
  isManager?:   boolean;
  role?:        'specialist' | 'senior' | 'master';
}

interface WeekSchedule {
  [designerId: string]: number;
}

// ─── Constants ─────────────────────────────────────────────────────────────────

const WEEKS              = 52;
const LIVE_COUNTS_REFRESH_MS = 5 * 60 * 1000;
const WINDOW             = 8;
const PRESERVATION_WEEKS = 8;
// Ratio assumed for a hypothetical new hire on the Queue & Turnaround planner —
// a specialist pace, not the team's blended average, since a new hire isn't
// presumed to start at whatever mix of senior/junior ratios happens to be
// scheduled that week.
const NEW_HIRE_RATIO = 2.0;
// Orders shouldn't sit in Fulfillment longer than this once they leave Design.
const FF_TARGET_WEEKS = 2;
// Pace assumed for a hypothetical new fulfillment hire on the Queue &
// Turnaround planner — a fast specialist (see the 0.35–0.5 h/order
// performers on the real rosters), not the team's blended average, for the
// same reason as NEW_HIRE_RATIO above.
const FF_NEW_HIRE_RATIO = 0.5;
const PRES_NEW_HIRE_RATIO = 0.6;
// Overstaffed threshold for the Preservation staffing check — capacity more
// than this far above the week's own estimate reads as overstaffed rather
// than "correctly staffed". Below 0 (capacity short of the estimate) always
// reads as understaffed, no tolerance band — the whole point is that
// everything received in a week should get preserved that same week.
const PRES_OVERSTAFF_PCT = 0.10;
// Same idea for Fulfillment: scheduled capacity more than this share above the
// orders actually available to ship that week (backlog carried in + what
// Design hands over) reads as overstaffed. The turnaround columns can't show
// this on their own — they bottom out at "~0 wks" once the queue is empty.
const FF_OVERSTAFF_PCT = 0.10;

// ─── Historical Utah intake (actual received by week) ─────────────────────────
// Calibration for the designed-to-date anchor: frames designed before design-historicals
// coverage began (Dec 29, 2025). Can be negative — it also absorbs frames-vs-bouquet unit
// differences. Utah calibrated Jun 10, 2026 so the queue front = Mar 16 intake week.
// Georgia recalibrated Aug 10, 2026 (design team confirmed front = May 18 intake
// week; the Aug 4 calibration to May 4 was based on a bad update and drifted
// ~2 weeks behind reality).
// Shifted twice on 2026-08-13 as UTAH_HISTORICAL_INTAKE/GEORGIA_HISTORICAL_INTAKE
// gained weeks of newly-supplied intake data ahead of what was previously the
// earliest tracked week — since the FIFO trim below always consumes oldest-first,
// new front-loaded volume would otherwise eat into this same fixed budget before
// reaching the real queue front, pushing it back into cohorts that were already
// fully designed. Each shift is exactly the added weeks' total (verified against
// real Supabase actuals data to land on the identical intake week — May 18
// Georgia, May 25 Utah — both before and after each historical-data update):
// first pass +1111.5 (Utah) / +871 (Georgia) when the array grew back to
// 2025-07-28; second pass +1791 (Utah) / +1624 (Georgia) when it grew back to
// 2025-04-21.
// Recalibrated Aug 17, 2026 (design team confirmed both locations now working
// the May 25 intake week — Utah has 10 orders left in it, Georgia has 42):
// solved directly against live Supabase actuals for the baseline that leaves
// exactly that many remaining in the May 25 cohort. Utah +20, Georgia +96.
// Utah recalibrated Oct 5, 2026 (design team confirmed working 7/1 orders, i.e.
// mid Jun 29 intake week; ~110 of its 155 assumed left): −191. Logged design
// output had run ~25–30/wk ahead of real FIFO progress since Aug 17, pushing
// the modeled front to Jul 13. Superseded per-location by the
// designQueueFront schedule setting whenever one is set from the Queue tab.
const DESIGNED_BASELINE: Record<'Utah' | 'Georgia', number> = { Utah: 2095.5, Georgia: 2642 };

// Same idea as DESIGNED_BASELINE, one stage downstream: an offset added to
// actual logged Fulfillment output so the cumulative total lands on the
// real front of the Fulfillment queue. Calibrated Aug 12, 2026 against the
// team's own read of where they are: Utah working through orders received
// 4/28–5/24, Georgia working through 4/8–4/29.
// Shifted by the same deltas as DESIGNED_BASELINE above, both passes, for the
// same reason — designedCohorts (this stage's own input) grows by the identical
// newly-added front volume, one stage downstream.
const FULFILLED_BASELINE: Record<'Utah' | 'Georgia', number> = { Utah: 1820.5, Georgia: 1893 };

// ─── Default designers ────────────────────────────────────────────────────────

const DEFAULT_UTAH_DESIGNERS: Designer[] = [
  { id: 'ut-mgr', name: 'Jennika Merrill',  ratio: 1.4, payType: 'salary', hourlyRate: 0, annualSalary: 0, isManager: true, role: 'master' as const },
  { id: 'ut-1',   name: 'Deanna Haug',   ratio: 1.6, payType: 'hourly', hourlyRate: 0, annualSalary: 0, role: 'senior' as const },
  { id: 'ut-3',   name: 'Kathryn Sonntag',     ratio: 1.4, payType: 'hourly', hourlyRate: 0, annualSalary: 0, role: 'senior' as const },
  { id: 'ut-4',   name: 'Mia Legas Boots',        ratio: 1.2, payType: 'hourly', hourlyRate: 0, annualSalary: 0, role: 'senior' as const },
  { id: 'ut-5',   name: 'Sloane James',     ratio: 1.2, payType: 'hourly', hourlyRate: 0, annualSalary: 0, role: 'senior' as const },
  { id: 'ut-6',   name: 'Audrey Windsor',     ratio: 2.0, payType: 'hourly', hourlyRate: 0, annualSalary: 0, role: 'specialist' as const },
  { id: 'ut-7',   name: 'Chloe Jensen',    ratio: 1.6, payType: 'hourly', hourlyRate: 0, annualSalary: 0, role: 'specialist' as const },
];

const DEFAULT_GEORGIA_DESIGNERS: Designer[] = [
  { id: 'ga-1', name: 'Katherine Piper', ratio: 1.6, payType: 'hourly', hourlyRate: 22.50, annualSalary: 0, isManager: true, role: 'master' as const },
  { id: 'ga-2', name: 'Allanna Harlan',  ratio: 1.6, payType: 'hourly', hourlyRate: 0, annualSalary: 0, role: 'senior' as const },
  { id: 'ga-3', name: 'Erin Webb',       ratio: 2.3, payType: 'hourly', hourlyRate: 0, annualSalary: 0, role: 'senior' as const },
  { id: 'ga-4', name: 'Rachel Tucker',   ratio: 2.0, payType: 'hourly', hourlyRate: 0, annualSalary: 0, role: 'specialist' as const },
  { id: 'ga-5', name: 'Celt Stewart',    ratio: 2.0, payType: 'hourly', hourlyRate: 19.50, annualSalary: 0, isManager: true, role: 'master' as const },
];

function buildDefaultUtahSchedule(): WeekSchedule[] {
  return Array.from({ length: WEEKS }, (_, w) => ({
    'ut-mgr': 15,
    'ut-1':   28,
    'ut-2':   15,
    'ut-3':   20,
    'ut-4':   16,
    'ut-5':   w <= 12 ? 20 : 0,
    'ut-6':   w <= 4  ? 10 : 0,
    'ut-7':   0,
  }));
}

function buildDefaultGeorgiaSchedule(): WeekSchedule[] {
  return Array.from({ length: WEEKS }, () => ({
    'ga-1': 0, 'ga-2': 0, 'ga-3': 0, 'ga-4': 0, 'ga-5': 0,
  }));
}

// ─── Helpers ───────────────────────────────────────────────────────────────────

function fmt$(n: number): string {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
}

// "+3f ahead" / "2f behind" for an actual against its goal so far, coloured
// the same way as ProductionActual's goal tone.
function AheadBehind({ actual, goal, unit }: { actual: number | null; goal: number | null; unit: string }) {
  if (actual === null || goal === null || (goal <= 0 && actual <= 0)) return null;
  const diff = Math.round(actual - goal);
  const tone = actualGoalTone(actual, goal) ?? 'text-slate-500';
  return (
    <div className={`text-[10px] font-semibold tabular-nums ${tone}`} title={`${actual}${unit} actual vs ${Math.round(goal * 100) / 100}${unit} planned through today`}>
      {diff > 0 ? `+${diff}${unit} ahead` : diff < 0 ? `${-diff}${unit} behind` : 'on goal'}
    </div>
  );
}

// Local-date ISO for today — days after it have no actuals yet, so they stay
// uncoloured and don't count toward week-to-date ahead/behind.
// Hours shown to the nearest ½h for readability only — every calculation and
// edit still uses the exact value.
const halfHour = (h: number) => Math.round(h * 2) / 2;

function localTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

// Planned output for the days that have started — what week-to-date actuals
// are judged against. null when the week hasn't started.
function plannedThroughToday(days: { iso: string }[], todayIso: string, perDay: (di: number) => number): number | null {
  if (days.length === 0 || days[0].iso > todayIso) return null;
  return days.reduce((s, day, di) => s + (day.iso <= todayIso ? perDay(di) : 0), 0);
}

// CPO row under a This Week grid's Actual total: planned (team labor cost ÷
// planned output) and actual (÷ actual MT output) per day; the week cell
// averages the days that have one.
function PlannedActualCpoRow({ days, dayCost, plannedOutput, actualOutput, dayCellClass }: {
  days:          { iso: string }[];
  dayCost:       (di: number) => number;
  plannedOutput: (di: number) => number;
  actualOutput:  (di: number) => number | null;
  dayCellClass?: (di: number) => string;
}) {
  const avg = (vals: (number | null)[]) => {
    const v = vals.filter((c): c is number => c !== null);
    return v.length > 0 ? v.reduce((sum, c) => sum + c, 0) / v.length : null;
  };
  const plannedCPOs = days.map((_, di) => {
    const out = Math.round(plannedOutput(di) * 100) / 100; const cost = dayCost(di);
    return out > 0 && cost > 0 ? cost / out : null;
  });
  const actualCPOs = days.map((_, di) => {
    const actual = actualOutput(di); const cost = dayCost(di);
    return actual && actual > 0 && cost > 0 ? cost / actual : null;
  });
  const avgPlanned = avg(plannedCPOs);
  const avgActual  = avg(actualCPOs);
  return (
    <tr className="border-t border-slate-200 bg-white">
      <td className="sticky left-0 bg-white px-4 py-2 text-xs font-semibold text-slate-600">
        <div>CPO</div>
        <div className="text-[9px] font-normal text-slate-400">planned · actual</div>
      </td>
      {days.map((day, di) => (
        <td key={day.iso} className={`px-2 py-2 text-center ${dayCellClass?.(di) ?? ''}`}>
          {plannedCPOs[di] !== null
            ? <div className="font-semibold text-amber-700">{fmt$(plannedCPOs[di]!)}</div>
            : <div className="text-slate-300">—</div>}
          {actualCPOs[di] !== null && <div className="text-[10px] text-sky-700">actual {fmt$(actualCPOs[di]!)}</div>}
        </td>
      ))}
      <td className="px-3 py-2 text-center whitespace-nowrap">
        {avgPlanned !== null
          ? <div className="font-semibold text-amber-700">{fmt$(avgPlanned)}</div>
          : <div className="text-slate-300">—</div>}
        {avgActual !== null && <div className="text-[10px] text-sky-700">actual {fmt$(avgActual)}</div>}
        <div className="text-[10px] text-slate-400">day avg</div>
      </td>
    </tr>
  );
}

function fmtDate(iso: string): string {
  return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// "Dec 29" — compact form for projected completion dates in table cells.
function fmtShortDate(iso: string): string {
  return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// Returns the past N week Monday ISO dates (most recent first)
function pastWeeks(n: number): string[] {
  return Array.from({ length: n }, (_, i) => isoMonday(-(i + 1)));
}

// Preservation staffing check: how does a week's scheduled capacity compare
// to that same week's own estimated bouquet volume? No backlog concept —
// every week is judged only against itself.
function preservationStaffingStatus(capacity: number, demand: number) {
  const diff = capacity - demand;
  if (demand <= 0) {
    return { label: 'no bouquets expected', text: 'text-slate-500', bg: 'bg-slate-50', border: 'border-slate-200' };
  }
  if (diff < 0) {
    return { label: `${Math.round(-diff)} short — understaffed`, text: 'text-red-700', bg: 'bg-red-50', border: 'border-red-200' };
  }
  if (diff / demand > PRES_OVERSTAFF_PCT) {
    return { label: `+${Math.round(diff)} over — overstaffed`, text: 'text-amber-700', bg: 'bg-amber-50', border: 'border-amber-200' };
  }
  return { label: 'correctly staffed', text: 'text-green-700', bg: 'bg-green-50', border: 'border-green-200' };
}

// Fulfillment staffing walk: week by week, orders available to fulfill
// (carried-over backlog + that week's Design output) against scheduled
// capacity. Whatever capacity has no order to work on is idle — the
// overstaffing the turnaround columns hide behind "~0 wks". Uses the same
// queue recurrence as simulateDesignTurnaroundsUnclamped (week 0 works the
// starting backlog, Design output joins from week 1), so a row reading
// "~0 wks" there is exactly a week with spare capacity here.
interface FfStaffingWeek {
  available: number;   // orders that could be fulfilled this week
  capacity:  number;   // orders the scheduled hours can fulfill
  hours:     number;   // scheduled production hours
  idleOrders: number;  // capacity with nothing to work on
  idleHours:  number;  // idleOrders converted back to hours at this week's pace
  carryOut:  number;   // backlog left at the end of the week
}

function simulateFfStaffing(startQueue: number, arrivingByWeek: number[], capacityByWeek: number[], hoursByWeek: number[]): FfStaffingWeek[] {
  let carry = Math.max(0, startQueue);
  return capacityByWeek.map((capacity, w) => {
    const available = carry + (w === 0 ? 0 : (arrivingByWeek[w] ?? 0));
    const processed = Math.min(available, capacity);
    const idleOrders = Math.max(0, capacity - available);
    const hours = hoursByWeek[w] ?? 0;
    const idleHours = capacity > 0 ? idleOrders * (hours / capacity) : 0;
    carry = available - processed;
    return { available, capacity, hours, idleOrders, idleHours, carryOut: carry };
  });
}

function ffStaffingStatus(week: FfStaffingWeek) {
  const { available, capacity, idleOrders, idleHours, carryOut } = week;
  if (capacity <= 0) {
    return { kind: 'none' as const, label: 'no hours scheduled', short: 'no hours', text: 'text-slate-500', bg: 'bg-slate-50', border: 'border-slate-200' };
  }
  if (carryOut > 0.5) {
    return { kind: 'under' as const, label: `${Math.round(carryOut)} orders carry over — understaffed`, short: `${Math.round(carryOut)} carry over`, text: 'text-red-700', bg: 'bg-red-50', border: 'border-red-200' };
  }
  if (available <= 0 || idleOrders / capacity > FF_OVERSTAFF_PCT) {
    return { kind: 'over' as const, label: `~${Math.round(idleHours)}h idle (${Math.round(idleOrders)} orders of spare capacity) — overstaffed`, short: `~${Math.round(idleHours)}h idle`, text: 'text-amber-700', bg: 'bg-amber-50', border: 'border-amber-200' };
  }
  return { kind: 'ok' as const, label: 'correctly staffed', short: 'on target', text: 'text-green-700', bg: 'bg-green-50', border: 'border-green-200' };
}

// Pure FIFO simulation: given a starting designable queue, a per-week inflow of
// cohorts graduating out of preservation, and a per-week design capacity (frames),
// returns for each week w the total weeks (received → frame completed) for a bouquet
// received in week w — or null if the queue never clears within the horizon.
// Shared by the live turnaround projection and the capacity-goal solver below so
// both always agree on how capacity translates into turnaround.
function simulateDesignTurnarounds(startQueue: number, graduatingByWeek: number[], frameCapacityByWeek: number[]): (number | null)[] {
  const weeks = frameCapacityByWeek.length;
  // Simulate well past the tracked capacity/arrivals arrays — otherwise a
  // cohort whose own FIFO position sits deep in a large backlog structurally
  // can't ever clear (there's no array left to drain it with) and reads as
  // "never clears," even under a hiring scenario aggressive enough to
  // actually clear it a few months past week 51. Extrapolated weeks assume
  // capacity and arrivals hold steady at the last tracked week's level —
  // for capacity that correctly keeps assuming a hypothetical hire stays on
  // once they've started, since hireHoursByWeek carries forward into the
  // final tracked week already.
  const horizon = weeks * 2;
  const capacityAt   = (w: number) => w < weeks ? frameCapacityByWeek[w] : (frameCapacityByWeek[weeks - 1] ?? 0);
  const graduatingAt = (w: number) => w < weeks ? (graduatingByWeek[w] ?? 0) : (graduatingByWeek[weeks - 1] ?? 0);
  const queueAtStart: number[] = [startQueue];
  for (let w = 0; w < horizon - 1; w++) {
    const afterDrain    = Math.max(0, queueAtStart[w] - capacityAt(w));
    const afterGraduate = afterDrain + graduatingAt(w + 1);
    queueAtStart.push(afterGraduate);
  }
  return Array.from({ length: weeks }, (_, w) => {
    const graduateWeek = w + PRESERVATION_WEEKS;
    if (graduateWeek >= horizon) return null;
    // queueAtStart[graduateWeek] already includes this cohort — it was added
    // in by the recurrence above (queueAtStart[t] = afterDrain + graduatingByWeek[t]).
    // Adding graduatingByWeek[w] on top double-counted the cohort using an
    // unrelated week's number besides (w is PRESERVATION_WEEKS earlier than
    // graduateWeek, not this cohort's own size), inflating every row's
    // turnaround — worse the further out the row.
    let remaining = queueAtStart[graduateWeek];
    for (let fw = graduateWeek; fw < horizon; fw++) {
      remaining -= capacityAt(fw);
      if (remaining <= 0) return fw - w;
    }
    return null;
  });
}

// Same simulation, but treats each cohort as competing for capacity starting
// in its own intake week instead of PRESERVATION_WEEKS later — i.e. pretends
// there's no mandatory drying wait. Never used to decide anything real (a
// bouquet genuinely can't be designed before it finishes drying, so the real
// turnaround can never read below PRESERVATION_WEEKS) — purely a "how
// overstaffed are we" gauge for weeks that have already hit that floor,
// where the real number would otherwise just repeat PRESERVATION_WEEKS with
// no sense of degree.
function simulateDesignTurnaroundsUnclamped(startQueue: number, graduatingByWeek: number[], frameCapacityByWeek: number[]): (number | null)[] {
  const weeks = frameCapacityByWeek.length;
  // Same extended-horizon reasoning as simulateDesignTurnarounds above — see
  // its comment for why this doesn't just stop at the array's edge.
  const horizon = weeks * 2;
  const capacityAt   = (w: number) => w < weeks ? frameCapacityByWeek[w] : (frameCapacityByWeek[weeks - 1] ?? 0);
  const graduatingAt = (w: number) => w < weeks ? (graduatingByWeek[w] ?? 0) : (graduatingByWeek[weeks - 1] ?? 0);
  const queueAtStart: number[] = [startQueue];
  for (let w = 0; w < horizon - 1; w++) {
    const afterDrain    = Math.max(0, queueAtStart[w] - capacityAt(w));
    const afterGraduate = afterDrain + graduatingAt(w + 1);
    queueAtStart.push(afterGraduate);
  }
  return Array.from({ length: weeks }, (_, w) => {
    // queueAtStart[w] already includes this week's own graduating cohort for
    // every w >= 1 (added in by the recurrence above) — only queueAtStart[0]
    // is the raw startQueue with week 0's cohort not yet folded in. Adding
    // graduatingByWeek[w] unconditionally double-counted the cohort for
    // every week after the first, inflating the "how overstaffed" read the
    // same way the clamped version's turnaround was inflated.
    let remaining = queueAtStart[w] + (w === 0 ? graduatingAt(0) : 0);
    for (let fw = w; fw < horizon; fw++) {
      remaining -= capacityAt(fw);
      if (remaining <= 0) return fw - w;
    }
    return null;
  });
}

// ─── StandardScheduleRows ──────────────────────────────────────────────────────
// A roster member's fixed weekly schedule (and, for managers, their total
// schedule), typed in hours or in frames. Always stored as hours: frames are
// converted through the person's ratio (hours per frame).
function StandardScheduleRows({ id, ratio, isManager, template, totalTemplate, mode, onTemplateChange, onTotalTemplateChange, onResetToTemplate, indentClass = 'pl-1' }: {
  id: string;
  ratio: number;
  isManager?: boolean;
  template?: number[];
  totalTemplate?: number[];
  mode: InputMode;
  onTemplateChange: (id: string, dayIdx: number, value: number) => void;
  onTotalTemplateChange?: (id: string, dayIdx: number, value: number) => void;
  onResetToTemplate?: (id: string) => void;
  indentClass?: string;
}) {
  const inFrames = mode === 'output';
  const unit = inFrames ? 'frames' : 'hours';
  const row = (values: number[] | undefined, onSet: (dayIdx: number, value: number) => void, inputClass: string, titleFor: (label: string) => string) =>
    WEEKDAY_LABELS.map((label, di) => {
      const h = values?.[di] || 0;
      const shown = inFrames ? (ratio > 0 && h > 0 ? round2(h / ratio) : 0) : h;
      return (
        <label key={di} className="flex flex-col items-center gap-0.5">
          <span className="text-[9px] text-slate-300">{label[0]}</span>
          <input type="number" min="0" step={inFrames ? '0.1' : '0.5'} placeholder="0"
            value={shown || ''}
            disabled={inFrames && !(ratio > 0)}
            onChange={e => {
              const raw = parseFloat(e.target.value) || 0;
              onSet(di, inFrames ? hoursFromOutput(raw, ratio) : raw);
            }}
            title={titleFor(label)}
            className={inputClass} />
        </label>
      );
    });
  return (
    <>
      <div className={`flex items-center gap-1.5 flex-wrap ${indentClass}`}>
        <span className="text-[10px] text-slate-400 w-32 shrink-0">
          Fixed schedule ({unit}){!template && <span className="text-amber-500"> — not set</span>}
        </span>
        {row(template, (di, v) => onTemplateChange(id, di, v),
          'w-10 border border-slate-200 rounded px-1 py-0.5 text-center text-[11px] text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300 disabled:bg-slate-50',
          label => `${label} fixed ${unit}`)}
        {template && (
          <span className="text-[10px] text-slate-400 ml-1">
            {inFrames
              ? `${round2(template.reduce((s, h) => s + h, 0))} hrs/wk`
              : ratio > 0 ? `${round2(template.reduce((s, h) => s + h, 0) / ratio)} frames/wk` : ''}
          </span>
        )}
        {onResetToTemplate && (
          <button type="button" onClick={() => onResetToTemplate(id)}
            title="Clear scheduled hours from this week forward and go back to following this fixed schedule"
            className="text-[10px] text-slate-400 hover:text-indigo-600 whitespace-nowrap ml-1">
            ↺ Reset to fixed schedule
          </button>
        )}
        {inFrames && !(ratio > 0) && <span className="text-[10px] text-amber-500 ml-1">set a ratio to enter frames</span>}
      </div>
      {isManager && onTotalTemplateChange && (
        <div className={`flex items-center gap-1.5 flex-wrap ${indentClass}`}>
          <span className="text-[10px] text-violet-500 w-32 shrink-0">
            Total schedule ({unit}){!totalTemplate && <span className="text-amber-500"> — not set</span>}
          </span>
          {row(totalTemplate, (di, v) => onTotalTemplateChange(id, di, v),
            'w-10 border border-violet-200 rounded px-1 py-0.5 text-center text-[11px] text-violet-600 bg-violet-50 focus:outline-none focus:ring-1 focus:ring-violet-300 disabled:opacity-60',
            label => `${label} total ${unit} (production + managerial)`)}
          <span className="text-[10px] text-slate-400 ml-1">used when no weekly total is entered</span>
        </div>
      )}
    </>
  );
}

function ScheduleUnitToggle({ mode, onChange }: { mode: InputMode; onChange: (m: InputMode) => void }) {
  return (
    <div className="flex items-center gap-2 shrink-0">
      <span className="text-[10px] text-slate-400">Fixed schedule in:</span>
      <InputModeToggle mode={mode} onChange={onChange} unitLabel="Frames" />
    </div>
  );
}

// ─── RosterEditor ──────────────────────────────────────────────────────────────

function RosterEditor({ designers, onChange, onAdd, onRemove, onReorder, location, standardWeeklyHoursById, onTemplateChange, onResetToTemplate, standardTotalWeeklyHoursById, onTotalTemplateChange, employmentById, onEmploymentChange, onRulesChange }: {
  designers: Designer[];
  onChange:  (id: string, field: keyof Designer, value: string) => void;
  onAdd:     () => void;
  onRemove:  (id: string) => void;
  onReorder?: (newOrder: string[]) => void;
  location?: string;
  standardWeeklyHoursById: Record<string, number[] | undefined>;
  onTemplateChange: (id: string, dayIdx: number, value: number) => void;
  onResetToTemplate?: (id: string) => void;
  standardTotalWeeklyHoursById?: Record<string, number[] | undefined>;
  onTotalTemplateChange?: (id: string, dayIdx: number, value: number) => void;
  employmentById: Record<string, { startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> } | undefined>;
  onEmploymentChange: (id: string, field: 'startDate' | 'endDate', value: string) => void;
  onRulesChange: (id: string, rules: ScheduleRule[]) => void;
}) {
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [scheduleInputMode, setScheduleInputMode] = useState<InputMode>('hours');

  async function refreshRatio(d: Designer) {
    setRefreshingId(d.id);
    try {
      const res = await fetch(`/api/actuals?location=${location ?? 'Utah'}&type=team&weeks=100`);
      const data = await res.json() as { teamActuals?: { department: string; week_of: string; member_name: string; actual_hours: number; actual_orders: number }[] };
      const rows = (data.teamActuals ?? [])
        .filter(r => r.department === 'design' && r.member_name === d.name)
        .sort((a, b) => b.week_of.localeCompare(a.week_of))
        .slice(0, 4);
      const totalHours  = rows.reduce((s, r) => s + r.actual_hours,  0);
      const totalOrders = rows.reduce((s, r) => s + r.actual_orders, 0);
      if (totalOrders > 0 && totalHours > 0) {
        onChange(d.id, 'ratio', (Math.round(totalHours / totalOrders * 100) / 100).toString());
      }
    } catch {}
    setRefreshingId(null);
  }
  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
        <div className="grid grid-cols-[1fr_80px_90px_20px] gap-2 px-1 text-xs font-medium text-slate-400 flex-1 min-w-[280px]">
          <span>Name</span>
          <span className="text-center">Role</span>
          <span className="text-center">Ratio</span>
          <span />
        </div>
        <ScheduleUnitToggle mode={scheduleInputMode} onChange={setScheduleInputMode} />
      </div>
      <div className="space-y-3">
        {designers.map(d => {
          return (
          <div key={d.id} className="space-y-1.5">
            <div className="grid grid-cols-[1fr_80px_90px_20px] gap-2 items-center">
              <div className="flex items-center gap-1.5 min-w-0">
                <div className="flex-1 min-w-0">
                  <EmployeeAutocomplete
                    value={d.name}
                    location={location ?? 'Utah'}
                    department="Design"
                    onChange={val => onChange(d.id, 'name', val)}
                    onSelect={(emp: RipplingEmployee) => { onChange(d.id, 'name', emp.full_name); onChange(d.id, 'role', emp.role); onChange(d.id, 'hourlyRate', String(emp.hourly_rate ?? 0)); onChange(d.id, 'payType', emp.pay_type); onChange(d.id, 'annualSalary', String(emp.annual_salary ?? 0)); }}
                  />
                </div>
                <MemberTierBadges name={d.name} location={location ?? 'Utah'} dept="Design" fallbackRole={(d as {role?:string}).role} fallbackIsManager={(d as {isManager?:boolean}).isManager} className="inline-flex shrink-0" />
              </div>
              <select value={(d as {role?:string}).role ?? 'specialist'} onChange={e => onChange(d.id, 'role', e.target.value)}
                className="border border-slate-200 rounded px-1.5 py-1.5 text-xs text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300">
                <option value="specialist">Specialist</option>
                <option value="senior">Senior</option>
                <option value="master">Master</option>
              </select>
              <div className="flex items-center gap-1">
                <input type="number" value={d.ratio} step="0.1" min="0.1"
                  onChange={e => onChange(d.id, 'ratio', e.target.value)}
                  className="w-full border border-slate-200 rounded px-2 py-1.5 text-sm text-center text-slate-700 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300" />
                <button onClick={() => refreshRatio(d)} title="Update ratio from last 4 weeks of historicals"
                  className="text-slate-300 hover:text-indigo-500 transition-colors text-sm shrink-0"
                  disabled={refreshingId === d.id}>
                  {refreshingId === d.id ? '…' : '↻'}
                </button>
              </div>
              <ArchiveButton onClick={() => onRemove(d.id)} />
            </div>
            <StandardScheduleRows
              id={d.id}
              ratio={Number(d.ratio) || 0}
              isManager={(d as {isManager?:boolean}).isManager}
              template={standardWeeklyHoursById[d.id]}
              totalTemplate={standardTotalWeeklyHoursById?.[d.id]}
              mode={scheduleInputMode}
              onTemplateChange={onTemplateChange}
              onTotalTemplateChange={onTotalTemplateChange}
              onResetToTemplate={onResetToTemplate}
            />
            <div className="flex items-center gap-1.5 pl-1">
              <span className="text-[10px] text-slate-400 w-32 shrink-0">Employment dates</span>
              <EmploymentDatesEditor
                startDate={employmentById[d.id]?.startDate}
                endDate={employmentById[d.id]?.endDate}
                onStartDateChange={val => onEmploymentChange(d.id, 'startDate', val)}
                onEndDateChange={val => onEmploymentChange(d.id, 'endDate', val)}
              />
            </div>
          </div>
          );
        })}
      </div>
      <button onClick={onAdd}
        className="mt-3 text-xs px-3 py-1 border border-slate-200 rounded text-slate-500 hover:bg-slate-50 transition-colors">
        + Add designer
      </button>
      <p className="mt-3 text-xs text-slate-400">Pay rates &amp; titles come from Rippling upload. Ratio = hours per frame.</p>
    </div>
  );
}

// ─── HistoricalsTab ────────────────────────────────────────────────────────────

function HistoricalsTab({ designers, location, teamActuals, onActualsSaved, canViewCPO = true }: {
  designers:      Designer[];
  location:       'Utah' | 'Georgia';
  teamActuals:    { department: string; week_of: string; member_name: string; actual_hours: number; actual_orders: number }[];
  onActualsSaved: () => void;
  canViewCPO?:    boolean;
}) {
  const HIST_WEEKS  = 12;
  const weekOptions = pastWeeks(HIST_WEEKS);
  const [selectedWeek, setSelectedWeek] = useState(weekOptions[0]);
  const [saving,       setSaving]       = useState(false);
  const [saveMsg,      setSaveMsg]      = useState('');

  // Local edits before saving
  const [localEdits, setLocalEdits] = useState<Record<string, { hours: number; frames: number }>>({});

  // Merge Supabase actuals with local edits for display
  function getEntry(designerId: string, name: string) {
    if (localEdits[designerId]) return localEdits[designerId];
    const row = teamActuals.find(r =>
      r.department === 'design' &&
      r.week_of === selectedWeek &&
      r.member_name === name
    );
    return { hours: row?.actual_hours ?? 0, frames: row?.actual_orders ?? 0 };
  }

  function setEntry(designerId: string, field: 'hours' | 'frames', val: number) {
    setLocalEdits(prev => ({
      ...prev,
      [designerId]: { ...getEntry(designerId, designers.find(d => d.id === designerId)?.name ?? ''), [field]: val },
    }));
  }

  async function saveWeek() {
    setSaving(true);
    setSaveMsg('');
    try {
      const saves = designers.map(d => {
        const entry = getEntry(d.id, d.name);
        if (entry.hours === 0 && entry.frames === 0) return Promise.resolve();
        return fetch('/api/actuals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'team', location, weekOf: selectedWeek,
            department: 'design', memberName: d.name,
            actualHours: entry.hours, actualOrders: entry.frames,
          }),
        });
      });
      await Promise.all(saves);
      setLocalEdits({});
      setSaveMsg('Saved');
      onActualsSaved();
      setTimeout(() => setSaveMsg(''), 2000);
    } catch { setSaveMsg('Save failed'); }
    setSaving(false);
  }

  const weekData = designers.map(d => {
    const entry = getEntry(d.id, d.name);
    const ratio = entry.hours > 0 && entry.frames > 0 ? entry.hours / entry.frames : null;
    const cost  = d.payType === 'salary' ? d.annualSalary / 52 : entry.hours * d.hourlyRate;
    const cpo   = entry.frames > 0 && cost > 0 ? cost / entry.frames : null;
    return { designer: d, hours: entry.hours, frames: entry.frames, ratio, cost, cpo };
  });

  const teamFrames = weekData.reduce((s, r) => s + r.frames, 0);
  const teamHours  = weekData.reduce((s, r) => s + r.hours,  0);
  const teamCost   = weekData.reduce((s, r) => s + r.cost,   0);
  // Team ratio excludes managers entirely — neither their hours nor their
  // frames count toward it — while teamFrames/teamHours above stay the full
  // team totals.
  const teamRatioFrames = weekData.reduce((s, r) => s + (r.designer.isManager ? 0 : r.frames), 0);
  const teamRatioHours  = weekData.reduce((s, r) => s + (r.designer.isManager ? 0 : r.hours),  0);
  const teamRatio  = teamRatioFrames > 0 && teamRatioHours > 0 ? teamRatioHours / teamRatioFrames : null;
  const teamCPO    = teamFrames > 0 && teamCost  > 0 ? teamCost  / teamFrames : null;
  const hasCost    = canViewCPO && designers.some(d =>
    (d.payType === 'hourly' && d.hourlyRate > 0) || (d.payType === 'salary' && d.annualSalary > 0)
  );

  // Monthly summary across all loaded actuals
  const monthlyByDesigner = useMemo(() => {
    const map: Record<string, Record<string, { frames: number; hours: number; cost: number }>> = {};
    teamActuals
      .filter(r => r.department === 'design')
      .forEach(r => {
        const monthKey = new Date(r.week_of + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
        const d = designers.find(d => d.name === r.member_name);
        if (!d) return;
        if (!map[monthKey]) map[monthKey] = {};
        if (!map[monthKey][d.id]) map[monthKey][d.id] = { frames: 0, hours: 0, cost: 0 };
        map[monthKey][d.id].frames += r.actual_orders;
        map[monthKey][d.id].hours  += r.actual_hours;
        map[monthKey][d.id].cost   += r.actual_hours * (d.hourlyRate ?? 0);
      });
    return map;
  }, [teamActuals, designers]);

  return (
    <div className="space-y-5">
      {/* Week selector */}
      <div className="flex items-center gap-3 flex-wrap">
        <label className="text-xs font-medium text-slate-500">Week of</label>
        <select value={selectedWeek} onChange={e => { setSelectedWeek(e.target.value); setLocalEdits({}); }}
          className="border border-slate-200 rounded px-2 py-1.5 text-sm text-slate-700 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300">
          {weekOptions.map(w => (
            <option key={w} value={w}>{fmtDate(w)} – {fmtDate(addDays(w, 6))}</option>
          ))}
        </select>
        <button onClick={() => void saveWeek()} disabled={saving}
          className="text-xs px-3 py-1.5 bg-indigo-600 text-white rounded hover:bg-indigo-700 disabled:opacity-50 transition-colors">
          {saving ? 'Saving…' : 'Save week actuals'}
        </button>
        {saveMsg && <span className={`text-xs ${saveMsg === 'Saved' ? 'text-green-600' : 'text-red-500'}`}>{saveMsg}</span>}
        <span className="text-xs text-slate-400 italic">Enter actual frames and hours for each designer, then save.</span>
      </div>

      {/* Per-designer actuals table */}
      <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.weekActuals">Week of {fmtDate(selectedWeek)}</HelpTip></h3>
            <p className="text-xs text-slate-400 mt-0.5">Enter actual frames completed and hours worked. Saved to shared database.</p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-100">
                <th className="px-4 py-2 text-left font-medium text-slate-500">Designer</th>
                <th className="px-3 py-2 text-center font-medium text-slate-500">Actual frames</th>
                <th className="px-3 py-2 text-center font-medium text-slate-500">Actual hours</th>
                <th className="px-3 py-2 text-center font-medium text-slate-500">Actual ratio</th>
                {hasCost && <th className="px-3 py-2 text-center font-medium text-slate-500">Labor cost</th>}
                {hasCost && <th className="px-3 py-2 text-center font-medium text-slate-500">Actual CPO</th>}
              </tr>
            </thead>
            <tbody>
              {weekData.map((row, i) => (
                <tr key={row.designer.id} className={`border-b border-slate-50 ${i % 2 === 0 ? '' : 'bg-slate-50/40'}`}>
                  <td className="px-4 py-2 font-medium text-slate-700 whitespace-nowrap">
                    {row.designer.name}
                    {row.designer.payType === 'salary' && (
                      <span className="ml-1.5 text-[10px] bg-amber-100 text-amber-700 rounded px-1 py-px">salary</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-center">
                    <input type="number" value={row.frames || ''} min="0" placeholder="0"
                      onChange={e => setEntry(row.designer.id, 'frames', parseInt(e.target.value) || 0)}
                      className="w-16 border border-slate-200 rounded px-2 py-1 text-center text-sm text-slate-700 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300" />
                  </td>
                  <td className="px-3 py-2 text-center">
                    <input type="number" value={row.hours || ''} min="0" step="0.5" placeholder="0"
                      onChange={e => setEntry(row.designer.id, 'hours', parseFloat(e.target.value) || 0)}
                      className="w-16 border border-slate-200 rounded px-2 py-1 text-center text-sm text-slate-700 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300" />
                  </td>
                  <td className="px-3 py-2 text-center">
                    {row.ratio !== null ? (
                      <span className={`font-semibold ${row.ratio <= 1.4 ? 'text-green-700' : row.ratio <= 1.8 ? 'text-amber-700' : 'text-red-700'}`}>
                        {row.ratio.toFixed(2)} h/f
                      </span>
                    ) : <span className="text-slate-300">—</span>}
                  </td>
                  {hasCost && <td className="px-3 py-2 text-center text-slate-500">{row.cost > 0 ? fmt$(row.cost) : '—'}</td>}
                  {hasCost && <td className="px-3 py-2 text-center">{row.cpo !== null ? <span className="font-semibold text-amber-700">{fmt$(row.cpo)}</span> : '—'}</td>}
                </tr>
              ))}
              <tr className="border-t-2 border-slate-200 bg-indigo-50/30 font-semibold">
                <td className="px-4 py-2 text-slate-700">Team total</td>
                <td className="px-3 py-2 text-center text-indigo-700">{teamFrames || '—'}</td>
                <td className="px-3 py-2 text-center text-slate-700">{teamHours || '—'}</td>
                <td className="px-3 py-2 text-center">
                  {teamRatio !== null ? <span className={teamRatio <= 1.5 ? 'text-green-700' : teamRatio <= 1.8 ? 'text-amber-700' : 'text-red-700'}>{teamRatio.toFixed(2)} h/f</span> : '—'}
                </td>
                {hasCost && <td className="px-3 py-2 text-center text-slate-600">{teamCost > 0 ? fmt$(teamCost) : '—'}</td>}
                {hasCost && <td className="px-3 py-2 text-center text-amber-700">{teamCPO !== null ? fmt$(teamCPO) : '—'}</td>}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* All-weeks overview */}
      <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-100">
          <h3 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.allWeeks">All weeks overview</HelpTip></h3>
          <p className="text-xs text-slate-400 mt-0.5">Populated as you save each week. Shared across all logged-in users.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-100">
                <th className="sticky left-0 bg-slate-50 px-4 py-2 text-left font-medium text-slate-500 whitespace-nowrap">Designer</th>
                {weekOptions.map(w => (
                  <th key={w} className="px-3 py-2 text-center font-medium text-slate-500 whitespace-nowrap min-w-[100px]">
                    {fmtDate(w).split(',')[0]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {designers.map((d, di) => (
                <tr key={d.id} className={di % 2 === 0 ? '' : 'bg-slate-50/40'}>
                  <td className="sticky left-0 bg-inherit px-4 py-2 font-medium text-slate-700 whitespace-nowrap">{d.name}</td>
                  {weekOptions.map(w => {
                    const row = teamActuals.find(r => r.department === 'design' && r.week_of === w && r.member_name === d.name);
                    if (!row || (row.actual_hours === 0 && row.actual_orders === 0)) {
                      return <td key={w} className="px-3 py-2 text-center text-slate-200">—</td>;
                    }
                    const r = row.actual_hours > 0 && row.actual_orders > 0 ? row.actual_hours / row.actual_orders : null;
                    return (
                      <td key={w} className="px-3 py-2 text-center">
                        <div className="font-medium text-indigo-700">{row.actual_orders}f</div>
                        <div className="text-slate-400">{row.actual_hours}h</div>
                        {r !== null && <div className={r <= 1.5 ? 'text-green-700' : r <= 1.8 ? 'text-amber-700' : 'text-red-700'}>{r.toFixed(2)}</div>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Monthly actuals summary */}
      {Object.keys(monthlyByDesigner).length > 0 && (
        <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-100">
            <h3 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.monthlySummary">Monthly actuals summary</HelpTip></h3>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-100">
                  <th className="sticky left-0 bg-slate-50 px-4 py-2 text-left font-medium text-slate-500">Designer</th>
                  {Object.keys(monthlyByDesigner).sort().map(m => (
                    <th key={m} className="px-3 py-2 text-center font-medium text-slate-500 whitespace-nowrap min-w-[110px]">{m.split(' ')[0]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {designers.map((d, di) => (
                  <tr key={d.id} className={di % 2 === 0 ? '' : 'bg-slate-50/40'}>
                    <td className="sticky left-0 bg-inherit px-4 py-2 font-medium text-slate-700 whitespace-nowrap">{d.name}</td>
                    {Object.keys(monthlyByDesigner).sort().map(m => {
                      const s = monthlyByDesigner[m]?.[d.id];
                      if (!s || s.frames === 0) return <td key={m} className="px-3 py-2 text-center text-slate-200">—</td>;
                      const r = s.hours > 0 && s.frames > 0 ? s.hours / s.frames : null;
                      const cpo = s.cost > 0 && s.frames > 0 ? s.cost / s.frames : null;
                      return (
                        <td key={m} className="px-3 py-2 text-center">
                          <div className="font-medium text-indigo-700">{s.frames}f</div>
                          <div className="text-slate-400">{s.hours}h</div>
                          {r !== null && <div className={r <= 1.5 ? 'text-green-700' : r <= 1.8 ? 'text-amber-700' : 'text-red-700'}>{r.toFixed(2)}</div>}
                          {hasCost && cpo !== null && <div className="text-amber-600">{fmt$(cpo)}</div>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Preservation team data ────────────────────────────────────────────────────

const UTAH_PRESERVATION_TEAM: PresTeamMember[] = [
  { id: 'ut-p1', name: 'Katelyn Wilson', ratio: 0.7, pay: 'hourly' as const, payType: 'hourly' as const, rate: 0, annualSalary: 0, hours: Array(5).fill(8), isManager: true, role: 'master' as const },
  { id: 'ut-p2', name: 'Emma Dunakey',   ratio: 0.5, pay: 'hourly' as const, payType: 'hourly' as const, rate: 0, annualSalary: 0, hours: Array(5).fill(8), role: 'senior' as const },
  { id: 'ut-p5', name: 'Chloe Jensen',    ratio: 1.0,  pay: 'hourly' as const, payType: 'hourly' as const, rate: 0, annualSalary: 0, hours: Array(5).fill(0), role: 'specialist' as const },
  { id: 'ut-p6', name: 'Audrey Windsor',    ratio: 1.1,  pay: 'hourly' as const, payType: 'hourly' as const, rate: 0, annualSalary: 0, hours: Array(5).fill(0), role: 'specialist' as const },
  { id: 'ut-p7', name: 'Preslee Peterson',  ratio: 0.92, pay: 'hourly' as const, payType: 'hourly' as const, rate: 0, annualSalary: 0, hours: Array(5).fill(0), role: 'specialist' as const },
];

const GEORGIA_PRESERVATION_TEAM: PresTeamMember[] = [
  { id: 'ga-p2', name: 'Celt Stewart',  ratio: 0.5,  pay: 'hourly' as const, payType: 'hourly' as const, rate: 19.50, annualSalary: 0, hours: Array(5).fill(8), isManager: true, role: 'master' as const },
];

const UTAH_FULFILLMENT_TEAM: FfTeamMember[] = [
  { id: 'ut-f1', name: 'Bella DePrima',       ratio: 1.0,  pay: 'hourly' as const, payType: 'hourly' as const, rate: 0, annualSalary: 0, hours: Array(8).fill(8), isManager: true, role: 'master' as const },
  { id: 'ut-f2', name: 'Warner Neuenschwander',  ratio: 0.5,  pay: 'hourly' as const, payType: 'hourly' as const, rate: 0, annualSalary: 0, hours: Array(8).fill(8), role: 'specialist' as const },
  { id: 'ut-f3', name: 'Owen Shaw',              ratio: 0.35, pay: 'hourly' as const, payType: 'hourly' as const, rate: 0, annualSalary: 0, hours: Array(8).fill(8), role: 'senior' as const },
  { id: 'ut-f4', name: 'Emma Van Dyke',           ratio: 0.37, pay: 'hourly' as const, payType: 'hourly' as const, rate: 0, annualSalary: 0, hours: Array(8).fill(8), role: 'senior' as const },
];

const GEORGIA_FULFILLMENT_TEAM: FfTeamMember[] = [
  { id: 'ga-f1', name: 'Yann Jean-Louis', ratio: 2.0,  pay: 'hourly' as const, payType: 'hourly' as const, rate: 0, annualSalary: 0, hours: Array(8).fill(8), isManager: true, role: 'master' as const },
  { id: 'ga-f2', name: 'Nahid Knight',    ratio: 0.75, pay: 'hourly' as const, payType: 'hourly' as const, rate: 0, annualSalary: 0, hours: Array(8).fill(8), role: 'specialist' as const },
  { id: 'ga-f3', name: 'Shantel Phifer',  ratio: 0.61, pay: 'hourly' as const, payType: 'hourly' as const, rate: 0, annualSalary: 0, hours: Array(8).fill(8), role: 'specialist' as const },
];

type PresTeamMember = { id: string; name: string; ratio: number; pay: 'hourly'|'flex'|'oncall'; payType: 'hourly'|'salary'; rate: number; annualSalary: number; hours: number[]; isManager?: boolean; role?: 'specialist'|'senior'|'master' };
type FfTeamMember   = { id: string; name: string; ratio: number; pay: 'hourly'; payType: 'hourly'|'salary'; rate: number; annualSalary: number; hours: number[]; isManager?: boolean; role?: 'specialist'|'senior'|'master' };

// Dynamic week labels — always real Monday dates
function getWeekLabels8(): string[] {
  return Array.from({ length: 8 }, (_, i) =>
    getMondayDate(i).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  );
}

function parseDateRange(from: string, to: string): Record<string, number> {
  // Returns mock event-date counts for the range — in production this would
  // call /api/event-dates?from=X&to=Y which pulls from EventDateSection data
  const MOCK: Record<string, number> = {
    '2026-04-07':3,'2026-04-08':10,'2026-04-09':1,'2026-04-10':6,
    '2026-04-11':33,'2026-04-12':5,'2026-04-13':1,'2026-04-14':4,
    '2026-04-15':8,'2026-04-16':12,'2026-04-17':7,'2026-04-18':22,
    '2026-04-19':18,'2026-04-20':3,'2026-04-21':9,'2026-04-22':15,
    '2026-04-23':11,'2026-04-24':6,'2026-04-25':14,'2026-04-26':20,
    '2026-04-27':17,'2026-04-28':5,'2026-04-29':8,'2026-04-30':13,
  };
  const result: Record<string, number> = {};
  let d = new Date(from + 'T12:00:00');
  const end = new Date(to + 'T12:00:00');
  while (d <= end) {
    const iso = d.toISOString().split('T')[0];
    if (MOCK[iso]) result[iso] = MOCK[iso];
    d.setDate(d.getDate() + 1);
  }
  return result;
}

// ─── Per-week CSV historical data — Utah ─────────────────────────────────────
const UTAH_HISTORICALS_BY_WEEK: Record<string, { weekOf: string; members: Record<string, { hours: number; orders: number }> }[]> = {
  fulfillment: [
  { weekOf: '2025-12-29', members: {
    'Owen Shaw': { hours: 6.25, orders: 15 },
    'Emma Swenson': { hours: 0, orders: 0 },
    'Warner Neuenschwander': { hours: 0, orders: 0 },
    'Izabella DePrima': { hours: 2.59, orders: 0 }
  } },
  { weekOf: '2026-01-05', members: {
    'Owen Shaw': { hours: 10.41, orders: 23 },
    'Emma Swenson': { hours: 9.77, orders: 21 },
    'Warner Neuenschwander': { hours: 3.73, orders: 16 },
    'Izabella DePrima': { hours: 40.06, orders: 10 }
  } },
  { weekOf: '2026-01-12', members: {
    'Owen Shaw': { hours: 19.8, orders: 44 },
    'Emma Swenson': { hours: 6.67, orders: 25 },
    'Warner Neuenschwander': { hours: 5.73, orders: 18 },
    'Izabella DePrima': { hours: 33.2, orders: 8 }
  } },
  { weekOf: '2026-01-19', members: {
    'Owen Shaw': { hours: 14.12, orders: 40 },
    'Emma Swenson': { hours: 12.09, orders: 31 },
    'Warner Neuenschwander': { hours: 1.12, orders: 8 },
    'Izabella DePrima': { hours: 39.95, orders: 21 }
  } },
  { weekOf: '2026-01-26', members: {
    'Owen Shaw': { hours: 13.85, orders: 31 },
    'Emma Swenson': { hours: 6.1, orders: 17 },
    'Warner Neuenschwander': { hours: 2.07, orders: 5 },
    'Izabella DePrima': { hours: 28.11, orders: 12 }
  } },
  { weekOf: '2026-02-02', members: {
    'Owen Shaw': { hours: 7.41, orders: 21 },
    'Emma Swenson': { hours: 6.86, orders: 15 },
    'Warner Neuenschwander': { hours: 7.17, orders: 13 },
    'Izabella DePrima': { hours: 6.53, orders: 0 }
  } },
  { weekOf: '2026-02-09', members: {
    'Owen Shaw': { hours: 22.71, orders: 55 },
    'Emma Swenson': { hours: 4.65, orders: 9 },
    'Warner Neuenschwander': { hours: 7.21, orders: 9 },
    'Izabella DePrima': { hours: 39.6, orders: 22 }
  } },
  { weekOf: '2026-02-16', members: {
    'Owen Shaw': { hours: 17.19, orders: 55 },
    'Emma Swenson': { hours: 6.43, orders: 14 },
    'Warner Neuenschwander': { hours: 3.86, orders: 23 },
    'Izabella DePrima': { hours: 38.67, orders: 26 }
  } },
  { weekOf: '2026-02-23', members: {
    'Owen Shaw': { hours: 9.04, orders: 29 },
    'Emma Swenson': { hours: 10.73, orders: 35 },
    'Warner Neuenschwander': { hours: 2.21, orders: 7 },
    'Izabella DePrima': { hours: 39.99, orders: 18 }
  } },
  { weekOf: '2026-03-02', members: {
    'Owen Shaw': { hours: 20.24, orders: 90 },
    'Emma Swenson': { hours: 4.4, orders: 10 },
    'Warner Neuenschwander': { hours: 3.48, orders: 7 },
    'Izabella DePrima': { hours: 39.83, orders: 10 }
  } },
  { weekOf: '2026-03-09', members: {
    'Owen Shaw': { hours: 12.22, orders: 35 },
    'Emma Swenson': { hours: 7.02, orders: 18 },
    'Warner Neuenschwander': { hours: 0, orders: 0 },
    'Izabella DePrima': { hours: 28.76, orders: 3 }
  } },
  { weekOf: '2026-03-16', members: {
    'Owen Shaw': { hours: 23.19, orders: 67 },
    'Emma Swenson': { hours: 2.44, orders: 10 },
    'Warner Neuenschwander': { hours: 0, orders: 0 },
    'Izabella DePrima': { hours: 36.95, orders: 6 }
  } },
  { weekOf: '2026-03-23', members: {
    'Owen Shaw': { hours: 16.06, orders: 30 },
    'Emma Swenson': { hours: 6.25, orders: 26 },
    'Warner Neuenschwander': { hours: 0, orders: 0 },
    'Izabella DePrima': { hours: 37.66, orders: 14 }
  } },
  { weekOf: '2026-03-30', members: {
    'Owen Shaw': { hours: 26.25, orders: 78 },
    'Emma Swenson': { hours: 2.04, orders: 0 },
    'Warner Neuenschwander': { hours: 0, orders: 0 },
    'Izabella DePrima': { hours: 31.54, orders: 22 }
  } },
],
  design: [
  { weekOf: '2025-12-29', members: {
    'Chloe Leonard': { hours: 0, orders: 0 },
    'Kathryn Hill': { hours: 8.15, orders: 6 },
    'Sloane James': { hours: 0, orders: 0 },
    'Mia Legas': { hours: 2.91, orders: 3 },
    'Sarah Glissmeyer': { hours: 4.79, orders: 3 },
    'Jennika Merrill': { hours: 0, orders: 0 },
    'Audrey Brown': { hours: 0, orders: 0 },
    'Deanna L Brown': { hours: 15.2, orders: 9 }
  } },
  { weekOf: '2026-01-05', members: {
    'Chloe Leonard': { hours: 0, orders: 0 },
    'Kathryn Hill': { hours: 22.5, orders: 14 },
    'Sloane James': { hours: 6.22, orders: 0 },
    'Mia Legas': { hours: 13.75, orders: 9 },
    'Sarah Glissmeyer': { hours: 14.82, orders: 4 },
    'Jennika Merrill': { hours: 0, orders: 3 },
    'Audrey Brown': { hours: 0, orders: 0 },
    'Deanna L Brown': { hours: 18.94, orders: 10 }
  } },
  { weekOf: '2026-01-12', members: {
    'Chloe Leonard': { hours: 0, orders: 0 },
    'Kathryn Hill': { hours: 21.73, orders: 15 },
    'Sloane James': { hours: 0, orders: 0 },
    'Mia Legas': { hours: 16.2, orders: 11 },
    'Sarah Glissmeyer': { hours: 13.95, orders: 0 },
    'Jennika Merrill': { hours: 0, orders: 3 },
    'Audrey Brown': { hours: 0, orders: 0 },
    'Deanna L Brown': { hours: 26.29, orders: 12 }
  } },
  { weekOf: '2026-01-19', members: {
    'Chloe Leonard': { hours: 0, orders: 0 },
    'Kathryn Hill': { hours: 21.86, orders: 14 },
    'Sloane James': { hours: 0, orders: 0 },
    'Mia Legas': { hours: 7.77, orders: 3 },
    'Sarah Glissmeyer': { hours: 18.43, orders: 7 },
    'Jennika Merrill': { hours: 0, orders: 2 },
    'Audrey Brown': { hours: 1.33, orders: 0 },
    'Deanna L Brown': { hours: 27.85, orders: 19 }
  } },
  { weekOf: '2026-01-26', members: {
    'Chloe Leonard': { hours: 0, orders: 0 },
    'Kathryn Hill': { hours: 0, orders: 0 },
    'Sloane James': { hours: 21.53, orders: 15 },
    'Mia Legas': { hours: 11.26, orders: 15 },
    'Sarah Glissmeyer': { hours: 18.11, orders: 5 },
    'Jennika Merrill': { hours: 0, orders: 22 },
    'Audrey Brown': { hours: 13.64, orders: 10 },
    'Deanna L Brown': { hours: 24.37, orders: 18 }
  } },
  { weekOf: '2026-02-02', members: {
    'Chloe Leonard': { hours: 0, orders: 0 },
    'Kathryn Hill': { hours: 24.1, orders: 23 },
    'Sloane James': { hours: 0, orders: 0 },
    'Mia Legas': { hours: 18.38, orders: 26 },
    'Sarah Glissmeyer': { hours: 16.66, orders: 9 },
    'Jennika Merrill': { hours: 0, orders: 20 },
    'Audrey Brown': { hours: 11.51, orders: 10 },
    'Deanna L Brown': { hours: 21.31, orders: 12 }
  } },
  { weekOf: '2026-02-09', members: {
    'Chloe Leonard': { hours: 0, orders: 0 },
    'Kathryn Hill': { hours: 23.33, orders: 15 },
    'Sloane James': { hours: 19.53, orders: 14 },
    'Mia Legas': { hours: 11.07, orders: 14 },
    'Sarah Glissmeyer': { hours: 16.11, orders: 8 },
    'Jennika Merrill': { hours: 0, orders: 12 },
    'Audrey Brown': { hours: 9.32, orders: 3 },
    'Deanna L Brown': { hours: 28.02, orders: 18 }
  } },
  { weekOf: '2026-02-16', members: {
    'Chloe Leonard': { hours: 5.12, orders: 11 },
    'Kathryn Hill': { hours: 19.92, orders: 15 },
    'Sloane James': { hours: 14.91, orders: 11 },
    'Mia Legas': { hours: 20.22, orders: 27 },
    'Sarah Glissmeyer': { hours: 9.86, orders: 0 },
    'Jennika Merrill': { hours: 0, orders: 5 },
    'Audrey Brown': { hours: 5.76, orders: 3 },
    'Deanna L Brown': { hours: 27.3, orders: 25 }
  } },
  { weekOf: '2026-02-23', members: {
    'Chloe Leonard': { hours: 8.17, orders: 4 },
    'Kathryn Hill': { hours: 9.01, orders: 11 },
    'Sloane James': { hours: 23.01, orders: 22 },
    'Mia Legas': { hours: 6.27, orders: 6 },
    'Sarah Glissmeyer': { hours: 0, orders: 0 },
    'Jennika Merrill': { hours: 0, orders: 10 },
    'Audrey Brown': { hours: 9.06, orders: 12 },
    'Deanna L Brown': { hours: 27.3, orders: 26 }
  } },
  { weekOf: '2026-03-02', members: {
    'Chloe Leonard': { hours: 7.6, orders: 9 },
    'Kathryn Hill': { hours: 13.87, orders: 7 },
    'Sloane James': { hours: 16.57, orders: 16 },
    'Mia Legas': { hours: 0, orders: 0 },
    'Sarah Glissmeyer': { hours: 9.41, orders: 6 },
    'Jennika Merrill': { hours: 0, orders: 14 },
    'Audrey Brown': { hours: 9.62, orders: 7 },
    'Deanna L Brown': { hours: 19.78, orders: 17 }
  } },
  { weekOf: '2026-03-09', members: {
    'Chloe Leonard': { hours: 0, orders: 0 },
    'Kathryn Hill': { hours: 26.81, orders: 15 },
    'Sloane James': { hours: 20.75, orders: 26 },
    'Mia Legas': { hours: 10.86, orders: 18 },
    'Sarah Glissmeyer': { hours: 15.46, orders: 8 },
    'Jennika Merrill': { hours: 0, orders: 10 },
    'Audrey Brown': { hours: 0, orders: 0 },
    'Deanna L Brown': { hours: 20.25, orders: 19 }
  } },
  { weekOf: '2026-03-16', members: {
    'Chloe Leonard': { hours: 0, orders: 0 },
    'Kathryn Hill': { hours: 4.72, orders: 11 },
    'Sloane James': { hours: 19.85, orders: 20 },
    'Mia Legas': { hours: 18.55, orders: 13 },
    'Sarah Glissmeyer': { hours: 14.76, orders: 9 },
    'Jennika Merrill': { hours: 0, orders: 18 },
    'Audrey Brown': { hours: 8.14, orders: 8 },
    'Deanna L Brown': { hours: 24.64, orders: 21 }
  } },
  { weekOf: '2026-03-23', members: {
    'Chloe Leonard': { hours: 3.9, orders: 4 },
    'Kathryn Hill': { hours: 20.11, orders: 14 },
    'Sloane James': { hours: 19.28, orders: 19 },
    'Mia Legas': { hours: 16.03, orders: 21 },
    'Sarah Glissmeyer': { hours: 16.16, orders: 8 },
    'Jennika Merrill': { hours: 0, orders: 11 },
    'Audrey Brown': { hours: 8.92, orders: 8 },
    'Deanna L Brown': { hours: 23.49, orders: 23 }
  } },
  { weekOf: '2026-03-30', members: {
    'Chloe Leonard': { hours: 4.06, orders: 9 },
    'Kathryn Hill': { hours: 20.19, orders: 12 },
    'Sloane James': { hours: 20.18, orders: 24 },
    'Mia Legas': { hours: 18.56, orders: 18 },
    'Sarah Glissmeyer': { hours: 17.18, orders: 8 },
    'Jennika Merrill': { hours: 0, orders: 15 },
    'Audrey Brown': { hours: 7.39, orders: 8 },
    'Deanna L Brown': { hours: 19.06, orders: 18 }
  } },
],
  preservation: [
  { weekOf: '2025-12-29', members: {
    'Emma Dunakey': { hours: 0, orders: 0 },
    'Katelyn Wilson': { hours: 20.22, orders: 24 }
  } },
  { weekOf: '2026-01-05', members: {
    'Emma Dunakey': { hours: 0, orders: 0 },
    'Katelyn Wilson': { hours: 29.68, orders: 20 }
  } },
  { weekOf: '2026-01-12', members: {
    'Emma Dunakey': { hours: 0, orders: 0 },
    'Katelyn Wilson': { hours: 21.16, orders: 16 }
  } },
  { weekOf: '2026-01-19', members: {
    'Emma Dunakey': { hours: 0, orders: 0 },
    'Katelyn Wilson': { hours: 13.52, orders: 21 }
  } },
  { weekOf: '2026-01-26', members: {
    'Emma Dunakey': { hours: 0, orders: 0 },
    'Katelyn Wilson': { hours: 9.1, orders: 12 }
  } },
  { weekOf: '2026-02-02', members: {
    'Emma Dunakey': { hours: 0, orders: 0 },
    'Katelyn Wilson': { hours: 8.44, orders: 10 }
  } },
  { weekOf: '2026-02-09', members: {
    'Emma Dunakey': { hours: 0, orders: 0 },
    'Katelyn Wilson': { hours: 15.15, orders: 25 }
  } },
  { weekOf: '2026-02-16', members: {
    'Emma Dunakey': { hours: 0, orders: 0 },
    'Katelyn Wilson': { hours: 15.55, orders: 27 }
  } },
  { weekOf: '2026-02-23', members: {
    'Emma Dunakey': { hours: 0, orders: 0 },
    'Katelyn Wilson': { hours: 15.88, orders: 24 }
  } },
  { weekOf: '2026-03-02', members: {
    'Emma Dunakey': { hours: 0, orders: 0 },
    'Katelyn Wilson': { hours: 10.88, orders: 11 }
  } },
  { weekOf: '2026-03-09', members: {
    'Emma Dunakey': { hours: 10.69, orders: 19 },
    'Katelyn Wilson': { hours: 0, orders: 0 }
  } },
  { weekOf: '2026-03-16', members: {
    'Emma Dunakey': { hours: 0, orders: 0 },
    'Katelyn Wilson': { hours: 25.37, orders: 46 }
  } },
  { weekOf: '2026-03-23', members: {
    'Emma Dunakey': { hours: 1.14, orders: 5 },
    'Katelyn Wilson': { hours: 21.87, orders: 33 }
  } },
  { weekOf: '2026-03-30', members: {
    'Emma Dunakey': { hours: 7.75, orders: 15 },
    'Katelyn Wilson': { hours: 17.33, orders: 22 }
  } },
],
};

// ─── CSV historical data — Utah (pre-loaded from spreadsheet) ────────────────
const UTAH_HISTORICALS: Record<string, Record<string, { hours: number; orders: number }>> = {
  fulfillment: {
    'Izabella DePrima':      { hours: 2.59+40.06+33.20+39.95+28.11+6.53+39.60+38.67+39.99+39.83+28.76+36.95+37.66+31.54, orders: 10+8+21+12+22+26+18+10+3+6+14+22 },
    'Warner Neuenschwander': { hours: 3.73+5.73+1.12+2.07+7.17+7.21+3.86+2.21+3.48, orders: 16+18+8+5+13+9+23+7+7 },
    'Owen Shaw':             { hours: 6.25+10.41+19.80+14.12+13.85+7.41+22.71+17.19+9.04+20.24+12.22+23.19+16.06+26.25, orders: 15+23+44+40+31+21+55+55+29+90+35+67+30+78 },
    'Emma Swenson':          { hours: 9.77+6.67+12.09+6.10+6.86+4.65+6.43+10.73+4.40+7.02+2.44+6.25+2.04, orders: 21+25+31+17+15+9+14+35+10+18+10+26 },
  },
  design: {
    'Deanna L Brown':   { hours: 15.20+18.94+26.29+27.85+24.37+21.31+28.02+27.30+27.30+19.78+20.25+24.64+23.49+19.06, orders: 9+10+12+19+18+12+18+25+26+17+19+21+23+18 },
    'Sarah Glissmeyer': { hours: 4.79+14.82+13.95+18.43+18.11+16.66+16.11+9.86+9.41+15.46+14.76+16.16+17.18, orders: 3+4+0+7+5+9+8+6+8+9+8+8 },
    'Kathryn Hill':     { hours: 8.15+22.50+21.73+21.86+24.10+23.33+19.92+9.01+13.87+26.81+4.72+20.11+20.19, orders: 6+14+15+14+23+15+15+11+7+15+11+14+12 },
    'Mia Legas':        { hours: 2.91+13.75+16.20+7.77+11.26+18.38+11.07+20.22+6.27+10.86+18.55+16.03+18.56, orders: 3+9+11+3+15+26+14+27+6+18+13+21+18 },
    'Sloane James':     { hours: 6.22+21.53+19.53+14.91+23.01+16.57+20.75+19.85+19.28+20.18, orders: 15+14+11+22+16+26+20+19+24 },
    'Audrey Brown':     { hours: 1.33+13.64+11.51+9.32+5.76+9.06+9.62+8.14+8.92+7.39, orders: 10+10+3+3+12+7+8+8+8 },
    'Chloe Leonard':    { hours: 5.12+8.17+7.60+3.90+4.06, orders: 11+4+9+4+9 },
    'Jennika Merrill':  { hours: 0, orders: 3+3+2+22+20+12+5+10+14+10+18+11+15 },
  },
  preservation: {
    'Katelyn Wilson':  { hours: 20.22+29.68+21.16+13.52+9.10+8.44+15.15+15.55+15.88+10.88+25.37+21.87+17.33, orders: 24+20+16+21+12+10+25+27+24+11+46+33+22 },
    'Emma Dunakey':    { hours: 10.69+1.14+7.75, orders: 19+5+15 },
  },
};

// ─── DeptHistoricalsTab ────────────────────────────────────────────────────────
function DeptHistoricalsTab({ department, location, teamMembers, teamActuals, onActualsSaved, showReceivedField, ordersLabel, onPresActualsSaved }: {
  department:          'preservation' | 'fulfillment' | 'design';
  location:            'Utah' | 'Georgia';
  teamMembers:         string[];
  teamActuals:         { department: string; week_of: string; member_name: string; actual_hours: number; actual_orders: number; hours_source?: string }[];
  onActualsSaved:      () => void;
  showReceivedField:   boolean;
  ordersLabel:         string;
  onPresActualsSaved?: (weekOf: string, received: number) => void;
}) {
  const HIST_WEEKS  = 20;
  const weekOptions = pastWeeks(HIST_WEEKS);
  const [saving,    setSaving]  = useState(false);
  const [saveMsg,   setSaveMsg] = useState('');
  const [localEdits, setLocalEdits] = useState<Record<string, Record<string, { hours: number; orders: number }>>>({});
  const [totalReceived, setTotalReceived] = useState(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seeded = useRef(false);

  // YTD totals from CSV for Utah — shown as reference
  const ytdData = location === 'Utah' ? (UTAH_HISTORICALS[department] ?? {}) : {};

  // Seed per-week CSV data into Supabase on first load if no actuals exist yet
  useEffect(() => {
    if (seeded.current || location !== 'Utah') return;
    const existing = teamActuals.filter(r => r.department === department);
    if (existing.length > 0) { seeded.current = true; return; }
    const weeklyData = UTAH_HISTORICALS_BY_WEEK[department];
    if (!weeklyData || weeklyData.length === 0) return;
    seeded.current = true;
    const posts: Promise<unknown>[] = [];
    weeklyData.forEach(({ weekOf, members }) => {
      Object.entries(members).forEach(([name, d]) => {
        if (d.hours === 0 && d.orders === 0) return;
        posts.push(fetch('/api/actuals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'team', location, weekOf, department, memberName: name, actualHours: d.hours, actualOrders: d.orders }),
        }));
      });
    });
    Promise.all(posts).then(() => onActualsSaved()).catch(() => {});
  }, [teamActuals, department, location]); // eslint-disable-line react-hooks/exhaustive-deps

  function getEntry(weekOf: string, name: string) {
    if (localEdits[weekOf]?.[name]) return { ...localEdits[weekOf][name], source: 'manual' };
    const row = teamActuals.find(r => r.department === department && r.week_of === weekOf && r.member_name === name);
    return { hours: row?.actual_hours ?? 0, orders: row?.actual_orders ?? 0, source: row?.hours_source ?? 'manual' };
  }

  function setEntry(weekOf: string, name: string, field: 'hours' | 'orders', val: number) {
    setLocalEdits(prev => ({
      ...prev,
      [weekOf]: { ...(prev[weekOf] ?? {}), [name]: { ...getEntry(weekOf, name), [field]: val } },
    }));
    // Auto-save with debounce
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      setSaving(true);
      try {
        const entry = { ...getEntry(weekOf, name), [field]: val };
        await fetch('/api/actuals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'team', location, weekOf, department, memberName: name, actualHours: entry.hours, actualOrders: entry.orders }),
        });
        setSaveMsg('✓');
        onActualsSaved();
        setTimeout(() => setSaveMsg(''), 1500);
      } catch { setSaveMsg('Save failed'); }
      setSaving(false);
    }, 800);
  }

  // Weeks with any data (from Supabase or local edits)
  const weeksWithData = new Set([
    ...teamActuals.filter(r => r.department === department).map(r => r.week_of),
    ...Object.keys(localEdits),
  ]);

  // All weeks to show: past 20 weeks, sorted newest first
  const displayWeeks = [...weekOptions].reverse(); // oldest left, newest right — scroll right for recent


  // YTD totals computed from Supabase actuals + CSV seed data
  const ytdTotals = useMemo(() => {
    const map: Record<string, { hours: number; orders: number }> = {};
    teamActuals.filter(r => r.department === department).forEach(r => {
      if (!map[r.member_name]) map[r.member_name] = { hours: 0, orders: 0 };
      map[r.member_name].hours  += r.actual_hours;
      map[r.member_name].orders += r.actual_orders;
    });
    Object.entries(ytdData).forEach(([name, d]) => {
      if (!map[name]) map[name] = { hours: 0, orders: 0 };
      if (map[name].orders === 0) { map[name].hours = d.hours; map[name].orders = d.orders; }
    });
    return map;
  }, [teamActuals, department, ytdData]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.historicals">Historicals — {department} · {location}</HelpTip></h3>
          <p className="text-xs text-slate-400 mt-0.5">Edit any cell — saves automatically. Shows last {displayWeeks.length} weeks.</p>
        </div>
        <div className="flex items-center gap-2">
          {saving && <span className="text-xs text-slate-400 italic">Saving…</span>}
          {saveMsg && <span className="text-xs text-green-600">{saveMsg}</span>}
        </div>
      </div>

      {/* YTD summary */}
      {Object.keys(ytdTotals).length > 0 && (
        <div className="bg-white border border-slate-100 rounded-xl p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400 mb-3">Year-to-date totals</p>
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead>
                <tr className="border-b border-slate-100">
                  <th className="px-3 py-1.5 text-left font-medium text-slate-400">Team member</th>
                  <th className="px-3 py-1.5 text-center font-medium text-slate-400">Total {ordersLabel}</th>
                  <th className="px-3 py-1.5 text-center font-medium text-slate-400">Total hours</th>
                  <th className="px-3 py-1.5 text-center font-medium text-slate-400">YTD ratio</th>
                </tr>
              </thead>
              <tbody>
                {teamMembers.map((name, i) => {
                  const d = ytdTotals[name];
                  if (!d || (d.hours === 0 && d.orders === 0)) return null;
                  const ratio = d.hours > 0 && d.orders > 0 ? d.hours / d.orders : null;
                  return (
                    <tr key={name} className={i % 2 === 0 ? '' : 'bg-slate-50/40'}>
                      <td className="px-3 py-1.5 font-medium text-slate-700">{name}</td>
                      <td className="px-3 py-1.5 text-center text-indigo-700 font-semibold">{Math.round(d.orders)}</td>
                      <td className="px-3 py-1.5 text-center text-slate-500">{Math.round(d.hours)}h</td>
                      <td className="px-3 py-1.5 text-center">
                        {ratio !== null ? (
                          <span className={`font-semibold ${ratio <= 0.7 ? 'text-green-700' : ratio <= 1.5 ? 'text-amber-700' : 'text-red-700'}`}>
                            {ratio.toFixed(2)} h/ord
                          </span>
                        ) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* All weeks inline-editable grid */}
      <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-100">
          <h3 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.allWeeks">All weeks overview</HelpTip></h3>
          <p className="text-xs text-slate-400 mt-0.5">Click any number to edit. Top = {ordersLabel}, bottom = hours. Saves automatically.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-100">
                <th className="sticky left-0 bg-slate-50 px-4 py-2 text-left font-medium text-slate-500 whitespace-nowrap min-w-[140px]">Team member</th>
                {displayWeeks.map(w => (
                  <th key={w} className="px-2 py-2 text-center font-medium text-slate-500 whitespace-nowrap min-w-[80px]">
                    {fmtDate(w).split(',')[0]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {teamMembers.map((name, ni) => (
                <tr key={name} className={ni % 2 === 0 ? '' : 'bg-slate-50/40'}>
                  <td className="sticky left-0 bg-inherit px-4 py-2 font-medium text-slate-700 whitespace-nowrap">{name}</td>
                  {displayWeeks.map(w => {
                    const entry = getEntry(w, name);
                    const ratio = entry.hours > 0 && entry.orders > 0 ? entry.hours / entry.orders : null;
                    const hasData = entry.hours > 0 || entry.orders > 0;
                    return (
                      <td key={w} className={`px-1 py-1 text-center ${hasData ? '' : 'opacity-30'}`}>
                        <div className="flex flex-col gap-0.5 items-center">
                          <input type="number" min="0" value={entry.orders || ''}
                            placeholder="0" title="Orders"
                            onChange={e => setEntry(w, name, 'orders', parseInt(e.target.value) || 0)}
                            className="w-12 border border-slate-200 rounded px-1 py-0.5 text-center text-indigo-700 font-medium bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300" />
                          <input type="number" min="0" step="0.5" value={entry.hours || ''}
                            placeholder="0h" title="Hours"
                            onChange={e => setEntry(w, name, 'hours', parseFloat(e.target.value) || 0)}
                            className={`w-12 border border-slate-200 rounded px-1 py-0.5 text-center bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300 ${entry.source === 'upload' ? 'text-green-600 font-medium' : 'text-slate-400'}`} />
                          {ratio !== null && (
                            <span className={`text-[9px] font-medium ${ratio <= 0.7 ? 'text-green-700' : ratio <= 1.5 ? 'text-amber-700' : 'text-red-600'}`}>
                              {ratio.toFixed(2)}
                            </span>
                          )}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
              {/* Flex workers — people with hours in this dept not on the roster */}
              {(() => {
                const rosterNames = new Set(teamMembers);
                const flexNames = [...new Set(
                  teamActuals
                    .filter(r => r.department === department && r.actual_hours > 0 && !rosterNames.has(r.member_name))
                    .map(r => r.member_name)
                )];
                if (flexNames.length === 0) return null;
                return flexNames.map((name, ni) => (
                  <tr key={name} className={`border-t border-dashed border-slate-200 ${ni % 2 === 0 ? 'bg-slate-50/20' : 'bg-slate-50/40'}`}>
                    <td className="sticky left-0 bg-inherit px-4 py-2 whitespace-nowrap">
                      <div className="font-medium text-slate-600">{name}</div>
                      <div className="text-[10px] text-indigo-400">flex</div>
                    </td>
                    {displayWeeks.map(w => {
                      const entry = getEntry(w, name);
                      const hasData = entry.hours > 0 || entry.orders > 0;
                      return (
                        <td key={w} className={`px-1 py-1 text-center ${hasData ? '' : 'opacity-30'}`}>
                          <div className="flex flex-col gap-0.5 items-center">
                            <span className="text-indigo-700 font-medium text-xs">{entry.orders > 0 ? entry.orders : ''}</span>
                            {entry.hours > 0 && (
                              <span className={`text-xs font-medium ${entry.source === 'upload' ? 'text-green-600' : 'text-slate-400'}`}>
                                {entry.hours.toFixed(1)}h
                              </span>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ));
              })()}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ─── PreservationSection ───────────────────────────────────────────────────────

// Sorts a team by the `_order` saved on its roster (set by dragging rows);
// members without one keep their default position after the ordered ones.
function sortByRosterOrder<T extends { id: string }>(list: T[], roster: Record<string, { _order?: number } | undefined>): T[] {
  return list
    .map((m, i) => ({ m, i, o: roster[m.id]?._order }))
    .sort((a, b) => (a.o ?? Infinity) - (b.o ?? Infinity) || a.i - b.i)
    .map(x => x.m);
}

// ─── PresRosterEditor ─────────────────────────────────────────────────────────
function PresRosterEditor({ team, presRoster, onUpdateRoster, onRemove, onReorder, onRefreshRatio, deptLocation, employeeRates = {}, onTemplateChange, onResetToTemplate, onTotalTemplateChange, onRulesChange }: {
  team: (Omit<PresTeamMember, 'hours'> & { hours: unknown })[];
  presRoster: Record<string, { ratio: number; rate: number; name: string; payType?: 'hourly'|'salary'; annualSalary?: number; role?: string; recentRatio?: number; _removed?: boolean; standardWeeklyHours?: number[]; standardTotalWeeklyHours?: number[]; startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> }>;
  onUpdateRoster: (id: string, field: 'ratio' | 'rate' | 'name' | 'payType' | 'annualSalary' | 'role' | 'excludeFromCost' | 'startDate' | 'endDate', val: string | number | boolean) => void;
  onRemove: (id: string) => void;
  onReorder: (newOrder: string[]) => void;
  onRefreshRatio: (id: string, name: string) => void;
  deptLocation?: string;
  employeeRates?: Record<string, { hourlyRate: number }>;
  onTemplateChange: (id: string, dayIdx: number, value: number) => void;
  onResetToTemplate?: (id: string) => void;
  onTotalTemplateChange?: (id: string, dayIdx: number, value: number) => void;
  onRulesChange: (id: string, rules: ScheduleRule[]) => void;
}) {
  const { dragOverId, handleDragStart, handleDragOver, handleDrop, handleDragEnd } =
    useDraggableOrder(team, onReorder);
  const [scheduleInputMode, setScheduleInputMode] = useState<InputMode>('hours');
  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
        <div className="grid grid-cols-[16px_1fr_80px_90px_20px] gap-2 px-1 text-xs font-medium text-slate-400 flex-1 min-w-[280px]">
          <span /><span>Name</span><span className="text-center">Role</span><span className="text-center">Ratio</span><span />
        </div>
        <ScheduleUnitToggle mode={scheduleInputMode} onChange={setScheduleInputMode} />
      </div>
      <div className="space-y-2">
        {team.map((m) => {
          const inRippling = !!(employeeRates[m.name] || employeeRates[m.name?.toLowerCase()]);
          return (
          <div key={m.id} className="space-y-1">
            <div
              className={`grid grid-cols-[16px_1fr_80px_90px_20px] gap-2 items-center rounded transition-colors ${dragOverId === m.id ? 'bg-indigo-50' : ''}`}
              onDragOver={e => handleDragOver(e, m.id)}
              onDrop={() => handleDrop(m.id)}>
              <span
                draggable
                onDragStart={e => { e.stopPropagation(); handleDragStart(m.id); }}
                onDragEnd={handleDragEnd}
                className="text-slate-300 cursor-grab active:cursor-grabbing text-center select-none px-1">⠿</span>
              <div className="flex items-center gap-1.5 min-w-0">
                <div className="flex-1 min-w-0">
                  <EmployeeAutocomplete
                    value={m.name}
                    location={deptLocation ?? 'Utah'}
                    department="Preservation"
                    onChange={val => onUpdateRoster(m.id, 'name', val)}
                    onSelect={(emp: RipplingEmployee) => { onUpdateRoster(m.id, 'name', emp.full_name); onUpdateRoster(m.id, 'role', emp.role); onUpdateRoster(m.id, 'rate', emp.hourly_rate ?? 0); onUpdateRoster(m.id, 'payType', emp.pay_type); onUpdateRoster(m.id, 'annualSalary', emp.annual_salary ?? 0); }}
                  />
                </div>
                <MemberTierBadges name={m.name} location={deptLocation ?? 'Utah'} dept="Preservation" fallbackRole={m.role} fallbackIsManager={m.isManager} className="inline-flex shrink-0" />
              </div>
              <select value={m.role ?? 'specialist'} onChange={e => onUpdateRoster(m.id, 'role', e.target.value)}
                className="border border-slate-200 rounded px-1.5 py-1.5 text-xs text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300">
                <option value="specialist">Specialist</option>
                <option value="senior">Senior</option>
                <option value="master">Master</option>
              </select>
              <div className="flex items-center gap-1">
                <input type="number" value={m.ratio} step="0.05" min="0.05"
                  onChange={e => onUpdateRoster(m.id, 'ratio', parseFloat(e.target.value) || 0)}
                  className="w-full border border-slate-200 rounded px-2 py-1.5 text-sm text-center text-slate-700 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300" />
                {(() => {
                  // Recent pace updates on its own; the ratio (and so Goal)
                  // only moves when someone clicks ↻ or types a new one.
                  const pace = presRoster[m.id]?.recentRatio;
                  const differs = pace !== undefined && Math.abs(pace - m.ratio) >= 0.01;
                  return (
                    <button onClick={() => onRefreshRatio(m.id, m.name)}
                      title={differs
                        ? `Recent pace (last 4 weeks): ${pace!.toFixed(2)}. Click to make it this person's ratio, which also sets their Goal.`
                        : 'Update from last 4 weeks. This also sets their Goal.'}
                      className={`${differs ? 'text-indigo-500' : 'text-slate-300'} hover:text-indigo-600 transition-colors text-sm shrink-0`}>↻</button>
                  );
                })()}
              </div>
              <ArchiveButton onClick={() => onRemove(m.id)} />
            </div>
            {!inRippling && m.name && m.name.length > 1 && (
              <div className="ml-6 flex items-center gap-2">
                <span className="text-[10px] text-amber-600">Not in Rippling — set hourly rate:</span>
                <input type="number" value={m.rate || ''} step="0.01" min="0" placeholder="$/hr"
                  onChange={e => onUpdateRoster(m.id, 'rate', parseFloat(e.target.value) || 0)}
                  className="w-20 border border-amber-200 rounded px-2 py-1 text-xs text-center text-slate-700 bg-amber-50 focus:outline-none focus:ring-1 focus:ring-amber-300" />
              </div>
            )}
            <div className="ml-6 flex items-center gap-2">
              <label className="flex items-center gap-1.5 text-[10px] text-slate-500 cursor-pointer">
                <input type="checkbox" checked={!!(presRoster[m.id] as {excludeFromCost?: boolean})?.excludeFromCost}
                  onChange={e => onUpdateRoster(m.id, 'excludeFromCost', e.target.checked)}
                  className="rounded" />
                Exclude from CPO cost (flex from another dept)
              </label>
            </div>
            <StandardScheduleRows
              id={m.id}
              ratio={m.ratio}
              isManager={m.isManager}
              template={presRoster[m.id]?.standardWeeklyHours}
              totalTemplate={presRoster[m.id]?.standardTotalWeeklyHours}
              mode={scheduleInputMode}
              onTemplateChange={onTemplateChange}
              onTotalTemplateChange={onTotalTemplateChange}
              onResetToTemplate={onResetToTemplate}
              indentClass="ml-6"
            />
            <div className="ml-6 flex items-center gap-1.5">
              <span className="text-[10px] text-slate-400 w-32 shrink-0">Employment dates</span>
              <EmploymentDatesEditor
                startDate={presRoster[m.id]?.startDate}
                endDate={presRoster[m.id]?.endDate}
                onStartDateChange={val => onUpdateRoster(m.id, 'startDate', val)}
                onEndDateChange={val => onUpdateRoster(m.id, 'endDate', val)}
              />
            </div>
          </div>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-slate-400">Pay rates &amp; titles come from Rippling upload. Members not in Rippling can have rates set manually.</p>
    </div>
  );
}

// ─── FfRosterEditor ────────────────────────────────────────────────────────────
function FfRosterEditor({ team, ffRoster, onUpdateName, onUpdateRoster, onRemove, onReorder, onRefreshRatio, deptLocation, onTemplateChange, onResetToTemplate, onTotalTemplateChange, onRulesChange }: {
  team: (Omit<FfTeamMember, 'hours'> & { hours: unknown })[];
  ffRoster: Record<string, { ratio: number; rate: number; name: string; payType?: 'hourly'|'salary'; annualSalary?: number; _removed?: boolean; standardWeeklyHours?: number[]; standardTotalWeeklyHours?: number[]; startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> }>;
  employeeRates?:       Record<string, { hourlyRate: number; annualSalary: number; payType: 'hourly'|'salary' }>;
  onUpdateName: (id: string, name: string) => void;
  onUpdateRoster: (mi: number, field: 'ratio' | 'rate' | 'payType' | 'annualSalary' | 'role' | 'startDate' | 'endDate', val: number | string) => void;
  onRemove: (id: string) => void;
  onReorder: (newOrder: string[]) => void;
  onRefreshRatio: (id: string, name: string) => void;
  deptLocation?: string;
  onTemplateChange: (id: string, dayIdx: number, value: number) => void;
  onResetToTemplate?: (id: string) => void;
  onTotalTemplateChange?: (id: string, dayIdx: number, value: number) => void;
  onRulesChange: (id: string, rules: ScheduleRule[]) => void;
}) {
  const { dragOverId, handleDragStart, handleDragOver, handleDrop, handleDragEnd } =
    useDraggableOrder(team, onReorder);
  const [scheduleInputMode, setScheduleInputMode] = useState<InputMode>('hours');
  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
        <div className="grid grid-cols-[16px_1fr_80px_90px_20px] gap-2 px-1 text-xs font-medium text-slate-400 flex-1 min-w-[280px]">
          <span /><span>Name</span><span className="text-center">Role</span><span className="text-center">Ratio</span><span />
        </div>
        <ScheduleUnitToggle mode={scheduleInputMode} onChange={setScheduleInputMode} />
      </div>
      <div className="space-y-3">
        {team.map((m, mi) => {
          const template = ffRoster[m.id]?.standardWeeklyHours;
          return (
          <div key={m.id}
            className={`rounded transition-colors ${dragOverId === m.id ? 'bg-indigo-50' : ''}`}
            onDragOver={e => handleDragOver(e, m.id)}
            onDrop={() => handleDrop(m.id)}>
            <div className="grid grid-cols-[16px_1fr_80px_90px_20px] gap-2 items-center">
              <span
                draggable
                onDragStart={e => { e.stopPropagation(); handleDragStart(m.id); }}
                onDragEnd={handleDragEnd}
                className="text-slate-300 cursor-grab active:cursor-grabbing text-center select-none px-1">⠿</span>
              <div className="flex items-center gap-1.5 min-w-0">
                <div className="flex-1 min-w-0">
                  <EmployeeAutocomplete
                    value={m.name}
                    location={deptLocation ?? 'Utah'}
                    department="Fulfillment"
                    onChange={val => onUpdateName(m.id, val)}
                    onSelect={(emp: RipplingEmployee) => { onUpdateName(m.id, emp.full_name); onUpdateRoster(mi, 'role', emp.role); onUpdateRoster(mi, 'rate', emp.hourly_rate ?? 0); onUpdateRoster(mi, 'payType', emp.pay_type); onUpdateRoster(mi, 'annualSalary', emp.annual_salary ?? 0); }}
                  />
                </div>
                <MemberTierBadges name={m.name} location={deptLocation ?? 'Utah'} dept="Fulfillment" fallbackRole={m.role} fallbackIsManager={m.isManager} className="inline-flex shrink-0" />
              </div>
              <select value={m.role ?? 'specialist'} onChange={e => onUpdateRoster(mi, 'role', e.target.value)}
                className="border border-slate-200 rounded px-1.5 py-1.5 text-xs text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300">
                <option value="specialist">Specialist</option>
                <option value="senior">Senior</option>
                <option value="master">Master</option>
              </select>
              <div className="flex items-center gap-1">
                <input type="number" value={m.ratio} step="0.05" min="0.05"
                  onChange={e => onUpdateRoster(mi, 'ratio', parseFloat(e.target.value) || 0)}
                  className="w-full border border-slate-200 rounded px-2 py-1.5 text-sm text-center text-slate-700 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300" />
                <button onClick={() => onRefreshRatio(m.id, m.name)} title="Update from last 4 weeks"
                  className="text-slate-300 hover:text-indigo-500 transition-colors text-sm shrink-0">↻</button>
              </div>
              <ArchiveButton onClick={() => onRemove(m.id)} />
            </div>
            <div className="space-y-1.5 mt-1.5">
              <StandardScheduleRows
                id={m.id}
                ratio={m.ratio}
                isManager={m.isManager}
                template={template}
                totalTemplate={ffRoster[m.id]?.standardTotalWeeklyHours}
                mode={scheduleInputMode}
                onTemplateChange={onTemplateChange}
                onTotalTemplateChange={onTotalTemplateChange}
                onResetToTemplate={onResetToTemplate}
                indentClass="pl-6"
              />
            </div>
            <div className="flex items-center gap-1.5 pl-6 mt-1.5">
              <span className="text-[10px] text-slate-400 w-32 shrink-0">Employment dates</span>
              <EmploymentDatesEditor
                startDate={ffRoster[m.id]?.startDate}
                endDate={ffRoster[m.id]?.endDate}
                onStartDateChange={val => onUpdateRoster(mi, 'startDate', val)}
                onEndDateChange={val => onUpdateRoster(mi, 'endDate', val)}
              />
            </div>
          </div>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-slate-400">Pay rates &amp; titles come from Rippling upload.</p>
    </div>
  );
}

// Where a week's "Bouquets received (est.)" number came from.
type BouquetEstimateSource =
  | { kind: 'manual' }
  | { kind: 'projected'; companyLastYear: number; multiplier: number; multiplierIsDefault: boolean; locationPct: number; pctIsManual: boolean }
  | { kind: 'average' };

function PreservationSection({ location, preservationQueue, countsLoading, teamActuals, onActualsSaved,
  presHours, presDailyHours, presCheckHours, presCheckCounts, onPresCheckCountsChange, onPresDailyHoursChange, onPresCheckHoursChange, presRoster, presSettings, mgrTotalHours, mgrTotalDailyHours, onPresHoursChange, onPresRosterChange, onPresSettingsChange, onMgrTotalHoursChange, onMgrTotalDailyHoursChange, employeeRates = {}, weeklyEstimates = {}, presActuals = {}, onReceivedSaved, canViewCPO = true, userRole = 'admin', canSeeManagerCPO = () => false,
  bouquetsReceivedByWeek, bouquetsEstimateSourceByWeek, presNewHireHours, onPresNewHireHoursChange, paidHolidays, unavailability, onUnavailabilityChange, readOnly = false }: {
  /** This location can't be edited by the viewer: roster shows view-only. */
  readOnly?:             boolean;
  location:              'Utah' | 'Georgia';
  preservationQueue:     number;
  countsLoading:         boolean;
  teamActuals:           { department: string; week_of: string; member_name: string; actual_hours: number; actual_orders: number }[];
  onActualsSaved:        () => void;
  presHours:             Record<string, Record<string, number>>;
  presDailyHours:        DailyHoursMap;
  presCheckHours:        DailyHoursMap;
  presCheckCounts:       DailyHoursMap;
  onPresCheckCountsChange: (next: DailyHoursMap) => void;
  onPresDailyHoursChange:(h: DailyHoursMap) => void;
  onPresCheckHoursChange:(h: DailyHoursMap) => void;
  presRoster:            Record<string, { ratio: number; recentRatio?: number; rate: number; name: string; payType?: 'hourly'|'salary'; annualSalary?: number; _removed?: boolean; _order?: number; standardWeeklyHours?: number[]; standardTotalWeeklyHours?: number[]; startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> }>;
  employeeRates?:         Record<string, { hourlyRate: number; annualSalary: number; payType: 'hourly'|'salary' }>;
  presSettings:          { dateFrom?: string; dateTo?: string; weekOverrides?: Record<string, { ut: number; ga: number }>; dayPcts?: number[]; flowDayPcts?: number[]; flowCarryIn?: Record<string, { ut?: number; ga?: number }>; dayOverrides?: Record<string, { ut: number; ga: number }>; dailyReceived?: Record<string, number>; checkSettings?: { c1Min?: number; c1Max?: number; c2Min?: number; c2Max?: number; c3Min?: number; c3Max?: number; c1Mins?: number; c2Mins?: number; c3Mins?: number } };
  mgrTotalHours:         Record<string, Record<string, number>>;
  mgrTotalDailyHours:    DailyHoursMap;
  onPresHoursChange:     (h: Record<string, Record<string, number>>) => void;
  onPresRosterChange:    (r: Record<string, { ratio: number; rate: number; name: string; payType?: 'hourly'|'salary'; annualSalary?: number; standardWeeklyHours?: number[]; standardTotalWeeklyHours?: number[]; startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> }>) => void;
  onPresSettingsChange:  (s: { dateFrom?: string; dateTo?: string; weekOverrides?: Record<string, { ut: number; ga: number }>; dayPcts?: number[]; flowDayPcts?: number[]; flowCarryIn?: Record<string, { ut?: number; ga?: number }>; dayOverrides?: Record<string, { ut: number; ga: number }>; dailyReceived?: Record<string, number>; checkSettings?: { c1Min?: number; c1Max?: number; c2Min?: number; c2Max?: number; c3Min?: number; c3Max?: number; c1Mins?: number; c2Mins?: number; c3Mins?: number } }) => void;
  onMgrTotalHoursChange: (h: Record<string, Record<string, number>>) => void;
  onMgrTotalDailyHoursChange: (h: DailyHoursMap) => void;
  weeklyEstimates:       Record<string, { ut: number; ga: number }>;
  presActuals?:          Record<string, number>;
  onReceivedSaved?:      () => void;
  canViewCPO?:           boolean;
  userRole?:             string;
  canSeeManagerCPO?:     (name: string) => boolean;
  // Same "Bouquets received" estimate stream shown on Design's Queue &
  // Turnaround tab (52 weeks) — Preservation's own turnaround uses this as
  // its arrivals, rather than a separately-edited estimate.
  bouquetsReceivedByWeek: number[];
  // How each week's estimate above was made, for the Staffing Check column.
  bouquetsEstimateSourceByWeek: BouquetEstimateSource[];
  presNewHireHours:        Record<string, number>;
  onPresNewHireHoursChange:(h: Record<string, number>) => void;
  // Shared paid-holiday calendar: zeroes production hours on those dates,
  // while cost keeps the guaranteed holiday pay (see resolveDayHours).
  paidHolidays:            string[];
  unavailability:          UnavailabilityEntry[];
  onUnavailabilityChange:  (next: UnavailabilityEntry[]) => void;
}) {
  const [showAvail] = useShowAvailability();
  const view = useGridView();
  const [presTab,       setPresTab]      = useState<'thisweek' | 'schedule' | 'queue' | 'flow' | 'historicals'>('thisweek');
  const [flowOffset,    setFlowOffset]   = useState(0);
  const [showRoster,    setShowRoster]   = useState(false);
  const [weekOffset,    setWeekOffset]   = useState(0);
  const [presInputMode, setPresInputMode] = useState<InputMode>('hours');
  // Hides every team member's clickable "Actual … bouq" line on This Week;
  // the team's Actual total row stays.
  const [presThisWeekOffset, setPresThisWeekOffset] = useState(0);
  const presSel = useCellSelection(`${location}-${presThisWeekOffset}`);
  const maxPresThisWeekOffset = WEEKS - 1;

  const weekOverrides = presSettings.weekOverrides ?? {};

  // ── Check settings + daily received ──────────────────────────────────────
  const manualReceived: Record<string, number> = presSettings.dailyReceived ?? {};
  const checkSettings = presSettings.checkSettings ?? {};
  const c1Min  = checkSettings.c1Min  ?? 2;
  const c1Max  = checkSettings.c1Max  ?? 3;
  const c2Min  = checkSettings.c2Min  ?? 5;
  const c2Max  = checkSettings.c2Max  ?? 6;
  const c3Min  = checkSettings.c3Min  ?? 8;
  const c3Max  = checkSettings.c3Max  ?? 9;
  const c1Mins = checkSettings.c1Mins ?? (location === 'Georgia' ? 10   : 3);
  const c2Mins = checkSettings.c2Mins ?? (location === 'Georgia' ? 5.5  : 2);
  const c3Mins = checkSettings.c3Mins ?? (location === 'Georgia' ? 3    : 1);

  function setDailyReceived(iso: string, val: number) {
    const next = { ...manualReceived, [iso]: val };
    onPresSettingsChange({ ...presSettings, dailyReceived: next });
  }

  // For a given day ISO, compute how many bouquets need each check type
  // based on prior dailyReceived entries
  // Snap a date to the nearest weekday: Saturday -> Friday, Sunday -> Monday
  function snapToWeekday(iso: string): string {
    const d = new Date(iso + 'T12:00:00');
    const dow = d.getDay();
    if (dow === 6) d.setDate(d.getDate() - 1); // Saturday -> Friday
    if (dow === 0) d.setDate(d.getDate() + 1); // Sunday -> Monday
    return d.toISOString().split('T')[0];
  }

  // For a source date, add N business days and return the resulting date ISO
  function addBizDays(srcIso: string, n: number): string {
    const d = new Date(srcIso + 'T12:00:00');
    let added = 0;
    while (added < n) {
      d.setDate(d.getDate() + 1);
      if (d.getDay() !== 0 && d.getDay() !== 6) added++;
    }
    return d.toISOString().split('T')[0];
  }

  // Build a map of dayIso -> { c1, c2, c3, sources } from all dailyReceived entries
  // Each check falls on: addBizDays(src, checkDay), snapped to nearest weekday
  // Memoised over dailyReceived + check settings
  function buildCheckMap(): Record<string, { c1: number; c2: number; c3: number; sources: Record<string, { c1src?: string; c2src?: string; c3src?: string; snapped: boolean }> }> {
    const map: Record<string, { c1: number; c2: number; c3: number; sources: Record<string, { c1src?: string; c2src?: string; c3src?: string; snapped: boolean }> }> = {};
    function add(dayIso: string, checkKey: 'c1'|'c2'|'c3', count: number, srcIso: string) {
      const snapped = snapToWeekday(dayIso) !== dayIso;
      const targetIso = snapToWeekday(dayIso);
      if (!map[targetIso]) map[targetIso] = { c1: 0, c2: 0, c3: 0, sources: {} };
      map[targetIso][checkKey] += count;
      if (!map[targetIso].sources[srcIso]) map[targetIso].sources[srcIso] = { snapped };
      map[targetIso].sources[srcIso][`${checkKey}src`] = srcIso;
      map[targetIso].sources[srcIso].snapped = snapped;
    }
    Object.entries(dailyReceived).forEach(([srcIso, count]) => {
      if (!count) return;
      // For each check, pick a day in the middle of the window
      // Use min day (earliest the check can happen)
      for (let day = c1Min; day <= c1Max; day++) add(addBizDays(srcIso, day), 'c1', count, srcIso);
      for (let day = c2Min; day <= c2Max; day++) add(addBizDays(srcIso, day), 'c2', count, srcIso);
      for (let day = c3Min; day <= c3Max; day++) add(addBizDays(srcIso, day), 'c3', count, srcIso);
    });
    // Dedupe: if same src appears multiple times for same check (range > 1 day), count once
    Object.values(map).forEach(entry => {
      // Already accumulated per-day; divide by window size to avoid double counting
    });
    return map;
  }

  // Live check queue from the app's order statuses (Checked On → Check 1,
  // In Progress → Check 2, Almost Ready to Frame → Check 3), keyed by the
  // date each order entered that status. Null until loaded or if it fails —
  // checksOnDay then falls back to the dailyReceived estimate.
  const [liveCheckQueue, setLiveCheckQueue] = useState<Record<'received'|'pressed'|'c2'|'c3', Record<string, number>> | null>(null);
  useEffect(() => {
    let cancelled = false;
    setLiveCheckQueue(null);
    const load = () => fetch(`/api/preservation-check-queue?location=${location}`)
      .then(res => res.ok ? res.json() : null)
      .then(data => { if (!cancelled && data?.byEntered) setLiveCheckQueue(data.byEntered); })
      .catch(() => {});
    load();
    // Reload every few minutes so received/pressed counts (This Week, Daily
    // Flow) pick up new bouquets as they come in. A failed reload keeps the
    // last good counts.
    const timer = setInterval(load, LIVE_COUNTS_REFRESH_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [location]);

  // Actual received per day: a typed-in number wins; otherwise the live count
  // of orders that moved from Order Received into Bouquet Received that day,
  // for this location.
  const dailyReceived: Record<string, number> = { ...(liveCheckQueue?.received ?? {}) };
  Object.entries(manualReceived).forEach(([iso, n]) => { if (n > 0) dailyReceived[iso] = n; });

  // Check 1 is due 3 days after the bouquet photo is uploaded (pressed); a
  // weekend or paid holiday pushes it to the next working day.
  function check1DueDay(photoIso: string): string {
    const d = new Date(photoIso + 'T12:00:00');
    d.setDate(d.getDate() + 3);
    const iso = () => d.toISOString().split('T')[0];
    while (d.getDay() === 0 || d.getDay() === 6 || paidHolidays.includes(iso())) d.setDate(d.getDate() + 1);
    return iso();
  }

  // Business days after entering In Progress / Almost Ready to Frame that
  // Checks 2 and 3 are due — the gap from the previous check.
  const liveCheckGap = { c2: Math.max(0, c2Min - c1Min), c3: Math.max(0, c3Min - c2Min) };

  // Check 1 comes from photo dates, so every day is real. Checks 2 and 3 come
  // from current statuses: today and later only, with anything already past
  // due landing on today; past days keep the estimate.
  function liveChecksOnDay(targetIso: string): { c1: number; c2: number | null; c3: number | null; overdue: { c1: number; c2: number; c3: number } } | null {
    if (!liveCheckQueue) return null;
    const todayIso = snapToWeekday(localTodayIso());
    const out: { c1: number; c2: number | null; c3: number | null; overdue: { c1: number; c2: number; c3: number } } =
      { c1: 0, c2: null, c3: null, overdue: { c1: 0, c2: 0, c3: 0 } };
    Object.entries(liveCheckQueue.pressed ?? {}).forEach(([photoIso, count]) => {
      if (check1DueDay(photoIso) === targetIso) out.c1 += count;
    });
    if (targetIso < todayIso) return out;
    (['c2', 'c3'] as const).forEach(key => {
      let n = 0;
      Object.entries(liveCheckQueue[key] ?? {}).forEach(([enteredIso, count]) => {
        const due = snapToWeekday(addBizDays(enteredIso, liveCheckGap[key]));
        if (due < todayIso) {
          if (targetIso === todayIso) { n += count; out.overdue[key] += count; }
        } else if (due === targetIso) {
          n += count;
        }
      });
      out[key] = n;
    });
    return out;
  }

  function checksOnDay(dayIso: string): { c1: [number, number]; c2: [number, number]; c3: [number, number]; sources: { srcIso: string; checks: string[]; snapped: boolean }[]; live?: { c1: number; c2: number; c3: number } } {
    const est = estimateChecksOnDay(dayIso);
    const live = liveChecksOnDay(snapToWeekday(dayIso));
    if (!live) return est;
    return {
      c1: [live.c1, live.c1],
      c2: live.c2 === null ? est.c2 : [live.c2, live.c2],
      c3: live.c3 === null ? est.c3 : [live.c3, live.c3],
      sources: est.sources.map(src => ({ ...src, checks: src.checks.filter(c => c !== 'c1' && (c === 'c2' ? live.c2 === null : live.c3 === null)) })).filter(src => src.checks.length),
      live: live.overdue,
    };
  }

  function estimateChecksOnDay(dayIso: string): { c1: [number, number]; c2: [number, number]; c3: [number, number]; sources: { srcIso: string; checks: string[]; snapped: boolean }[] } {
    const targetIso = snapToWeekday(dayIso);
    // For each source date, compute which checks land on targetIso
    const result: { srcIso: string; checks: string[]; snapped: boolean }[] = [];
    let c1 = 0, c2 = 0, c3 = 0;
    Object.entries(dailyReceived).forEach(([srcIso, count]) => {
      if (!count) return;
      const checks: string[] = [];
      let snapped = false;
      if (snapToWeekday(addBizDays(srcIso, c1Min)) === targetIso || snapToWeekday(addBizDays(srcIso, c1Max)) === targetIso) {
        // Check if any day in c1 window snaps to targetIso
        for (let d = c1Min; d <= c1Max; d++) {
          if (snapToWeekday(addBizDays(srcIso, d)) === targetIso) {
            const natural = addBizDays(srcIso, d);
            if (natural !== targetIso) snapped = true;
            checks.push('c1'); c1 += count; break;
          }
        }
      }
      if (snapToWeekday(addBizDays(srcIso, c2Min)) === targetIso || snapToWeekday(addBizDays(srcIso, c2Max)) === targetIso) {
        for (let d = c2Min; d <= c2Max; d++) {
          if (snapToWeekday(addBizDays(srcIso, d)) === targetIso) {
            const natural = addBizDays(srcIso, d);
            if (natural !== targetIso) snapped = true;
            checks.push('c2'); c2 += count; break;
          }
        }
      }
      if (snapToWeekday(addBizDays(srcIso, c3Min)) === targetIso || snapToWeekday(addBizDays(srcIso, c3Max)) === targetIso) {
        for (let d = c3Min; d <= c3Max; d++) {
          if (snapToWeekday(addBizDays(srcIso, d)) === targetIso) {
            const natural = addBizDays(srcIso, d);
            if (natural !== targetIso) snapped = true;
            checks.push('c3'); c3 += count; break;
          }
        }
      }
      if (checks.length) result.push({ srcIso, checks, snapped });
    });
    return { c1: [c1, c1], c2: [c2, c2], c3: [c3, c3], sources: result };
  }

  // Day skeleton (Mon–Sun dates) for the This Week table — same helper
  // Design/Fulfillment use, so behavior can't drift between departments.
  const days = getWeekdays(presThisWeekOffset);

  // Compute per-WEEK Shopify-derived estimates for the 52-week grid
  // For each future week, sum event-date orders by ga tag within that Mon–Sun window
  // (We fetch on demand when user loads a range; for 52-week we use the overrides + a simple sum)
  const [weeklyShopify, setWeeklyShopify] = useState<Record<string, { ut: number; ga: number }>>({});
  const [weeklyShopifyLoading, setWeeklyShopifyLoading] = useState(false);

  function loadWeeklyShopify() {
    // Fetch next 52 weeks of event-date data all at once
    const from = isoMonday(0);
    const to   = addDays(isoMonday(51), 6);
    setWeeklyShopifyLoading(true);
    fetch(`/api/event-date-orders?start=${from}&end=${to}`)
      .then(r => r.json())
      .then((d: { byDate?: Record<string, { count: number; gaCount: number; utahCount: number }>; error?: string }) => {
        if (d.error || !d.byDate) return;
        // Bucket each date into its Mon–Sun week
        const map: Record<string, { ut: number; ga: number }> = {};
        Object.entries(d.byDate).forEach(([dateIso, counts]) => {
          const date = new Date(dateIso + 'T12:00:00');
          const dow = date.getDay();
          const diff = dow === 0 ? -6 : 1 - dow;
          const mon = new Date(date); mon.setDate(date.getDate() + diff);
          const weekKey = mon.toISOString().split('T')[0];
          if (!map[weekKey]) map[weekKey] = { ut: 0, ga: 0 };
          map[weekKey].ut += counts.utahCount;
          map[weekKey].ga += counts.gaCount;
        });
        setWeeklyShopify(map);
      })
      .catch(() => {})
      .finally(() => setWeeklyShopifyLoading(false));
  }

  // Lazily fetch the first time Weekly Schedule is opened — same trigger the
  // old "52-week planner" toggle button used to fire on click.
  useEffect(() => {
    if (presTab === 'schedule' && Object.keys(weeklyShopify).length === 0) loadWeeklyShopify();
  }, [presTab]); // eslint-disable-line react-hooks/exhaustive-deps

  // Merge persisted roster + hours over defaults
  const defaultTeam = location === 'Utah' ? UTAH_PRESERVATION_TEAM : GEORGIA_PRESERVATION_TEAM;

  // Build team including any added members from presRoster that aren't in defaultTeam
  // `hours` is now date-keyed (isoMonday -> hours); `defaultHrs` is the fallback
  // used when a member has no persisted entry for a given week yet.
  // `includeRemoved: true` returns everyone who's ever been on the roster
  // (including soft-deleted members) — used only for historicals, so past
  // scheduled-hours/goal data doesn't vanish when someone leaves.
  const buildPresTeam = (includeRemoved: boolean): (Omit<PresTeamMember, 'hours'> & { hours: Record<string, number>; defaultHrs: number })[] => {
    const base = defaultTeam
      .filter(m => includeRemoved || !presRoster[m.id]?._removed)
      .map(m => {
        const roster = presRoster[m.id];
        const hours  = presHours[m.id] ?? {};
        return { ...m, name: roster?.name ?? m.name, ratio: roster?.ratio ?? m.ratio, rate: roster?.rate > 0 ? roster.rate : (employeeRates[roster?.name ?? m.name]?.hourlyRate ?? m.rate), hours, defaultHrs: m.hours[0] ?? 0, role: (roster as {role?: PresTeamMember['role']})?.role ?? m.role, isManager: (roster as {isManager?: boolean})?.isManager ?? m.isManager };
      }) as (Omit<PresTeamMember, 'hours'> & { hours: Record<string, number>; defaultHrs: number })[];
    // Add any custom members stored in presRoster not in defaultTeam
    const defaultIds = new Set(defaultTeam.map(m => m.id));
    Object.entries(presRoster).forEach(([id, r]) => {
      if (!defaultIds.has(id) && (includeRemoved || !r._removed)) {
        base.push({
          id, name: r.name, ratio: r.ratio, rate: r.rate > 0 ? r.rate : (employeeRates[r.name]?.hourlyRate ?? 0),
          payType: (r.payType ?? 'hourly') as 'hourly' | 'salary',
          annualSalary: r.annualSalary ?? 0,
          hours: presHours[id] ?? {},
          defaultHrs: 0,
          role: (r as {role?: PresTeamMember['role']}).role,
          isManager: (r as {isManager?: boolean}).isManager,
        } as PresTeamMember & { hours: Record<string, number>; defaultHrs: number });
      }
    });
    return sortByRosterOrder(base.filter(m => !isNonProductionStaff(m.name)), presRoster);
  };
  const team = buildPresTeam(false);
  function reorderPresTeam(newOrder: string[]) {
    const newRoster = { ...presRoster };
    newOrder.forEach((id, i) => {
      const m = team.find(x => x.id === id);
      newRoster[id] = { ...(newRoster[id] ?? { ratio: m?.ratio ?? 1, rate: 0, name: m?.name ?? '' }), _order: i };
    });
    onPresRosterChange(newRoster);
  }
  const presRowDrag = useRowDrag(team, reorderPresTeam);
  const fullTeam = buildPresTeam(true);
  // Managers flexing in from another department (e.g. a Resin manager helping
  // out) keep their managerial hours on their home dept's schedule, so here
  // they get no "total" box and are paid press + chk like everyone else.
  const isFlexing = useIsFlexing(location, 'Preservation');
  const hasMgrTotal = (m: { name: string; isManager?: boolean }) => !!m.isManager && !isFlexing(m.name);
  // This Week rows: scheduled this week, or (Show availability on) available some day
  function presScheduledThisWeek(m: { id: string; name: string; isManager?: boolean }) {
    const weekIso = isoMonday(presThisWeekOffset);
    const key = `${weekIso}-${m.id}`;
    const r = presRoster[m.id];
    const employment = { weekIso, startDate: r?.startDate, endDate: r?.endDate, rules: r?.scheduleRules, daysOff: r?.daysOff, hoursOff: r?.hoursOff };
    return days.some((_, di) =>
      resolveDayHours(presDailyHours, key, di, r?.standardWeeklyHours, employment, paidHolidays).hours > 0
      || (presCheckHours[key]?.[di] ?? 0) > 0
      || (hasMgrTotal(m) && (mgrTotalDailyHours[key]?.[di] ?? r?.standardTotalWeeklyHours?.[di] ?? 0) > 0));
  }
  // Each day's checks split evenly across everyone working preservation that
  // day (press or check hours). Someone with hand-entered check hours keeps
  // those instead of an auto share, so nothing is double-counted.
  const checkShareByDay = days.map((d, di) => {
    const weekIso = isoMonday(presThisWeekOffset);
    const working = team.filter(m => {
      const key = `${weekIso}-${m.id}`;
      const r = presRoster[m.id];
      const employment = { weekIso, startDate: r?.startDate, endDate: r?.endDate, rules: r?.scheduleRules, daysOff: r?.daysOff, hoursOff: r?.hoursOff };
      return resolveDayHours(presDailyHours, key, di, r?.standardWeeklyHours, employment, paidHolidays).hours > 0 || (presCheckHours[key]?.[di] ?? 0) > 0;
    });
    const c = checksOnDay(d.iso);
    const count = c.c1[0] + c.c2[0] + c.c3[0];
    const minsPerCheck = count > 0
      ? (c.c1[0] * c1Mins + c.c2[0] * c2Mins + c.c3[0] * c3Mins) / count
      : (c1Mins + c2Mins + c3Mins) / 3;
    // Someone with an edited count keeps it; the checks left over are split
    // across everyone else still on the automatic share.
    const setCount = (id: string) => presCheckCounts[`${weekIso}-${id}`]?.[di] ?? null;
    const eligible = working.filter(m => (presCheckHours[`${weekIso}-${m.id}`]?.[di] ?? 0) === 0);
    const fixed = eligible.reduce((s, m) => s + (setCount(m.id) ?? 0), 0);
    const auto = eligible.filter(m => setCount(m.id) == null);
    const autoEach = auto.length ? Math.max(0, count - fixed) / auto.length : 0;
    const eligibleIds = new Set(eligible.map(m => m.id));
    return {
      total: count, working: working.length, minsPerCheck,
      checksFor: (id: string): number | null => eligibleIds.has(id) ? (setCount(id) ?? autoEach) : null,
      isEdited: (id: string) => setCount(id) != null,
    };
  });

  function setCheckCount(memberId: string, di: number, val: number | null) {
    const key = `${isoMonday(presThisWeekOffset)}-${memberId}`;
    const prev = presCheckCounts[key] ?? [];
    const next = Array.from({ length: 7 }, (_, j) => prev[j] ?? null);
    next[di] = val;
    onPresCheckCountsChange({ ...presCheckCounts, [key]: next });
  }

  function presRowVisible(m: { id: string; name: string; isManager?: boolean }) {
    const weekIso = isoMonday(presThisWeekOffset);
    const r = presRoster[m.id];
    const employment = { weekIso, startDate: r?.startDate, endDate: r?.endDate, rules: r?.scheduleRules, daysOff: r?.daysOff, hoursOff: r?.hoursOff };
    // Unscheduled people stay listed (sorted to the bottom) as long as
    // they're employed some day this week.
    return presScheduledThisWeek(m) || days.some((_, di) => isWithinEmployment(di, employment));
  }
  const preservationActuals = useProductionAssignmentCounts({
    names: team.map(member => member.name),
    dates: days.map(day => day.iso),
    enabled: presTab === 'thisweek',
  });

  // ── Weekly Preservation capacity (orders/bouquets), 52 weeks ───────────────
  // Same resolveWeekHours chain the 52-week planner reads per-cell, summed
  // across the team, so the Queue & Turnaround simulation can't disagree
  // with what the schedule actually shows.
  const presCapacityByWeek = useMemo(() => Array.from({ length: WEEKS }, (_, w) => {
    const weekIso = isoMonday(w);
    let totalOrders = 0, totalHours = 0;
    team.forEach(m => {
      const prodH = resolveWeekHours({
        dailyMap: presDailyHours, weekKey: `${weekIso}-${m.id}`,
        legacyWeeklyValue: presHours[m.id]?.[weekIso],
        standardWeeklyHours: presRoster[m.id]?.standardWeeklyHours,
        hardcodedDefault: m.defaultHrs,
        employment: { weekIso, startDate: presRoster[m.id]?.startDate, endDate: presRoster[m.id]?.endDate, rules: presRoster[m.id]?.scheduleRules, daysOff: presRoster[m.id]?.daysOff, hoursOff: presRoster[m.id]?.hoursOff }, holidays: paidHolidays,
      });
      // A forecast, so recent pace first (see syncRosterRatios); the
      // manager-set ratio is the fallback and stays what Goal uses.
      const pace = presRoster[m.id]?.recentRatio ?? m.ratio;
      totalOrders += pace > 0 ? prodH / pace : 0;
      totalHours  += prodH;
    });
    return { totalOrders, totalHours };
  }), [team, presDailyHours, presHours, presRoster, paidHolidays]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Weekly staffing check ────────────────────────────────────────────────────
  // Preservation shouldn't carry a backlog at all — whatever's estimated to
  // arrive in a week should get preserved that same week, so unlike Design/
  // Fulfillment this isn't a FIFO queue simulation. Each week stands alone:
  // scheduled capacity vs. that week's own bouquetsReceivedByWeek estimate.
  // On-call support hours are one-off help called in for a single overloaded
  // week — unlike Design's/Fulfillment's "new hire" lever, they do NOT carry
  // forward into later weeks.
  const presStaffingPlan = useMemo(() => {
    const scheduledCapacity = presCapacityByWeek.map(t => t.totalOrders);
    const scheduledHours    = presCapacityByWeek.map(t => t.totalHours);
    const onCallHoursByWeek = Array.from({ length: WEEKS }, (_, w) => presNewHireHours[isoMonday(w)] ?? 0);
    const plannedHours      = scheduledHours.map((h, w) => h + onCallHoursByWeek[w]);
    const plannedCapacity   = scheduledCapacity.map((c, w) => c + onCallHoursByWeek[w] / PRES_NEW_HIRE_RATIO);

    return { scheduledHours, plannedHours, scheduledCapacity, plannedCapacity, onCallHoursByWeek };
  }, [presCapacityByWeek, presNewHireHours]);

  // ── Daily flow (Preservation Team Hours Calculator) ─────────────────────────
  // Read-only view: each week's planner hours and bouquet estimate run day by
  // day, oldest pressed first, with Friday's leftover rolling into the next
  // week. Feeds the Daily Flow tab and the extra Staffing Check columns only.
  const flowDayPcts = presSettings.flowDayPcts ?? DEFAULT_FLOW_DAY_PCTS;
  const flowCarryIn = presSettings.flowCarryIn;
  const flowLocKey = location === 'Georgia' ? 'ga' : 'ut';
  const presFlowWeeks = useMemo<PresFlowWeek[]>(() => {
    const todayIso = localTodayIso();
    const addDays = (iso: string, n: number) => {
      const d = new Date(iso + 'T12:00:00Z');
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    let carry = 0;
    let prevLastArrivals = 0;
    return Array.from({ length: WEEKS }, (_, w) => {
      const weekIso = isoMonday(w);
      const hours = Array(7).fill(0) as number[];
      const cap   = Array(7).fill(0) as number[];
      team.forEach(m => {
        const employment = { weekIso, startDate: presRoster[m.id]?.startDate, endDate: presRoster[m.id]?.endDate, rules: presRoster[m.id]?.scheduleRules, daysOff: presRoster[m.id]?.daysOff, hoursOff: presRoster[m.id]?.hoursOff };
        const day = Array.from({ length: 7 }, (_, di) => resolveDayHours(presDailyHours, `${weekIso}-${m.id}`, di, presRoster[m.id]?.standardWeeklyHours, employment, paidHolidays).hours);
        // Same week total the staffing check uses; a legacy weekly value or
        // hard-coded default with no daily split is spread Mon–Fri.
        const weekTotal = resolveWeekHours({
          dailyMap: presDailyHours, weekKey: `${weekIso}-${m.id}`,
          legacyWeeklyValue: presHours[m.id]?.[weekIso],
          standardWeeklyHours: presRoster[m.id]?.standardWeeklyHours,
          hardcodedDefault: m.defaultHrs,
          employment, holidays: paidHolidays,
        });
        const gap = weekTotal - day.reduce((a, b) => a + b, 0);
        if (gap > 0.01) for (let di = 0; di < 5; di++) day[di] += gap / 5;
        day.forEach((h, di) => { hours[di] += h; cap[di] += m.ratio > 0 ? h / m.ratio : 0; });
      });
      const est = splitArrivals(bouquetsReceivedByWeek[w] ?? 0, flowDayPcts);
      const planInput: FlowDayInput[] = [];
      const input: FlowDayInput[] = [];
      let soFar: PresFlowWeek['soFar'];
      hours.forEach((h, di) => {
        // Weekends only show up when someone's scheduled to press.
        if (di >= 5 && h <= 0) return;
        const iso = addDays(weekIso, di);
        const plan: FlowDayInput = { iso, hours: h, capacity: cap[di], arrivals: est[di] ?? 0 };
        planInput.push(plan);
        if (w !== 0 || !liveCheckQueue || iso > todayIso) { input.push(plan); return; }
        const typed = manualReceived[iso] ?? 0;
        const received = typed > 0 ? typed : liveCheckQueue.received?.[iso] ?? 0;
        const pressed = liveCheckQueue.pressed?.[iso] ?? 0;
        // Days that have happened switch to actuals; today stays on plan
        // until it's over, with the counts so far shown alongside.
        if (iso < todayIso) input.push({ ...plan, arrivals: received, pressed });
        else { input.push(plan); soFar = { iso, received, pressed }; }
      });
      const typedCarry = flowCarryIn?.[weekIso]?.[flowLocKey];
      const carryIn = typedCarry ?? (w === 0 ? 0 : carry);
      const prevArrivals = w === 0 ? carryIn : prevLastArrivals;
      const week = simulateFlowWeek(input, carryIn, prevArrivals);
      // The plan as it stood before any actuals, for comparison on the chart and table.
      const planWeek = input.some(d => d.pressed !== undefined) ? simulateFlowWeek(planInput, carryIn, prevArrivals) : undefined;
      carry = week.carryOut;
      prevLastArrivals = input.filter(d => d.iso <= addDays(weekIso, 4)).at(-1)?.arrivals ?? 0;
      return { ...week, weekIso, carryTyped: typedCarry !== undefined, plan: planWeek, soFar };
    });
  }, [team, presDailyHours, presHours, presRoster, paidHolidays, bouquetsReceivedByWeek, flowDayPcts, flowCarryIn, flowLocKey, liveCheckQueue, manualReceived]); // eslint-disable-line react-hooks/exhaustive-deps

  function setFlowCarryIn(weekIso: string, n: number | undefined) {
    const next = { ...(presSettings.flowCarryIn ?? {}) };
    const entry = { ...(next[weekIso] ?? {}) };
    if (n === undefined) delete entry[flowLocKey]; else entry[flowLocKey] = n;
    if (Object.keys(entry).length) next[weekIso] = entry; else delete next[weekIso];
    onPresSettingsChange({ ...presSettings, flowCarryIn: next });
  }

  function setPresOnCallHours(weekIso: string, hours: number) {
    const next = { ...presNewHireHours };
    if (hours > 0) next[weekIso] = hours; else delete next[weekIso];
    onPresNewHireHoursChange(next);
  }

  function updateDailyHoursMany(vals: (SelectedCell & { val: number })[]) {
    const weekIso = isoMonday(presThisWeekOffset);
    const next = { ...presDailyHours };
    for (const { id, di, val } of vals) {
      const key = `${weekIso}-${id}`;
      const padded = [...baseDailyArray(next, key, presHours[id]?.[weekIso], isoMonday(0))];
      padded[di] = val;
      next[key] = padded;
    }
    onPresDailyHoursChange(next);
  }
  function updateDailyHours(memberId: string, dayIdx: number, val: number) { updateDailyHoursMany([{ id: memberId, di: dayIdx, val }]); }
  function presIsOff(id: string, di: number) {
    const weekIso = isoMonday(presThisWeekOffset);
    return resolveDayHours(presDailyHours, `${weekIso}-${id}`, di, presRoster[id]?.standardWeeklyHours,
      { weekIso, startDate: presRoster[id]?.startDate, endDate: presRoster[id]?.endDate, rules: presRoster[id]?.scheduleRules, daysOff: presRoster[id]?.daysOff, hoursOff: presRoster[id]?.hoursOff }, paidHolidays).isDayOff;
  }
  // Row/column selection only picks days you can see (weekend may be hidden) that aren't days off.
  const presPickable = (id: string, di: number) => (view.weekend || di < 5) && !presIsOff(id, di);
  const presBatchCtx: BatchContext = {
    name: id => team.find(x => x.id === id)?.name ?? id,
    roster: id => presRoster[id], ratio: id => team.find(x => x.id === id)?.ratio,
    unavailability, holidays: paidHolidays,
  };
  function writePresBatch(writes: BatchWrite[]) {
    onPresDailyHoursChange(applyWrites(presDailyHours, writes, (m, key, w) => baseDailyArray(m, key, presHours[w.id]?.[w.weekIso], isoMonday(0))));
  }

  function updateCheckHours(memberId: string, dayIdx: number, val: number) {
    const key = `${isoMonday(presThisWeekOffset)}-${memberId}`;
    const newHours = { ...presCheckHours, [key]: [...(presCheckHours[key] ?? Array(7).fill(0))] };
    newHours[key][dayIdx] = val;
    onPresCheckHoursChange(newHours);
  }

  // Same idea as Design's resolveMgrTotalWeekHours: a day's fallback is that
  // day's already-resolved PAY hours (or the standing total-hours template,
  // when set), not a flat number.
  function resolvePresMgrTotalWeekHours(weekIdx: number, memberId: string, payHrs: number): number {
    const weekIso = isoMonday(weekIdx);
    const weekKey = `${weekIso}-${memberId}`;
    const employment = { weekIso, startDate: presRoster[memberId]?.startDate, endDate: presRoster[memberId]?.endDate, rules: presRoster[memberId]?.scheduleRules, daysOff: presRoster[memberId]?.daysOff, hoursOff: presRoster[memberId]?.hoursOff };
    const totalTemplate = presRoster[memberId]?.standardTotalWeeklyHours;
    const dailyOverrides = mgrTotalDailyHours[weekKey];
    if (dailyOverrides !== undefined) {
      let sum = 0;
      for (let day = 0; day < 7; day++) {
        const override = dailyOverrides[day];
        sum += override != null ? override
          : totalTemplate ? applyTimeOff(totalTemplate[day] ?? 0, day, employment)
          : resolveDayHours(presDailyHours, `${weekIso}-${memberId}`, day, presRoster[memberId]?.standardWeeklyHours, employment, paidHolidays).payHours;
      }
      return sum;
    }
    if (mgrTotalHours[memberId]?.[weekIso] !== undefined) return mgrTotalHours[memberId][weekIso];
    if (totalTemplate) return resolveWeekHours({ dailyMap: {}, weekKey, standardWeeklyHours: totalTemplate, employment: { ...employment, rules: undefined } });
    return payHrs;
  }

  function updateRoster(memberId: string, field: 'ratio' | 'rate' | 'name' | 'payType' | 'annualSalary' | 'role' | 'excludeFromCost' | 'startDate' | 'endDate', val: string | number | boolean) {
    const existing = presRoster[memberId] ?? { ratio: 1, rate: 0, name: 'Team Member', payType: 'hourly' as const, annualSalary: 0 };
    onPresRosterChange({ ...presRoster, [memberId]: { ...existing, [field]: val } });
  }
  function updateRules(memberId: string, rules: ScheduleRule[]) {
    const existing = presRoster[memberId] ?? { ratio: 1, rate: 0, name: 'Team Member' };
    onPresRosterChange({ ...presRoster, [memberId]: { ...existing, scheduleRules: rules } });
  }
  function updateTemplate(memberId: string, dayIdx: number, value: number) {
    const existing = presRoster[memberId] ?? { ratio: 1, rate: 0, name: 'Team Member' };
    const prevTemplate = existing.standardWeeklyHours ?? [0, 0, 0, 0, 0, 0, 0];
    const nextTemplate = prevTemplate.map((h, j) => j === dayIdx ? value : h);
    onPresRosterChange({ ...presRoster, [memberId]: { ...existing, standardWeeklyHours: nextTemplate } });

    // Legacy per-week values (presHours) predate the standard-schedule
    // template and outrank it in resolveWeekHours — nothing in the current
    // UI writes new ones, so any left on a future week are stale
    // pre-template leftovers silently shadowing the template. Release just
    // those (current week forward, past weeks kept as historical record) so
    // a template edit actually takes effect. A week the manager has
    // genuinely touched via "This Week" has a real presDailyHours entry —
    // untouched here, so intentional day-level overrides never get wiped.
    const legacyForMember = presHours[memberId];
    if (legacyForMember) {
      const nextLegacy = { ...legacyForMember };
      let changed = false;
      const currentWeekIso = isoMonday(0);
      for (let w = 0; w < WEEKS; w++) {
        const weekIso = isoMonday(w);
        if (weekIso < currentWeekIso) continue;
        if (nextLegacy[weekIso] === undefined) continue;
        if (presDailyHours[`${weekIso}-${memberId}`]) continue;
        delete nextLegacy[weekIso];
        changed = true;
      }
      if (changed) onPresHoursChange({ ...presHours, [memberId]: nextLegacy });
    }
  }
  // Manager-only: standard TOTAL hours template — see Design's
  // handleDesignerTotalTemplateChange for the equivalent.
  function updateTotalTemplate(memberId: string, dayIdx: number, value: number) {
    const existing = presRoster[memberId] ?? { ratio: 1, rate: 0, name: 'Team Member' };
    const prevTemplate = existing.standardTotalWeeklyHours ?? [0, 0, 0, 0, 0, 0, 0];
    const nextTemplate = prevTemplate.map((h, j) => j === dayIdx ? value : h);
    onPresRosterChange({ ...presRoster, [memberId]: { ...existing, standardTotalWeeklyHours: nextTemplate } });
  }
  // Clears every frozen day/week override for this member from the current
  // week forward (past weeks untouched) so they fall back to the template.
  function resetMemberToTemplate(memberId: string) {
    if (!window.confirm('Clear this person’s scheduled hours from this week forward and go back to following their standard schedule? Past weeks are not affected.')) return;
    const newDaily = { ...presDailyHours };
    let changedDaily = false;
    const newWeekly = { ...presHours };
    let changedWeekly = false;
    for (let w = 0; w < WEEKS; w++) {
      const weekIso = isoMonday(w);
      const dailyKey = `${weekIso}-${memberId}`;
      if (newDaily[dailyKey]) { delete newDaily[dailyKey]; changedDaily = true; }
      if (newWeekly[memberId]?.[weekIso] !== undefined) {
        newWeekly[memberId] = { ...newWeekly[memberId] };
        delete newWeekly[memberId][weekIso];
        changedWeekly = true;
      }
    }
    if (changedDaily) onPresDailyHoursChange({ ...newDaily });
    if (changedWeekly) onPresHoursChange(newWeekly);
  }

  function handleAddMember() {
    const id = `${location.toLowerCase()}-p-${Date.now()}`;
    onPresRosterChange({ ...presRoster, [id]: { id, name: 'New Member', ratio: 0.7, rate: 0 } as typeof presRoster[string] });
    onPresHoursChange({ ...presHours, [id]: {} });
  }

  function handleRestoreMember(id: string) {
    if (!presRoster[id]) return;
    const newRoster = { ...presRoster };
    newRoster[id] = { ...newRoster[id], _removed: false };
    onPresRosterChange(newRoster);
  }
  function handleRemoveMember(id: string) {
    // Soft-delete: mark as removed so they drop off the active roster, but
    // keep their roster entry and scheduledHours intact — historicals still
    // need those for past-period goal/CPO calculations.
    const newRoster = { ...presRoster };
    const existing = newRoster[id] ?? team.find(m => m.id === id) ?? { ratio: 1, rate: 0, name: '' };
    newRoster[id] = { ...existing, _removed: true } as typeof newRoster[string];
    onPresRosterChange(newRoster);
  }

  // Per-day hours (index 0–4 = Mon–Fri of current week)
  const dayTotals = Array.from({ length: 7 }, (_, di) => {
    const weekIso = isoMonday(presThisWeekOffset);
    return team.reduce((s, m) => s + (m.ratio > 0
      ? resolveDayHours(presDailyHours, `${weekIso}-${m.id}`, di, presRoster[m.id]?.standardWeeklyHours,
          { weekIso, startDate: presRoster[m.id]?.startDate, endDate: presRoster[m.id]?.endDate, rules: presRoster[m.id]?.scheduleRules, daysOff: presRoster[m.id]?.daysOff, hoursOff: presRoster[m.id]?.hoursOff }, paidHolidays).hours / m.ratio
      : 0), 0);
  });
  // This Week grid helpers: one member's planned orders on a day, and the
  // team's labor cost that day (managers at their total hours incl. checks).
  const presMemberDayOrders = (m: (typeof team)[number], di: number) => {
    if (m.ratio <= 0) return 0;
    const weekIso = isoMonday(presThisWeekOffset);
    return resolveDayHours(presDailyHours, `${weekIso}-${m.id}`, di, presRoster[m.id]?.standardWeeklyHours,
      { weekIso, startDate: presRoster[m.id]?.startDate, endDate: presRoster[m.id]?.endDate, rules: presRoster[m.id]?.scheduleRules, daysOff: presRoster[m.id]?.daysOff, hoursOff: presRoster[m.id]?.hoursOff }, paidHolidays).hours / m.ratio;
  };
  const presTeamDayCost = (di: number) => team.reduce((s, m) => {
    if (m.rate === 0 && m.annualSalary === 0) return s;
    if ((presRoster[m.id] as {excludeFromCost?: boolean})?.excludeFromCost) return s;
    const weekIso = isoMonday(presThisWeekOffset);
    const dailyKey = `${weekIso}-${m.id}`;
    const payH = resolveDayHours(presDailyHours, dailyKey, di, presRoster[m.id]?.standardWeeklyHours,
      { weekIso, startDate: presRoster[m.id]?.startDate, endDate: presRoster[m.id]?.endDate, rules: presRoster[m.id]?.scheduleRules, daysOff: presRoster[m.id]?.daysOff, hoursOff: presRoster[m.id]?.hoursOff }, paidHolidays).payHours;
    const chkH  = presCheckHours[dailyKey]?.[di] ?? 0;
    const capTotalTemplate = presRoster[m.id]?.standardTotalWeeklyHours;
    const totalH = hasMgrTotal(m)
      ? (mgrTotalDailyHours[dailyKey]?.[di] ?? (capTotalTemplate ? (capTotalTemplate[di] ?? 0) : (payH + chkH)))
      : (payH + chkH);
    return s + (m.payType === 'salary' ? m.annualSalary / 260 : totalH * m.rate);
  }, 0);
  const presMemberWeekActual = (name: string) => sumActuals(days.map(day => preservationActuals.getCount(name, day.iso, 'preservation')));

  // Total check hours scheduled per day — no standard template for checks
  const checkDayTotals = Array.from({ length: 7 }, (_, di) =>
    team.reduce((s, m) => s + (presCheckHours[`${isoMonday(presThisWeekOffset)}-${m.id}`]?.[di] ?? 0), 0)
  );

  // Per-week totals for 52-week grid — This Week overrides -> standard
  // template -> legacy pre-cutover weekly value -> hardcoded default.
  const weeklyTotals = Array.from({ length: WEEKS }, (_, w) => {
    const weekIso = isoMonday(w);
    return team.reduce((s, m) => s + (m.ratio > 0 ? resolveWeekHours({
      dailyMap: presDailyHours, weekKey: `${weekIso}-${m.id}`,
      legacyWeeklyValue: m.hours[weekIso],
      standardWeeklyHours: presRoster[m.id]?.standardWeeklyHours,
      hardcodedDefault: m.defaultHrs,
      employment: { weekIso, startDate: presRoster[m.id]?.startDate, endDate: presRoster[m.id]?.endDate, rules: presRoster[m.id]?.scheduleRules, daysOff: presRoster[m.id]?.daysOff, hoursOff: presRoster[m.id]?.hoursOff }, holidays: paidHolidays,
    }) / m.ratio : 0), 0);
  });

  const windowWeeks = Array.from({ length: WINDOW }, (_, i) => i + weekOffset).filter(i => i < WEEKS);
  const hasRates = canViewCPO && team.some(m => m.rate > 0);

  const tagStyle: Record<string, string> = {
    hourly: 'bg-slate-100 text-slate-600',
    flex:   'bg-indigo-100 text-indigo-700',
    oncall: 'bg-pink-100 text-pink-700',
  };

  const locKey = location === 'Utah' ? 'ut' : 'ga';

  return (
    <div className="space-y-4">

      {/* Roster editor — always visible regardless of tab, matching Design/Fulfillment */}
      <div>
        <button onClick={() => setShowRoster(r => !r)} className="text-sm text-indigo-600 hover:text-indigo-800 font-medium">
          {showRoster ? '▲ Hide' : readOnly ? '▼ View' : '▼ Edit'} preservation roster, ratios &amp; pay rates
        </button>
        {showRoster && (
          <ReadOnlyGate isReadOnly={readOnly}>
          <div className="mt-3 bg-white border border-slate-100 rounded-xl p-5">
            <PresRosterEditor
              team={team}
              presRoster={presRoster}
              deptLocation={location}
              onUpdateRoster={updateRoster}
              onTemplateChange={updateTemplate}
              onResetToTemplate={resetMemberToTemplate}
              onTotalTemplateChange={updateTotalTemplate}
              onRulesChange={updateRules}
              onRemove={handleRemoveMember}
              employeeRates={employeeRates}
              onRefreshRatio={async (id, name) => {
                try {
                  const res = await fetch(`/api/actuals?location=${location}&type=team&weeks=52`);
                  const data = await res.json() as { teamActuals?: RatioActualRow[] };
                  const ratio = ratioFromActuals(data.teamActuals ?? [], 'preservation', name, isoMonday(0));
                  if (ratio !== null) updateRoster(id, 'ratio', ratio);
                } catch {}
              }}
              onReorder={reorderPresTeam}
            />
            <button onClick={handleAddMember}
              className="mt-4 text-xs px-3 py-1 border border-slate-200 rounded text-slate-500 hover:bg-slate-50 transition-colors">
              + Add team member
            </button>
            <ArchivedMembers members={buildPresTeam(true).filter(m => presRoster[m.id]?._removed)} onRestore={handleRestoreMember} />
            <p className="mt-3 text-xs text-slate-400"><strong>Ratio:</strong> hours per order. e.g. 0.7 = 1 order takes 0.7 hrs. Goal uses this ratio (or the tier target, if lower), so it only changes when you edit it or click ↻. A blue ↻ means their last 4 weeks ran at a different pace (hover to see it); capacity forecasts already use that recent pace.</p>
          </div>
          </ReadOnlyGate>
        )}
      </div>

      {/* Tabs: This Week | Weekly Schedule | Queue & Turnaround | Historicals */}
      {userRole !== 'viewer' && (
        <div className="flex border-b border-slate-200">
          {(['thisweek', 'schedule', 'queue', 'flow', 'historicals'] as const).map(t => (
            <button key={t} onClick={() => setPresTab(t)}
              className={`px-5 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${
                presTab === t ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}><HelpTip id={`sched.tab.${t}`}>{t === 'thisweek' ? 'This Week' : t === 'schedule' ? 'Weekly Schedule' : t === 'queue' ? 'Queue & Turnaround' : t === 'flow' ? 'Daily Flow' : 'Historicals'}</HelpTip></button>
          ))}
        </div>
      )}

      {/* ── THIS WEEK TAB ── */}
      {presTab === 'thisweek' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
              <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100">
                <div>
                  <ProductionActualsStatus loading={preservationActuals.loading} error={preservationActuals.error} refreshedAt={preservationActuals.refreshedAt} />
                </div>
                <div className="flex items-center gap-2 flex-wrap justify-end">
                  <BatchGoalButton selection={presSel} disabled={userRole === 'viewer'} />
                  <GridViewMenu options={['times', 'hours', 'output', 'checks', 'mgrTotal', 'actuals', 'weekend']} />
                  <AddUnavailabilityButton people={team.map(m => ({ id: m.id, name: m.name }))} list={unavailability}
                    onChange={onUnavailabilityChange} defaultDate={days.find(day => day.iso >= localTodayIso())?.iso ?? days[0]?.iso} />
                  <AddTimeOffButton disabled={userRole === 'viewer'} defaultDate={days.find(day => day.iso >= localTodayIso())?.iso ?? days[0]?.iso}
                    people={team.map(m => ({ id: m.id, name: m.name, daysOff: presRoster[m.id]?.daysOff, hoursOff: presRoster[m.id]?.hoursOff }))}
                    onSave={patches => {
                      const next = { ...presRoster };
                      for (const [id, patch] of Object.entries(patches)) {
                        const m = team.find(x => x.id === id);
                        const existing = presRoster[id] ?? { ratio: m?.ratio ?? 1, rate: m?.rate ?? 0, name: m?.name ?? '', payType: 'hourly' as const, annualSalary: 0 };
                        next[id] = { ...existing, ...patch };
                      }
                      onPresRosterChange(next);
                    }} />
                  <button onClick={() => setPresThisWeekOffset(Math.max(0, presThisWeekOffset - 1))} disabled={presThisWeekOffset === 0} className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">← Prev</button>
                  <button onClick={() => setPresThisWeekOffset(Math.min(maxPresThisWeekOffset, presThisWeekOffset + 1))} disabled={presThisWeekOffset >= maxPresThisWeekOffset} className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">Next →</button>
                </div>
              </div>
              <BatchGoalBar selection={presSel} unit="ord" weekIso={isoMonday(presThisWeekOffset)} ctx={presBatchCtx} onWrite={writePresBatch} />
              <div className="overflow-x-auto">
                <table className={`min-w-full text-xs ${view.weekend ? '' : HIDE_WEEKEND}`}>
                  <thead>
                    <tr className="border-b border-slate-100">
                      <th className="sticky left-0 z-10 bg-white px-4 py-3 text-left text-[13px] font-medium text-slate-500 min-w-[190px]">Team member</th>
                      {days.map((d, i) => (
                        <th key={i} className="relative px-1.5 py-3 min-w-[104px]">
                          {presSel.active && (() => { const rows = team.filter(presRowVisible).filter(mm => presPickable(mm.id, i)); return (
                            <SelectOverlay selected={rows.length > 0 && rows.every(mm => presSel.has(mm.id, i))}
                              onClick={() => presSel.toggle(rows.map(mm => ({ id: mm.id, di: i })))} title="Select everyone on this day" />); })()}
                          <DayHead label={d.label} iso={d.iso} today={d.iso === localTodayIso()} holiday={paidHolidays.includes(d.iso)} />
                        </th>
                      ))}
                      <th className="px-3 py-3 text-center text-[13px] font-medium text-slate-500 whitespace-nowrap">Week total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {team.filter(presRowVisible).length === 0 && (
                        <tr><td colSpan={days.length + 2} className="px-4 py-6 text-center text-xs text-slate-400">
                          No one is on the roster this week.
                        </td></tr>
                      )}
                    {team.filter(presRowVisible).sort((a, b) => Number(presScheduledThisWeek(b)) - Number(presScheduledThisWeek(a))).map((m) => (
                      <tr key={m.id} {...presRowDrag.rowProps(m.id)} className={`border-b border-slate-100 ${presRowDrag.isOver(m.id) ? 'bg-sky-50' : ''}`}>
                        <td {...presRowDrag.handleProps(m.id)} className={`sticky left-0 z-10 cursor-grab ${presRowDrag.isOver(m.id) ? 'bg-sky-50' : 'bg-white'} px-4 py-2 whitespace-nowrap`}>
                          {presSel.active && (() => { const cells = days.map((_, di) => ({ id: m.id, di })).filter(c => presPickable(c.id, c.di)); return (
                            <SelectOverlay selected={cells.length > 0 && cells.every(c => presSel.has(c.id, c.di))}
                              onClick={() => presSel.toggle(cells)} title={`Select ${m.name}'s whole week`} />); })()}
                          <PersonCell name={m.name} grip>
                            <MemberTierBadges name={m.name} location={location} dept="Preservation" fallbackRole={m.role} fallbackIsManager={m.isManager} />
                            <div>
                              <span className={`text-[10px] rounded px-1 py-px ${tagStyle[m.pay] ?? 'bg-slate-100 text-slate-600'}`}>{m.pay}</span>
                            </div>
                            {preservationActuals.unmatched.has(m.name.trim()) && <div className="text-[9px] font-medium text-red-500">MT staff not linked</div>}
                          </PersonCell>
                        </td>
                        {days.map((_, di) => {
                          const weekIso = isoMonday(presThisWeekOffset);
                          const dailyKey = `${weekIso}-${m.id}`;
                          const { hours: prodH, isOverride, payHours: payH, isHoliday, isDayOff: dayOff } = resolveDayHours(presDailyHours, dailyKey, di, presRoster[m.id]?.standardWeeklyHours,
                            { weekIso, startDate: presRoster[m.id]?.startDate, endDate: presRoster[m.id]?.endDate, rules: presRoster[m.id]?.scheduleRules, daysOff: presRoster[m.id]?.daysOff, hoursOff: presRoster[m.id]?.hoursOff }, paidHolidays);
                          const checkH = presCheckHours[dailyKey]?.[di] ?? 0;
                          const share = checkShareByDay[di];
                          const myChecks = checkH === 0 ? share.checksFor(m.id) : null;
                          const autoCheckH = myChecks != null ? myChecks * share.minsPerCheck / 60 : 0;
                          // Paid hours: on a holiday payH keeps the standard day even
                          // though production (prodH) is 0.
                          const totalPayH = payH + checkH;
                          const totalTemplate = presRoster[m.id]?.standardTotalWeeklyHours;
                          const totalH = hasMgrTotal(m)
                            ? (mgrTotalDailyHours[dailyKey]?.[di] ?? (totalTemplate ? (totalTemplate[di] ?? 0) : totalPayH))
                            : totalPayH;
                          const orders = m.ratio > 0 ? prodH / m.ratio : 0;
                          const cost = m.payType === 'salary' ? m.annualSalary / 260 : totalH * m.rate;
                          const hoursOff = hoursOffOn(di, { weekIso, hoursOff: presRoster[m.id]?.hoursOff });
                          const dayEntries = dayAvailability({ list: unavailability, roster: presRoster[m.id], personId: m.id, personName: m.name, iso: days[di].iso, weekIso, di });
                          const avail = showAvail ? dayEntries : [];
                          const unav = avail.some(e => e.kind === 'unavailable');
                          const working = prodH > 0 || checkH > 0 || (hasMgrTotal(m) && totalH > 0);
                          // With hours and output hidden, a working day's block would only say
                          // "Scheduled" — skip it unless something else in it is turned on.
                          const hideBlock = working && !view.hours && !view.output && !(view.checks || (hasMgrTotal(m) && view.mgrTotal) || view.actuals || avail.length > 0 || isHoliday || hoursOff > 0);
                          if (dayOff) {
                            return <td key={di} className="p-1 align-top"><OffBlock sub={isHoliday ? 'Holiday' : 'Time off'} /></td>;
                          }
                          return (
                            <td key={di} className="group relative p-1 align-top">
                              {presSel.active && <SelectOverlay selected={presSel.has(m.id, di)} onClick={() => presSel.toggle([{ id: m.id, di }])} title="Select this day" />}
                              {view.times && <ScheduledTimeBox entries={dayEntries} hours={(hasMgrTotal(m) ? totalH : prodH + checkH) + autoCheckH} tone="preservation" />}
                              {!hideBlock && (
                              <ShiftBlock tone={working ? 'preservation' : isHoliday ? 'holiday' : unav ? 'unavailable' : avail.length ? 'preferred' : null} edited={isOverride && prodH > 0}>
                                {prodH > 0 ? (
                                  <HoursGoalLines hours={prodH} ratio={m.ratio} unit="ord" showHours={view.hours} showOutput={view.output}
                                    hoursText={`${halfHour(prodH)}h press`} onHours={raw => updateDailyHours(m.id, di, raw)}
                                    hoursTitle={isOverride ? 'Changed for this day only — click to edit' : 'Following the standard weekly schedule — click to override just this day'} />
                                ) : (
                                <InlineNumber
                                  value=""
                                  step="0.5"
                                  title={isOverride ? 'Changed for this day only — click to edit' : 'Following the standard weekly schedule — click to override just this day'}
                                  onChange={raw => updateDailyHours(m.id, di, raw)}
                                  className="block w-full">
                                    <span className="block py-0.5">{isHoliday ? 'Holiday' : working ? (view.hours ? 'No press' : '') : unav ? 'Unavailable' : 'Available'}</span>
                                </InlineNumber>
                                )}
                                {view.checks && myChecks != null && (myChecks > 0 || share.isEdited(m.id)) && (
                                  myChecks === 0 ? (
                                    <button type="button" onClick={() => setCheckCount(m.id, di, null)}
                                      title="Checks removed for this day — click to go back to the automatic share"
                                      className="mt-0.5 block text-[10px] text-slate-400 hover:text-teal-700">No checks ↺</button>
                                  ) : (
                                    <div className="mt-0.5 flex items-center gap-0.5 rounded bg-teal-500/15 px-1 text-[10px] font-medium text-teal-800">
                                      <InlineNumber value={Math.round(myChecks * 10) / 10} step="1" onChange={v => setCheckCount(m.id, di, v)}
                                        title={share.isEdited(m.id)
                                          ? 'Checks set for this person — click to change'
                                          : `Even share of this day's ${share.total} checks across ${share.working} people — click to set a number`}
                                        className="flex-1 min-w-0">
                                        {share.isEdited(m.id) ? '' : '≈ '}{Math.round(myChecks)} checks · {round2(autoCheckH)}h
                                      </InlineNumber>
                                      <button type="button" onClick={() => setCheckCount(m.id, di, 0)} title="Remove checks for this person on this day"
                                        className="shrink-0 px-0.5 leading-none text-teal-700/60 hover:text-red-600">×</button>
                                    </div>
                                  )
                                )}
                                {view.checks && checkH > 0 && <InlineNumber value={checkH || ''} onChange={v => updateCheckHours(m.id, di, v)}
                                  title="Check hours — click to edit"
                                  className={`mt-0.5 inline-block rounded px-1 text-[10px] font-medium ${checkH > 0 ? 'bg-teal-500/15 text-teal-800' : 'text-slate-400'}`}>
                                  {halfHour(checkH)}h checks
                                </InlineNumber>}
                                {hasMgrTotal(m) && view.mgrTotal && (
                                  <InlineNumber value={totalH || ''} placeholder="total"
                                    title="Total hours (incl. managerial) — click to edit"
                                    onChange={v => {
                                      const newH = { ...mgrTotalDailyHours, [dailyKey]: [...(mgrTotalDailyHours[dailyKey] ?? Array(7).fill(0))] };
                                      newH[dailyKey][di] = v;
                                      onMgrTotalDailyHoursChange(newH);
                                    }}
                                    className="mt-0.5 block text-[10px] font-medium text-violet-700">
                                    {totalH > 0 ? `${halfHour(totalH)}h total` : '+ total'}
                                  </InlineNumber>
                                )}
                                {view.actuals && <ProductionActual value={preservationActuals.getCount(m.name, days[di].iso, 'preservation')} loading={preservationActuals.loading} unit=" bouq" drill={{ name: m.name, start: days[di].iso, end: days[di].iso, department: 'preservation' }} />}
                                <AvailabilityChips entries={avail} iso={days[di].iso} scheduled={working} list={unavailability} onChange={onUnavailabilityChange} />
                                {isHoliday && <div className="text-[10px] text-amber-700">holiday pay{hasRates && cost > 0 ? ` ${fmt$(cost)}` : ''}</div>}
                                {hoursOff > 0 && <div className="text-[10px] font-semibold text-red-500" title="Hours off on the Days off calendar">{hoursOff}h off</div>}
                              </ShiftBlock>
                              )}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2 text-center">
                          <div className="font-medium text-indigo-700">{round2(days.reduce((s, _, di) => s + presMemberDayOrders(m, di), 0))} ord</div>
                          {view.actuals && (
                            <ProductionActual
                              value={presMemberWeekActual(m.name)}
                              loading={preservationActuals.loading}
                              unit=" bouq"
                              drill={{ name: m.name, start: days[0].iso, end: days[days.length - 1].iso, department: 'preservation' }}
                            />
                          )}
                        </td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-slate-200 bg-slate-50 font-semibold">
                      <td className="sticky left-0 bg-slate-50 px-4 py-2 text-xs text-slate-600">Daily capacity</td>
                      {days.map((d, di) => {
                        const cap = dayTotals[di];
                        const dayCost = presTeamDayCost(di);
                        // h/ord ratio excludes managers entirely — neither their hours nor
                        // their capacity count toward it — while `cap` above stays the full
                        // team capacity.
                        let dayRatioHours = 0, dayRatioCap = 0;
                        team.forEach(m => {
                          if (m.isManager) return;
                          const weekIso = isoMonday(presThisWeekOffset);
                          const h = resolveDayHours(presDailyHours, `${weekIso}-${m.id}`, di, presRoster[m.id]?.standardWeeklyHours,
                            { weekIso, startDate: presRoster[m.id]?.startDate, endDate: presRoster[m.id]?.endDate, rules: presRoster[m.id]?.scheduleRules, daysOff: presRoster[m.id]?.daysOff, hoursOff: presRoster[m.id]?.hoursOff }, paidHolidays).hours;
                          dayRatioHours += h;
                          dayRatioCap += m.ratio > 0 ? h / m.ratio : 0;
                        });
                        const dayRatio = dayRatioCap > 0 ? dayRatioHours / dayRatioCap : null;
                        return (
                          <td key={di} className={`px-2 py-2 text-center ${paidHolidays.includes(d.iso) ? 'bg-amber-50/50' : di === 0 ? 'bg-indigo-50/50' : ''}`}>
                            <div className="text-indigo-700">{Math.round(cap * 100) / 100} ord</div>
                            {paidHolidays.includes(d.iso) && hasRates && dayCost > 0 && <div className="text-[10px] text-amber-600">{fmt$(dayCost)} paid</div>}
                            {(() => {
                              const checksData = checksOnDay(d.iso);
                              // Only Check 1 for now — Checks 2 and 3 are hidden until they have photo-based rules.
                              const checkHrsNeeded = (checksData.c1[0] * c1Mins) / 60;
                              const checkHrsScheduled = team.reduce((s, m) => s + (presCheckHours[`${isoMonday(presThisWeekOffset)}-${m.id}`]?.[di] ?? 0), 0);
                              if (checkHrsNeeded <= 0 && checkHrsScheduled <= 0) return null;
                              const checkDiff = checkHrsScheduled - checkHrsNeeded;
                              return (
                                <div className="flex flex-col items-center gap-0.5 border-t border-teal-100 mt-0.5 pt-0.5">
                                  <div className="text-[10px] text-teal-600 font-medium">
                                    {Math.round(checkHrsScheduled * 10) / 10}h chk
                                  </div>
                                  {checkHrsNeeded > 0 && (
                                    <div className={`text-[9px] font-medium ${checkDiff >= 0 ? 'text-green-600' : 'text-red-500'}`}>
                                      {checkDiff >= 0 ? '+' : ''}{Math.round(checkDiff * 10) / 10} vs {Math.round(checkHrsNeeded * 10) / 10}h need
                                    </div>
                                  )}
                                </div>
                              );
                            })()}
                            {dayRatio !== null && <div className="text-[10px] text-slate-500">{Math.round(dayRatio * 100) / 100} h/ord</div>}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2 text-center font-semibold text-indigo-700">{round2(dayTotals.reduce((s, v) => s + v, 0))} ord</td>
                    </tr>
                    {/* ── Actual received row ── */}
                    <tr className="bg-emerald-50/40 border-t border-slate-100">
                      <td className="sticky left-0 bg-emerald-50/40 px-4 py-1.5">
                        <div className="text-[10px] font-medium text-emerald-700">Actual received</div>
                        <div className="text-[9px] text-slate-400">bouquets delivered</div>
                      </td>
                      {days.map((d, di) => {
                        const hasVal = d.iso in dailyReceived;
                        const val = hasVal ? dailyReceived[d.iso] : '';
                        const isManual = (manualReceived[d.iso] ?? 0) > 0;
                        return (
                          <td key={di} className="px-2 py-1.5 text-center">
                            <input
                              type="number" min="0" placeholder="0"
                              value={val}
                              title={isManual ? 'Typed in — clear it (or set 0) to go back to the live count' : 'Live: orders that moved into Bouquet Received this day — type to override'}
                              onChange={e => setDailyReceived(d.iso, parseInt(e.target.value) || 0)}
                              className={`w-14 border border-emerald-200 rounded px-1.5 py-1 text-center text-[11px] bg-white focus:outline-none focus:ring-1 focus:ring-emerald-400 ${isManual ? 'text-emerald-800' : 'text-slate-500 italic'}`}
                            />
                            {hasVal && <div className="text-[8px] text-slate-400 mt-0.5">{isManual ? 'typed' : 'live'}</div>}
                          </td>
                        );
                      })}
                      <td className="px-3 py-1.5 text-center text-[11px] font-semibold text-emerald-800">
                        {days.reduce((s, d) => s + (Number(dailyReceived[d.iso]) || 0), 0) || ''}
                      </td>
                    </tr>
                    {/* ── Actual pressed row ── */}
                    <tr className="bg-emerald-50/20 border-t border-slate-100">
                      <td className="sticky left-0 bg-emerald-50/20 px-4 py-1.5">
                        <div className="text-[10px] font-medium text-emerald-700">Actual pressed</div>
                        <div className="text-[9px] text-slate-400">bouquet photo uploaded</div>
                      </td>
                      {days.map((d, di) => {
                        const n = liveCheckQueue?.pressed?.[d.iso];
                        return (
                          <td key={di} className="px-2 py-1.5 text-center text-[11px] text-emerald-800" title="Live: order products whose first bouquet photo was uploaded this day">
                            {n ? n : <span className="text-slate-200">—</span>}
                          </td>
                        );
                      })}
                      <td className="px-3 py-1.5 text-center text-[11px] font-semibold text-emerald-800">
                        {days.reduce((s, d) => s + (liveCheckQueue?.pressed?.[d.iso] ?? 0), 0) || ''}
                      </td>
                    </tr>
                    {/* ── Check load rows ── */}
                    {[
                      { label: 'Check 1', key: 'c1' as const, color: 'text-violet-600', bg: 'bg-violet-50/30', mins: c1Mins, min: c1Min, max: c1Max },
                      // Checks 2 and 3 hidden for now — they still count from auto-advanced
                      // statuses, which reads as everything overdue.
                    ].map(({ label, key, color, bg, mins, min, max }) => (
                      <tr key={key} className={`${bg} border-t border-slate-50`}>
                        <td className={`sticky left-0 ${bg} px-4 py-1.5`}>
                          <div className={`text-[10px] font-medium ${color}`}>{label}</div>
                          <div className="text-[9px] text-slate-400">
                            {liveCheckQueue ? `${key === 'c1' ? 'photo + 3 days' : key === 'c2' ? 'In Progress' : 'Almost Ready to Frame'} · ${mins} min ea` : `day ${min}–${max} · ${mins} min ea`}
                          </div>
                        </td>
                        {days.map((d, di) => {
                          const dow = new Date(d.iso + 'T12:00:00').getDay();
                          const isWeekend = dow === 0 || dow === 6;
                          if (isWeekend) return <td key={di} className="px-2 py-1.5 text-center"><span className="text-[10px] text-slate-100">—</span></td>;
                          const checks = checksOnDay(d.iso);
                          const [lo, hi] = checks[key];
                          const totalMins = lo * mins;
                          const srcForKey = checks.sources.filter(s => s.checks.includes(key));
                          const fmtSrc = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
                          return (
                            <td key={di} className="px-2 py-1.5 text-center">
                              {lo > 0 ? (
                                <div className="flex flex-col items-center gap-0.5">
                                  {srcForKey.map(s => (
                                    <div key={s.srcIso} className="flex flex-col items-center">
                                      <span className="text-[9px] text-slate-400">from {fmtSrc(s.srcIso)}</span>
                                      {s.snapped && (
                                        <span className="text-[8px] text-amber-500" title="Fell on weekend — moved to nearest weekday">
                                          * moved from weekend
                                        </span>
                                      )}
                                    </div>
                                  ))}
                                  <span className={`text-[11px] font-semibold ${color}`}>
                                    {lo === hi ? lo : `${lo}–${hi}`}
                                  </span>
                                  {(checks.live?.[key] ?? 0) > 0 && (
                                    <span className="text-[9px] font-medium text-red-500" title="Already past their due day in the app — counted on today">
                                      incl. {checks.live![key]} overdue
                                    </span>
                                  )}
                                  <span className="text-[9px] text-slate-400">{Math.round(totalMins)} min</span>
                                </div>
                              ) : (
                                <span className="text-[10px] text-slate-200">—</span>
                              )}
                            </td>
                          );
                        })}
                        <td />
                      </tr>
                    ))}
                    <tr className="border-t-2 border-sky-200 bg-sky-50/60 font-semibold">
                      <td className="sticky left-0 bg-sky-50 px-4 py-2 text-xs text-sky-800">
                        <div>Actual total</div>
                        <div className="text-[9px] font-normal text-sky-600">MT production</div>
                      </td>
                      {days.map((day, di) => (
                        <td key={day.iso} className="px-2 py-2 text-center">
                          <ProductionActual
                            value={sumActuals(team.map(member => preservationActuals.getCount(member.name, day.iso, 'preservation')))}
                            loading={preservationActuals.loading}
                            unit=" bouq"
                          />
                        </td>
                      ))}
                      <td className="px-3 py-2 text-center">
                        <ProductionActual value={sumActuals(team.map(member => presMemberWeekActual(member.name)))} loading={preservationActuals.loading} unit=" bouq" />
                      </td>
                    </tr>
                    {hasRates && (
                      <PlannedActualCpoRow
                        days={days}
                        dayCost={presTeamDayCost}
                        plannedOutput={di => dayTotals[di]}
                        actualOutput={di => sumActuals(team.map(member => preservationActuals.getCount(member.name, days[di].iso, 'preservation')))}
                        dayCellClass={di => paidHolidays.includes(days[di].iso) ? 'bg-amber-50/50' : di === 0 ? 'bg-indigo-50/30' : ''}
                      />
                    )}
                  </tbody>
                </table>
              </div>
            </div>
        </div>
      )}

      {/* ── WEEKLY SCHEDULE TAB ── */}
      {presTab === 'schedule' && (
        <div className="space-y-3">
          <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
                <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 flex-wrap gap-2">
                  <div className="flex items-center gap-3">
                    <h3 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.hoursPerMember">Hours per team member per week</HelpTip></h3>
                    {weeklyShopifyLoading && <span className="text-xs text-slate-400 italic">Loading event data…</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    <InputModeToggle mode={presInputMode} onChange={setPresInputMode} unitLabel="Frames" />
                    <button onClick={() => setWeekOffset(Math.max(0, weekOffset - WINDOW))} disabled={weekOffset === 0}
                      className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">← Prev</button>
                    <span className="text-xs text-slate-400">
                      {getWeekLabel(weekOffset)} – {getWeekLabel(weekOffset + WINDOW - 1)}
                    </span>
                    <button onClick={() => setWeekOffset(Math.min(WEEKS - WINDOW, weekOffset + WINDOW))} disabled={weekOffset + WINDOW >= WEEKS}
                      className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">Next →</button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-full text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-100">
                        <th className="sticky left-0 bg-slate-50 px-4 py-2 text-left font-medium text-slate-500 whitespace-nowrap min-w-[140px]">Team member</th>
                        {windowWeeks.map(w => (
                          <th key={w} className="px-1 py-2 text-center font-medium text-slate-500 whitespace-nowrap min-w-[110px]">
                            <WeekHead label={getWeekLabel(w)} now={w === 0} />
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {team.map((m, mi) => (
                        <tr key={m.id} {...presRowDrag.rowProps(m.id)} className={`border-b border-slate-50 ${presRowDrag.isOver(m.id) ? 'bg-sky-50' : mi % 2 === 0 ? '' : 'bg-slate-50/40'}`}>
                          <td {...presRowDrag.handleProps(m.id)} className={`sticky left-0 z-10 cursor-grab ${presRowDrag.isOver(m.id) ? 'bg-sky-50' : mi % 2 === 0 ? 'bg-white' : 'bg-slate-50'} px-4 py-2 whitespace-nowrap`}>
                            <PersonCell name={m.name} grip>
                              <MemberTierBadges name={m.name} location={location} dept="Preservation" fallbackRole={m.role} fallbackIsManager={m.isManager} />
                            </PersonCell>
                          </td>
                          {windowWeeks.map(w => {
                            const weekIso = isoMonday(w);
                            const { hours: prodH, payHours: payH } = resolveWeekHoursBoth({
                              dailyMap: presDailyHours, weekKey: `${weekIso}-${m.id}`,
                              legacyWeeklyValue: m.hours[weekIso],
                              standardWeeklyHours: presRoster[m.id]?.standardWeeklyHours,
                              hardcodedDefault: m.defaultHrs,
                              employment: { weekIso, startDate: presRoster[m.id]?.startDate, endDate: presRoster[m.id]?.endDate, rules: presRoster[m.id]?.scheduleRules, daysOff: presRoster[m.id]?.daysOff, hoursOff: presRoster[m.id]?.hoursOff }, holidays: paidHolidays,
                            });
                            const totalH = m.isManager ? resolvePresMgrTotalWeekHours(w, m.id, payH) : payH;
                            const orders = m.ratio > 0 ? prodH / m.ratio : 0;
                            const cost = m.payType === 'salary' ? (m.annualSalary / 52) : totalH * m.rate;
                            const cpo = (!m.isManager || canSeeManagerCPO(m.name)) && orders > 0 && cost > 0 ? cost / orders : null;
                            return (
                              <td key={w} className="p-1 align-top">
                                <WeekCell tone="preservation" mode={presInputMode} hours={prodH} output={orders} outputUnit="orders"
                                  totalHours={m.isManager ? totalH : undefined} paidHours={m.isManager ? undefined : payH}
                                  cpo={cpo !== null ? fmt$(cpo) : null} />
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                      {/* Week totals row */}
                      <tr className="border-t-2 border-slate-200 bg-slate-50 font-semibold">
                        <td className="sticky left-0 bg-slate-50 px-4 py-2 text-xs text-slate-600">Week total</td>
                        {windowWeeks.map(w => {
                          const weekIso = isoMonday(w);
                          const totalCost = team.reduce((s, m) => {
                            const { hours: prodH, payHours: payH } = resolveWeekHoursBoth({
                              dailyMap: presDailyHours, weekKey: `${weekIso}-${m.id}`,
                              legacyWeeklyValue: m.hours[weekIso],
                              standardWeeklyHours: presRoster[m.id]?.standardWeeklyHours,
                              hardcodedDefault: m.defaultHrs,
                              employment: { weekIso, startDate: presRoster[m.id]?.startDate, endDate: presRoster[m.id]?.endDate, rules: presRoster[m.id]?.scheduleRules, daysOff: presRoster[m.id]?.daysOff, hoursOff: presRoster[m.id]?.hoursOff }, holidays: paidHolidays,
                            });
                            const totalH = m.isManager ? resolvePresMgrTotalWeekHours(w, m.id, payH) : payH;
                            return s + (m.payType === 'salary' ? m.annualSalary / 52 : totalH * m.rate);
                          }, 0);
                          const totalCPO = weeklyTotals[w] > 0 && totalCost > 0 ? totalCost / weeklyTotals[w] : null;
                          return (
                            <td key={w} className={`px-2 py-2 text-center ${w === 0 ? 'bg-indigo-50/50' : ''}`}>
                              <div className="text-indigo-700">{round2(weeklyTotals[w])} ord</div>
                              {totalCPO !== null && <div className="text-amber-600 text-[10px]">{fmt$(totalCPO)}</div>}
                            </td>
                          );
                        })}
                      </tr>
                      {/* Shopify bookings row — display only */}
                      <tr className="bg-slate-50/50">
                        <td className="sticky left-0 bg-slate-50/50 px-4 py-1.5 text-[10px] text-slate-400">
                          Shopify bookings
                        </td>
                        {windowWeeks.map(w => {
                          const weekIso = isoMonday(w);
                          const shopify = weeklyShopify[weekIso];
                          const defaultVal = shopify ? shopify[locKey] : null;
                          const override = weekOverrides[weekIso];
                          const displayVal = override ? override[locKey] : defaultVal;
                          return (
                            <td key={w} className="px-2 py-1.5 text-center">
                              <div className="flex flex-col items-center gap-0.5">
                                <input
                                  type="number" min="0" placeholder="—"
                                  value={override ? override[locKey] : ''}
                                  onChange={e => {
                                    const val = parseInt(e.target.value);
                                    const newOverrides = { ...weekOverrides };
                                    if (isNaN(val)) {
                                      delete newOverrides[weekIso];
                                    } else {
                                      newOverrides[weekIso] = {
                                        ut: location === 'Utah'    ? val : (weekOverrides[weekIso]?.ut ?? defaultVal ?? 0),
                                        ga: location === 'Georgia' ? val : (weekOverrides[weekIso]?.ga ?? defaultVal ?? 0),
                                      };
                                    }
                                    onPresSettingsChange({ ...presSettings, weekOverrides: newOverrides });
                                  }}
                                  className="w-14 border border-slate-200 rounded px-1 py-0.5 text-center text-[11px] text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-rose-300"
                                  title="Override Shopify booking estimate. Leave blank to use Shopify default."
                                />
                                {defaultVal !== null && override && (
                                  <span className="text-[9px] text-slate-300" title="Shopify default">
                                    def: {defaultVal}
                                  </span>
                                )}
                                {displayVal !== null && displayVal !== undefined && (
                                  <span className="text-[9px] text-slate-400">{displayVal}</span>
                                )}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                      {/* Design bouquets received row — drives staffing check */}
                      <tr className="bg-indigo-50/30">
                        <td className="sticky left-0 bg-indigo-50/30 px-4 py-1.5 text-[10px] text-indigo-500 font-medium">
                          Bouquets received est.
                        </td>
                        {windowWeeks.map(w => {
                          // Same manual-override → last-year×multiplier → avgIntake
                          // fallback chain as the Staffing Check tab's `demand` and
                          // Design's Queue & Turnaround — reading the raw
                          // weeklyEstimates override map here (as this row used to)
                          // meant every week without an explicit manual override
                          // showed "—", even though those other tabs already had a
                          // perfectly good projected number for the same week.
                          const designEstimate = bouquetsReceivedByWeek[w];
                          const isUnderstaffed = weeklyTotals[w] < designEstimate;
                          return (
                            <td key={w} className="px-2 py-1.5 text-center">
                              <div className="flex flex-col items-center gap-0.5">
                                <span className="text-[11px] font-medium text-indigo-600">{designEstimate}</span>
                                <div className={`text-[10px] font-medium ${!isUnderstaffed ? 'text-green-600' : 'text-red-500'}`}>
                                  {!isUnderstaffed ? '✓' : `${round2(designEstimate - weeklyTotals[w])} short`}
                                </div>
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
              <p className="text-xs text-slate-400">Right-click any hours cell to apply that value to all 52 weeks for that team member.</p>
            </div>
      )}

      {/* ── STAFFING CHECK TAB ── */}
      {presTab === 'queue' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-100 rounded-xl p-5">
            <div className="flex items-start justify-between gap-2 flex-wrap mb-1">
              <h2 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.staffingCheck">Weekly staffing check — are we staffed for what&apos;s arriving?</HelpTip></h2>
            </div>
            <p className="text-xs text-slate-400 mb-4">
              Preservation shouldn&apos;t carry a backlog — whatever&apos;s estimated to arrive in a week should get preserved that same week.
              Each row compares that week&apos;s scheduled capacity against its own bouquet estimate (same numbers as Design&apos;s &quot;Bouquets received&quot; column).
              On-call support is one-off help for a single overloaded week — it does not carry into later weeks.
            </p>
            <div className="overflow-x-auto -mx-1">
              <table className="min-w-full text-xs border-separate" style={{ borderSpacing: 0 }}>
                <thead>
                  <tr className="text-slate-400">
                    <th className="text-left font-medium px-2 py-1.5 sticky left-0 bg-white whitespace-nowrap">Week</th>
                    <th className="text-left font-medium px-2 py-1.5 whitespace-nowrap"><HelpTip id="sched.bouquetsEst">Bouquets received (est.)</HelpTip></th>
                    <th className="text-left font-medium px-2 py-1.5 whitespace-nowrap">On-call support</th>
                    <th className="text-left font-medium px-2 py-1.5 whitespace-nowrap">Preservation hours</th>
                    <th className="text-left font-medium px-2 py-1.5 min-w-[220px]">Staffing</th>
                    <th className="text-left font-medium px-2 py-1.5 whitespace-nowrap border-l border-slate-100"><HelpTip id="sched.flow.hoursNeeded">Hours needed</HelpTip></th>
                    <th className="text-left font-medium px-2 py-1.5 whitespace-nowrap">Over / short</th>
                    <th className="text-left font-medium px-2 py-1.5 whitespace-nowrap">Capacity used</th>
                    <th className="text-left font-medium px-2 py-1.5 whitespace-nowrap"><HelpTip id="sched.flow.carry">Carry → next wk</HelpTip></th>
                    <th className="text-left font-medium px-2 py-1.5 whitespace-nowrap"><HelpTip id="sched.flow.dots">Mon–Fri</HelpTip></th>
                  </tr>
                </thead>
                <tbody>
                  {presStaffingPlan.scheduledCapacity.map((schedCap, w) => {
                    const demand      = bouquetsReceivedByWeek[w];
                    const plannedCap  = presStaffingPlan.plannedCapacity[w];
                    const schedStatus = preservationStaffingStatus(schedCap, demand);
                    const planStatus  = preservationStaffingStatus(plannedCap, demand);
                    const weekIso     = isoMonday(w);
                    const scheduledH  = presStaffingPlan.scheduledHours[w];
                    const plannedH    = presStaffingPlan.plannedHours[w];
                    const onCallH     = presStaffingPlan.onCallHoursByWeek[w];
                    return (
                      <tr key={w} className={`border-b border-slate-50 align-top ${w % 2 === 0 ? '' : 'bg-slate-50/40'}`}>
                        <td className="px-2 py-2 sticky left-0 bg-inherit whitespace-nowrap text-slate-500">
                          {getWeekLabel(w)} <span className="text-slate-300">wk{getISOWeekNumber(weekIso)}</span>
                          {w === 0 && <span className="ml-1 text-[9px] bg-indigo-100 text-indigo-600 rounded px-1">now</span>}
                        </td>
                        <td className="px-2 py-2 whitespace-nowrap text-slate-600">
                          {Math.round(demand)} bq
                          {(() => {
                            const src = bouquetsEstimateSourceByWeek[w];
                            if (src?.kind === 'manual') return <div className="text-[10px] text-amber-600" title="Typed in on Design's Queue & Turnaround — the growth formula isn't applied">manual override</div>;
                            if (src?.kind === 'average') return <div className="text-[10px] text-slate-400" title="No company intake for the same week last year, so the average intake is used">avg intake</div>;
                            if (src?.kind !== 'projected') return null;
                            return (
                              <div className="mt-0.5 space-y-0.5 text-[10px] leading-tight"
                                title={`Company same week last year ${Math.round(src.companyLastYear)} × ${src.multiplier.toFixed(2)} growth × ${src.locationPct.toFixed(0)}% to ${location} — set on the Growth & Distribution tab`}>
                                <div className="text-slate-500">
                                  ×{src.multiplier.toFixed(2)} growth
                                  <span className="text-slate-300"> {src.multiplierIsDefault ? 'rolling' : 'set'}</span>
                                </div>
                                <div className="text-slate-500">
                                  {src.locationPct.toFixed(0)}% {location === 'Utah' ? 'UT' : 'GA'} distribution
                                  <span className="text-slate-300"> {src.pctIsManual ? 'set' : 'suggested'}</span>
                                </div>
                                <div className="text-slate-300">co. LY {Math.round(src.companyLastYear)}</div>
                              </div>
                            );
                          })()}
                        </td>
                        <td className="px-2 py-2">
                          <div className="flex items-center gap-1">
                            <input
                              type="number" min="0" step="1" placeholder="0"
                              value={presNewHireHours[weekIso] ?? ''}
                              onChange={e => setPresOnCallHours(weekIso, parseFloat(e.target.value) || 0)}
                              className="w-14 border border-slate-200 rounded px-1.5 py-0.5 text-center text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-emerald-300"
                              title="Hours called in just for this week — doesn't carry into other weeks"
                            />
                            <span className="text-[10px] text-slate-300">h, this wk only</span>
                          </div>
                          {onCallH > 0 && (
                            <div className="text-[10px] text-emerald-600 mt-0.5 whitespace-nowrap">+{Math.round(onCallH / PRES_NEW_HIRE_RATIO)} bq capacity</div>
                          )}
                        </td>
                        <td className="px-2 py-2 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="text-slate-400 w-14 shrink-0">Scheduled</span>
                            <span className="text-slate-700 font-medium">{Math.round(scheduledH)}h</span>
                          </div>
                          <div className="flex items-center gap-1.5 mt-1">
                            <span className="text-emerald-600 w-14 shrink-0">Planned</span>
                            <span className="text-emerald-700 font-medium">{Math.round(plannedH)}h</span>
                          </div>
                        </td>
                        <td className="px-2 py-2">
                          <div className="space-y-1.5">
                            <div className={`flex items-center gap-1.5 border rounded px-2 py-1 ${schedStatus.bg} ${schedStatus.border}`}>
                              <span className="text-[10px] text-slate-400 w-14 shrink-0">Scheduled</span>
                              <span className={`text-[10px] font-medium ${schedStatus.text}`}>{schedStatus.label}</span>
                            </div>
                            <div className={`flex items-center gap-1.5 border rounded px-2 py-1 ${planStatus.bg} ${planStatus.border}`}>
                              <span className="text-[10px] text-slate-400 w-14 shrink-0">Planned</span>
                              <span className={`text-[10px] font-semibold ${planStatus.text}`}>{planStatus.label}</span>
                            </div>
                          </div>
                        </td>
                        {(() => {
                          const flow = presFlowWeeks[w];
                          if (!flow) return <td colSpan={5} />;
                          const short = flow.overShort < -0.05;
                          return (
                            <>
                              <td className="px-2 py-2 whitespace-nowrap text-slate-600 border-l border-slate-100">
                                {Math.round(flow.hoursNeeded)}h
                                {flow.carryIn > 0.5 && <div className="text-[10px] text-slate-400">incl. {Math.round(flow.carryIn)} carried in</div>}
                              </td>
                              <td className={`px-2 py-2 whitespace-nowrap font-medium ${short ? 'text-red-600' : 'text-green-700'}`}>
                                {short ? '' : '+'}{Math.round(flow.overShort * 10) / 10}h
                              </td>
                              <td className="px-2 py-2 whitespace-nowrap text-slate-600">
                                {flow.capacityUsed === null ? '—' : `${Math.round(flow.capacityUsed * 100)}%`}
                              </td>
                              <td className={`px-2 py-2 whitespace-nowrap ${flow.carryOut > 0.5 ? 'text-amber-600 font-medium' : 'text-slate-400'}`}>
                                {flow.carryOut > 0.5 ? `${Math.round(flow.carryOut)} bq` : '—'}
                              </td>
                              <td className="px-2 py-2 whitespace-nowrap">
                                <button type="button" onClick={() => { setFlowOffset(w); setPresTab('flow'); }} title="Open this week on the Daily Flow tab">
                                  <TurnaroundDots days={flow.days.slice(0, 5)} />
                                </button>
                              </td>
                            </>
                          );
                        })()}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex gap-4 mt-4 pt-3 border-t border-slate-100 flex-wrap">
              <span className="text-[10px] text-slate-500">Bouquets received: same estimate shown on Design&apos;s Queue &amp; Turnaround tab — edit it there, it updates here too.</span>
              <span className="text-[10px] text-slate-500 border-l border-slate-200 pl-4">Preservation hours: Scheduled = the real 52-week planner. Planned = Scheduled + any on-call support above.</span>
              <span className="flex items-center gap-1.5 text-[10px] text-slate-500 border-l border-slate-200 pl-4"><span className="w-2.5 h-2.5 rounded-full bg-green-400 inline-block" /> correctly staffed</span>
              <span className="flex items-center gap-1.5 text-[10px] text-slate-500"><span className="w-2.5 h-2.5 rounded-full bg-red-400 inline-block" /> understaffed</span>
              <span className="flex items-center gap-1.5 text-[10px] text-slate-500"><span className="w-2.5 h-2.5 rounded-full bg-amber-400 inline-block" /> overstaffed (&gt;{Math.round(PRES_OVERSTAFF_PCT * 100)}% over)</span>
              <span className="text-[10px] text-slate-500 border-l border-slate-200 pl-4">
                Hours needed → Mon–Fri: the Daily Flow tab&apos;s day-by-day math on scheduled hours, with Friday&apos;s leftover carried into the next week.
                Dots: green on target, amber using day 2, red past 2 days. Click them to open that week.
              </span>
            </div>
          </div>
        </div>
      )}

      {/* ── DAILY FLOW TAB ── */}
      {presTab === 'flow' && (
        <PreservationFlowTab
          location={location}
          weeks={presFlowWeeks}
          offset={flowOffset}
          onOffsetChange={setFlowOffset}
          dayPcts={flowDayPcts}
          onDayPctsChange={pcts => onPresSettingsChange({ ...presSettings, flowDayPcts: pcts })}
          onCarryInChange={setFlowCarryIn}
        />
      )}

      {/* ── HISTORICALS TAB ── */}
      {presTab === 'historicals' && userRole !== 'viewer' && (
        <HistoricalsSection
          department="preservation"
          location={location}
          members={team.map(m => ({ id: m.id, name: m.name, payType: m.payType ?? 'hourly', hourlyRate: m.rate, annualSalary: m.annualSalary ?? 0, isManager: m.isManager, excludeFromCPO: (m as {excludeFromCPO?:boolean}).excludeFromCPO }))}
          ordersLabel="bouquets"
          presActuals={presActuals}
          onReceivedSaved={onReceivedSaved}
          canSeeManagerCPO={canSeeManagerCPO}
        />
      )}
    </div>
  );
}

// ─── FulfillmentSection ────────────────────────────────────────────────────────

function FulfillmentSection({ location, fulfillmentQueue, countsLoading, teamActuals, onActualsSaved,
  ffHours, ffRoster, mgrTotalHours, mgrTotalDailyHours, onFfHoursChange, onFfRosterChange, onMgrTotalHoursChange, onMgrTotalDailyHoursChange, employeeRates = {},
  ffDailyHoursProp, onFfDailyHoursChange, canViewCPO = true, userRole = 'admin', canSeeManagerCPO = () => false,
  ffNewHireHours, onFfNewHireHoursChange, ffCohortIntake,
  fullPipelineRemaining, ffStaffingByWeek, paidHolidays, unavailability, onUnavailabilityChange, readOnly = false }: {
  /** This location can't be edited by the viewer: roster shows view-only. */
  readOnly?:       boolean;
  location:        'Utah' | 'Georgia';
  fulfillmentQueue: number;
  countsLoading:   boolean;
  teamActuals:     { department: string; week_of: string; member_name: string; actual_hours: number; actual_orders: number }[];
  onActualsSaved:  () => void;
  ffHours:              Record<string, Record<string, number>>;
  ffRoster:             Record<string, { ratio: number; rate: number; name: string; payType?: 'hourly'|'salary'; annualSalary?: number; _removed?: boolean; _order?: number; standardWeeklyHours?: number[]; standardTotalWeeklyHours?: number[]; startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> }>;
  mgrTotalHours:        Record<string, Record<string, number>>;
  mgrTotalDailyHours:   DailyHoursMap;
  onFfHoursChange:      (h: Record<string, Record<string, number>>) => void;
  onFfRosterChange:     (r: Record<string, { ratio: number; rate: number; name: string; payType?: 'hourly'|'salary'; annualSalary?: number; standardWeeklyHours?: number[]; standardTotalWeeklyHours?: number[]; startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> }>) => void;
  onMgrTotalHoursChange:(h: Record<string, Record<string, number>>) => void;
  onMgrTotalDailyHoursChange: (h: DailyHoursMap) => void;
  employeeRates?:        Record<string, { hourlyRate: number; annualSalary: number; payType: 'hourly'|'salary' }>;
  ffDailyHoursProp?:     DailyHoursMap;
  onFfDailyHoursChange?: (h: DailyHoursMap) => void;
  canViewCPO?:           boolean;
  userRole?:             string;
  canSeeManagerCPO?:     (name: string) => boolean;
  ffNewHireHours:        Record<string, number>;
  onFfNewHireHoursChange:(h: Record<string, number>) => void;
  // Cohorts that have already left Design — the pool Fulfillment's own
  // "Weeks remaining until fulfilled" table walks through.
  ffCohortIntake: { totalDesigned: number; alreadyFulfilled: number; ffQueueCohorts: { weekOf: string; count: number; remaining: number }[] };
  // Computed once at the SchedulePage level (not locally) so this table and
  // Design's own "Total w/ fulfillment" column can never disagree — see the
  // fullPipelineRemaining definition up there for the full reasoning.
  paidHolidays: string[];
  unavailability: UnavailabilityEntry[];
  onUnavailabilityChange: (next: UnavailabilityEntry[]) => void;
  // Week-by-week orders available vs. scheduled capacity — the overstaffing
  // read the turnaround columns can't give once they hit "~0 wks".
  ffStaffingByWeek: FfStaffingWeek[];
  fullPipelineRemaining: {
    weekOf: string; count: number;
    stage: 'fulfilled' | 'in_fulfillment' | 'in_design_queue' | 'still_drying' | 'not_yet_received' | 'partially_designed';
    weeksFromNow: number | null;
    weeksFromNowPlanned: number | null;
    weeksInFulfillment: number | null;
    designCompleteWeek: number | null;
    ffOnlyWeeks: number | null;
    totalFulfillmentWeeks: number | null;
    totalFulfillmentWeeksPlanned: number | null;
    weeksElapsed: number;
    designedCount: number | null;
    queuedCount: number | null;
  }[];
}) {
  const [showAvail] = useShowAvailability();
  const view = useGridView();
  const [ffTab,      setFfTab]      = useState<'thisweek' | 'schedule' | 'queue' | 'historicals'>('thisweek');
  const [ffInputMode, setFfInputMode] = useState<InputMode>('hours');
  const [ffThisWeekOffset, setFfThisWeekOffset] = useState(0);
  const ffSel = useCellSelection(`${location}-${ffThisWeekOffset}`);
  const maxFfThisWeekOffset = WEEKS - 1;
  const [ffDailyHours, setFfDailyHours] = useState<DailyHoursMap>(ffDailyHoursProp ?? {});
  useEffect(() => { if (ffDailyHoursProp && Object.keys(ffDailyHoursProp).length > 0) setFfDailyHours(ffDailyHoursProp); }, [JSON.stringify(ffDailyHoursProp)]); // eslint-disable-line react-hooks/exhaustive-deps
  const [showRoster, setShowRoster] = useState(false);
  const [weekOffset, setWeekOffset] = useState(0);

  // Merge persisted roster + hours over defaults
  const defaultTeam = location === 'Utah' ? UTAH_FULFILLMENT_TEAM : GEORGIA_FULFILLMENT_TEAM;
  // `includeRemoved: true` returns everyone who's ever been on the roster
  // (including soft-deleted members) — used only for historicals, so past
  // scheduled-hours/goal data doesn't vanish when someone leaves.
  const buildFfTeam = (includeRemoved: boolean): (Omit<FfTeamMember, 'hours'> & { hours: Record<string, number>; defaultHrs: number })[] => {
    const base = defaultTeam
      .filter(m => includeRemoved || !ffRoster[m.id]?._removed)
      .map(m => {
        const roster = ffRoster[m.id];
        const hours  = ffHours[m.id] ?? {};
        return { ...m, ratio: roster?.ratio ?? m.ratio, rate: roster?.rate > 0 ? roster.rate : (employeeRates[roster?.name ?? m.name]?.hourlyRate ?? m.rate), name: roster?.name ?? m.name,
          payType: roster?.payType ?? 'hourly' as const,
          annualSalary: roster?.annualSalary ?? 0, hours, defaultHrs: m.hours[0] ?? 0,
          role: (roster as {role?: FfTeamMember['role']})?.role ?? m.role, isManager: (roster as {isManager?: boolean})?.isManager ?? m.isManager };
      });
    const defaultIds = new Set(defaultTeam.map(m => m.id));
    Object.entries(ffRoster).forEach(([id, r]) => {
      if (!defaultIds.has(id) && (includeRemoved || !r._removed)) {
        base.push({ id, name: r.name ?? 'New Member', ratio: r.ratio ?? 1.0, pay: 'hourly' as const,
          payType: r.payType ?? 'hourly' as const, annualSalary: r.annualSalary ?? 0,
        rate: r.rate > 0 ? r.rate : (employeeRates[r.name]?.hourlyRate ?? 0), hours: ffHours[id] ?? {}, defaultHrs: 0,
        role: (r as {role?: FfTeamMember['role']}).role, isManager: (r as {isManager?: boolean}).isManager });
      }
    });
    return sortByRosterOrder(base.filter(m => !isNonProductionStaff(m.name)), ffRoster);
  };
  const team = buildFfTeam(false);
  function reorderFfTeam(newOrder: string[]) {
    const newRoster = { ...ffRoster };
    newOrder.forEach((id, i) => {
      const m = team.find(x => x.id === id);
      newRoster[id] = { ...(newRoster[id] ?? { ratio: m?.ratio ?? 1, rate: 0, name: m?.name ?? '' }), _order: i };
    });
    onFfRosterChange(newRoster);
  }
  const ffRowDrag = useRowDrag(team, reorderFfTeam);
  const fullTeam = buildFfTeam(true);
  const ffActualDays = getWeekdays(ffThisWeekOffset);
  const fulfillmentActuals = useProductionAssignmentCounts({
    names: team.map(member => member.name),
    dates: ffActualDays.map(day => day.iso),
    enabled: ffTab === 'thisweek',
  });

  // Real actuals-derived backlog figure — used both in the queue table's
  // description text and (at the SchedulePage level) as the shared pipeline
  // backlog. NOT the live fulfillmentQueue PF-status snapshot — a live status
  // count answers a different question (current order state) than the FIFO
  // backlog derived from actual throughput, and the two easily disagree
  // (verified: differed by 3-4x on real data).
  const ffDerivedBacklog = ffCohortIntake.totalDesigned - ffCohortIntake.alreadyFulfilled;

  // ── Hiring / what-if plan ────────────────────────────────────────────────────
  // The only manager-editable lever on the hiring strip: a hypothetical new
  // hire's hours/wk, carried forward once they'd start. Its effect on
  // turnaround is computed at the SchedulePage level (ffPlanCapacityByWeekForPipeline
  // / ffPlanTurnaroundForPipeline) so the merged queue table's Planned column
  // and this running total can't disagree — this just tracks the running
  // hours total for display.
  const ffHiringPlan = useMemo(() => {
    let cumulativeHireHours = 0;
    const hireHoursByWeek: number[] = [];
    for (let w = 0; w < WEEKS; w++) {
      cumulativeHireHours += ffNewHireHours[isoMonday(w)] ?? 0;
      hireHoursByWeek.push(cumulativeHireHours);
    }
    return { hireHoursByWeek };
  }, [ffNewHireHours]);

  const [showDoneFfCohorts, setShowDoneFfCohorts] = useState(false);

  function setFfNewHireHours(weekIso: string, hours: number) {
    const next = { ...ffNewHireHours };
    if (hours !== 0) next[weekIso] = hours; else delete next[weekIso];
    onFfNewHireHoursChange(next);
  }

  function handleAddFfMember() {
    const id = `${location.toLowerCase()}-f-${Date.now()}`;
    onFfRosterChange({ ...ffRoster, [id]: { ratio: 1.0, rate: 0, name: 'New Member' } });
    onFfHoursChange({ ...ffHours, [id]: {} });
  }
  function handleRestoreFfMember(id: string) {
    if (!ffRoster[id]) return;
    const newRoster = { ...ffRoster };
    newRoster[id] = { ...newRoster[id], _removed: false };
    onFfRosterChange(newRoster);
  }
  function handleRemoveFfMember(id: string) {
    // Soft-delete: mark as removed so they drop off the active roster, but
    // keep their roster entry and scheduledHours intact for historicals.
    const newRoster = { ...ffRoster };
    const existing = newRoster[id] ?? team.find(m => m.id === id) ?? { ratio: 1, rate: 0, name: '' };
    newRoster[id] = { ...existing, _removed: true };
    onFfRosterChange(newRoster);
  }
  function updateFfRosterName(id: string, name: string) {
    const existing = ffRoster[id] ?? { ratio: 1.0, rate: 0, name: 'New Member' };
    onFfRosterChange({ ...ffRoster, [id]: { ...existing, name } });
  }

  // Same idea as Design's resolveMgrTotalWeekHours: a day's fallback is that
  // day's already-resolved PAY hours, not a flat template.
  function resolveFfMgrTotalWeekHours(weekIdx: number, memberId: string, payHrs: number): number {
    const weekIso = isoMonday(weekIdx);
    const weekKey = `${weekIso}-${memberId}`;
    const employment = { weekIso, startDate: ffRoster[memberId]?.startDate, endDate: ffRoster[memberId]?.endDate, rules: ffRoster[memberId]?.scheduleRules, daysOff: ffRoster[memberId]?.daysOff, hoursOff: ffRoster[memberId]?.hoursOff };
    const totalTemplate = ffRoster[memberId]?.standardTotalWeeklyHours;
    const dailyOverrides = mgrTotalDailyHours[weekKey];
    if (dailyOverrides !== undefined) {
      let sum = 0;
      for (let day = 0; day < 7; day++) {
        const override = dailyOverrides[day];
        sum += override != null ? override
          : totalTemplate ? applyTimeOff(totalTemplate[day] ?? 0, day, employment)
          : resolveDayHours(ffDailyHours, `${weekIso}-${memberId}`, day, ffRoster[memberId]?.standardWeeklyHours, employment, paidHolidays).payHours;
      }
      return sum;
    }
    if (mgrTotalHours[memberId]?.[weekIso] !== undefined) return mgrTotalHours[memberId][weekIso];
    if (totalTemplate) return resolveWeekHours({ dailyMap: {}, weekKey, standardWeeklyHours: totalTemplate, employment: { ...employment, rules: undefined } });
    return payHrs;
  }
  function updateRoster(mi: number, field: 'ratio' | 'rate' | 'payType' | 'annualSalary' | 'role' | 'startDate' | 'endDate', val: number | string) {
    const id = team[mi]?.id;
    if (!id) return;
    const existing = ffRoster[id] ?? { ratio: team[mi].ratio, rate: team[mi].rate, name: team[mi].name, payType: 'hourly' as const, annualSalary: 0 };
    onFfRosterChange({ ...ffRoster, [id]: { ...existing, [field]: val } });
  }
  function updateFfRules(id: string, rules: ScheduleRule[]) {
    const existing = ffRoster[id] ?? { ratio: 1.0, rate: 0, name: '' };
    onFfRosterChange({ ...ffRoster, [id]: { ...existing, scheduleRules: rules } });
  }
  function updateFfTemplate(id: string, dayIdx: number, value: number) {
    const existing = ffRoster[id] ?? { ratio: 1.0, rate: 0, name: '' };
    const prevTemplate = existing.standardWeeklyHours ?? [0, 0, 0, 0, 0, 0, 0];
    const nextTemplate = prevTemplate.map((h, j) => j === dayIdx ? value : h);
    onFfRosterChange({ ...ffRoster, [id]: { ...existing, standardWeeklyHours: nextTemplate } });

    // Legacy per-week values (ffHours) predate the standard-schedule template
    // and outrank it in resolveWeekHours — nothing in the current UI writes
    // new ones, so any that remain on a future week are stale pre-template
    // leftovers silently shadowing whatever the template says. Release just
    // those (current week forward only, past weeks kept as historical
    // record) so a template edit actually takes effect. Any week the manager
    // has genuinely touched via "This Week" has a real ffDailyHours entry —
    // untouched here, so intentional day-level overrides never get wiped.
    const legacyForMember = ffHours[id];
    if (legacyForMember) {
      const nextLegacy = { ...legacyForMember };
      let changed = false;
      const currentWeekIso = isoMonday(0);
      for (let w = 0; w < WEEKS; w++) {
        const weekIso = isoMonday(w);
        if (weekIso < currentWeekIso) continue;
        if (nextLegacy[weekIso] === undefined) continue;
        if (ffDailyHours[`${weekIso}-${id}`]) continue;
        delete nextLegacy[weekIso];
        changed = true;
      }
      if (changed) onFfHoursChange({ ...ffHours, [id]: nextLegacy });
    }
  }
  // Manager-only: standard TOTAL hours template — see Design's
  // handleDesignerTotalTemplateChange for the equivalent.
  function updateFfTotalTemplate(id: string, dayIdx: number, value: number) {
    const existing = ffRoster[id] ?? { ratio: 1.0, rate: 0, name: '' };
    const prevTemplate = existing.standardTotalWeeklyHours ?? [0, 0, 0, 0, 0, 0, 0];
    const nextTemplate = prevTemplate.map((h, j) => j === dayIdx ? value : h);
    onFfRosterChange({ ...ffRoster, [id]: { ...existing, standardTotalWeeklyHours: nextTemplate } });
  }
  // Clears every frozen day/week override for this member from the current
  // week forward (past weeks untouched) so they fall back to the template.
  function resetFfMemberToTemplate(id: string) {
    if (!window.confirm('Clear this person’s scheduled hours from this week forward and go back to following their standard schedule? Past weeks are not affected.')) return;
    const newDaily = { ...ffDailyHours };
    let changedDaily = false;
    const newWeekly = { ...ffHours };
    let changedWeekly = false;
    for (let w = 0; w < WEEKS; w++) {
      const weekIso = isoMonday(w);
      const dailyKey = `${weekIso}-${id}`;
      if (newDaily[dailyKey]) { delete newDaily[dailyKey]; changedDaily = true; }
      if (newWeekly[id]?.[weekIso] !== undefined) {
        newWeekly[id] = { ...newWeekly[id] };
        delete newWeekly[id][weekIso];
        changedWeekly = true;
      }
    }
    if (changedDaily) { setFfDailyHours(newDaily); onFfDailyHoursChange?.(newDaily); }
    if (changedWeekly) onFfHoursChange(newWeekly);
  }

  return (
    <div className="space-y-4">
      {/* Roster editor — always visible regardless of tab, matching Design */}
      <div>
        <button onClick={() => setShowRoster(r => !r)} className="text-sm text-indigo-600 hover:text-indigo-800 font-medium">
          {showRoster ? '▲ Hide' : readOnly ? '▼ View' : '▼ Edit'} fulfillment roster, ratios &amp; pay rates
        </button>
        {showRoster && (
          <ReadOnlyGate isReadOnly={readOnly}>
          <div className="mt-3 bg-white border border-slate-100 rounded-xl p-5">
            <FfRosterEditor
              team={team}
              ffRoster={ffRoster}
              deptLocation={location}
              onUpdateName={updateFfRosterName}
              onUpdateRoster={updateRoster}
              onTemplateChange={updateFfTemplate}
              onResetToTemplate={resetFfMemberToTemplate}
              onTotalTemplateChange={updateFfTotalTemplate}
              onRulesChange={updateFfRules}
              onRemove={handleRemoveFfMember}
              employeeRates={employeeRates}
              onRefreshRatio={async (id, name) => {
                try {
                  const res = await fetch(`/api/actuals?location=${location}&type=team&weeks=100`);
                  const data = await res.json() as { teamActuals?: { department: string; week_of: string; member_name: string; actual_hours: number; actual_orders: number }[] };
                  const rows = (data.teamActuals ?? []).filter(r => r.department === 'fulfillment' && r.member_name === name).sort((a, b) => b.week_of.localeCompare(a.week_of)).slice(0, 4);
                  const h = rows.reduce((s, r) => s + r.actual_hours, 0);
                  const o = rows.reduce((s, r) => s + r.actual_orders, 0);
                  if (o > 0 && h > 0) updateRoster(team.findIndex(m => m.id === id), 'ratio', Math.round(h / o * 100) / 100);
                } catch {}
              }}
              onReorder={reorderFfTeam}
            />
            <button onClick={handleAddFfMember}
              className="mt-4 text-xs px-3 py-1 border border-slate-200 rounded text-slate-500 hover:bg-slate-50 transition-colors">
              + Add team member
            </button>
            <ArchivedMembers members={buildFfTeam(true).filter(m => ffRoster[m.id]?._removed)} onRestore={handleRestoreFfMember} />
            <p className="mt-3 text-xs text-slate-400"><strong>Ratio:</strong> hours per order. e.g. 0.5 = 1 order per 0.5 hrs.</p>
          </div>
          </ReadOnlyGate>
        )}
      </div>

      <div className="flex border-b border-slate-200">
        {(['thisweek', 'schedule', 'queue', 'historicals'] as const).filter(t => userRole !== 'viewer').map(t => (
          <button key={t} onClick={() => setFfTab(t)}
            className={`px-5 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${
              ffTab === t ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}><HelpTip id={`sched.tab.${t}`}>{t === 'thisweek' ? 'This Week' : t === 'schedule' ? 'Weekly Schedule' : t === 'queue' ? 'Queue & Turnaround' : 'Historicals'}</HelpTip></button>
        ))}
      </div>

      {ffTab === 'thisweek' && (() => {
        const days = ffActualDays;
        function getFFH(id: string, di: number) {
          const weekIso = isoMonday(ffThisWeekOffset);
          return resolveDayHours(ffDailyHours, `${weekIso}-${id}`, di, ffRoster[id]?.standardWeeklyHours,
            { weekIso, startDate: ffRoster[id]?.startDate, endDate: ffRoster[id]?.endDate, rules: ffRoster[id]?.scheduleRules, daysOff: ffRoster[id]?.daysOff, hoursOff: ffRoster[id]?.hoursOff }, paidHolidays).hours;
        }
        // Guaranteed-pay hours — same as getFFH except on a paid holiday,
        // where production is 0 but the standard day is still paid.
        function getPayFFH(id: string, di: number) {
          const weekIso = isoMonday(ffThisWeekOffset);
          return resolveDayHours(ffDailyHours, `${weekIso}-${id}`, di, ffRoster[id]?.standardWeeklyHours,
            { weekIso, startDate: ffRoster[id]?.startDate, endDate: ffRoster[id]?.endDate, rules: ffRoster[id]?.scheduleRules, daysOff: ffRoster[id]?.daysOff, hoursOff: ffRoster[id]?.hoursOff }, paidHolidays).payHours;
        }
        const isHolidayDay = (di: number) => paidHolidays.includes(days[di]?.iso ?? '');
        function isFFHOverride(id: string, di: number) {
          const weekIso = isoMonday(ffThisWeekOffset);
          return resolveDayHours(ffDailyHours, `${weekIso}-${id}`, di, ffRoster[id]?.standardWeeklyHours,
            { weekIso, startDate: ffRoster[id]?.startDate, endDate: ffRoster[id]?.endDate, rules: ffRoster[id]?.scheduleRules, daysOff: ffRoster[id]?.daysOff, hoursOff: ffRoster[id]?.hoursOff }, paidHolidays).isOverride;
        }
        function setFFHMany(vals: (SelectedCell & { val: number })[]) {
          const weekIso = isoMonday(ffThisWeekOffset);
          const next = { ...ffDailyHours };
          for (const { id, di, val } of vals) {
            const key = `${weekIso}-${id}`;
            const padded = [...baseDailyArray(next, key, ffHours[id]?.[weekIso], isoMonday(0))];
            padded[di] = val;
            next[key] = padded;
          }
          setFfDailyHours(next);
          onFfDailyHoursChange?.(next);
        }
        function setFFH(id: string, di: number, val: number) { setFFHMany([{ id, di, val }]); }
        const isFFOff = (id: string, di: number) => !!ffRoster[id]?.daysOff?.includes(days[di]?.iso ?? '');
        // Row/column selection only picks days you can see (weekend may be hidden) that aren't days off.
        const ffPickable = (id: string, di: number) => (view.weekend || di < 5) && !isFFOff(id, di);
        const ffBatchCtx: BatchContext = {
          name: id => team.find(x => x.id === id)?.name ?? id,
          roster: id => ffRoster[id], ratio: id => team.find(x => x.id === id)?.ratio,
          unavailability, holidays: paidHolidays,
        };
        function writeFFBatch(writes: BatchWrite[]) {
          const next = applyWrites(ffDailyHours, writes, (m, key, w) => baseDailyArray(m, key, ffHours[w.id]?.[w.weekIso], isoMonday(0)));
          setFfDailyHours(next);
          onFfDailyHoursChange?.(next);
        }
        function getMgrTotalFFH(id: string, di: number) {
          const weekIso = isoMonday(ffThisWeekOffset);
          const override = mgrTotalDailyHours[`${weekIso}-${id}`]?.[di];
          if (override != null) return override;
          const totalTemplate = ffRoster[id]?.standardTotalWeeklyHours;
          if (totalTemplate) {
            const employment = { weekIso, startDate: ffRoster[id]?.startDate, endDate: ffRoster[id]?.endDate, rules: ffRoster[id]?.scheduleRules, daysOff: ffRoster[id]?.daysOff, hoursOff: ffRoster[id]?.hoursOff };
            return isWithinEmployment(di, employment) ? applyTimeOff(totalTemplate[di] ?? 0, di, employment) : 0;
          }
          return getPayFFH(id, di);
        }
        function setMgrTotalFFH(id: string, di: number, val: number) {
          const key = `${isoMonday(ffThisWeekOffset)}-${id}`;
          const prev = mgrTotalDailyHours[key] ?? [null, null, null, null, null, null, null];
          const padded = Array.from({ length: 7 }, (_, j) => prev[j] ?? null);
          padded[di] = val;
          onMgrTotalDailyHoursChange({ ...mgrTotalDailyHours, [key]: padded });
        }
        function ffDailyCost(m: Omit<FfTeamMember, 'hours'> & { hours: unknown }, di: number) {
          const h = m.isManager ? getMgrTotalFFH(m.id, di) : getPayFFH(m.id, di);
          return m.payType === 'salary' ? m.annualSalary / 260 : h * m.rate;
        }
        const teamDailyOrders = (di: number) => team.reduce((s, m) => {
          const h = getFFH(m.id, di); return s + (m.ratio > 0 && h > 0 ? h / m.ratio : 0);
        }, 0);
        const teamDailyCost = (di: number) => team.reduce((s, m) => s + ffDailyCost(m, di), 0);
        const teamWeekOrders = days.reduce((s, _, di) => s + teamDailyOrders(di), 0);
        const ffHasRates = canViewCPO && team.some(m => m.rate > 0 || m.annualSalary > 0);
        const todayIso = localTodayIso();
        const plannedToDate = (perDay: (di: number) => number) => plannedThroughToday(days, todayIso, perDay);
        // Rows: everyone employed some day this week, scheduled or not
        const isScheduledThisWeek = (m: { id: string; isManager?: boolean }) =>
          days.some((_, di) => getFFH(m.id, di) > 0 || (!!m.isManager && getMgrTotalFFH(m.id, di) > 0));
        // Scheduled people first, then the rest (stable sort keeps drag order within each group)
        const visibleTeam = team.filter(m => {
          if (isScheduledThisWeek(m)) return true;
          const r = ffRoster[m.id];
          const employment = { weekIso: isoMonday(ffThisWeekOffset), startDate: r?.startDate, endDate: r?.endDate };
          return days.some((_, di) => isWithinEmployment(di, employment));
        }).sort((a, b) => Number(isScheduledThisWeek(b)) - Number(isScheduledThisWeek(a)));
        return (
          <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100">
              <div>
                <ProductionActualsStatus loading={fulfillmentActuals.loading} error={fulfillmentActuals.error} refreshedAt={fulfillmentActuals.refreshedAt} />
              </div>
              <div className="flex items-center gap-2 flex-wrap justify-end">
                <BatchGoalButton selection={ffSel} disabled={userRole === 'viewer'} />
                <GridViewMenu options={['times', 'hours', 'output', 'mgrTotal', 'actuals', 'weekend']} />
                <AddUnavailabilityButton people={team.map(m => ({ id: m.id, name: m.name }))} list={unavailability}
                  onChange={onUnavailabilityChange} defaultDate={days.find(day => day.iso >= todayIso)?.iso ?? days[0]?.iso} />
                <AddTimeOffButton disabled={userRole === 'viewer'} defaultDate={days.find(day => day.iso >= todayIso)?.iso ?? days[0]?.iso}
                  people={team.map(m => ({ id: m.id, name: m.name, daysOff: ffRoster[m.id]?.daysOff, hoursOff: ffRoster[m.id]?.hoursOff }))}
                  onSave={patches => {
                    const next = { ...ffRoster };
                    for (const [id, patch] of Object.entries(patches)) {
                      const m = team.find(x => x.id === id);
                      const existing = ffRoster[id] ?? { ratio: m?.ratio ?? 1, rate: m?.rate ?? 0, name: m?.name ?? '', payType: 'hourly' as const, annualSalary: 0 };
                      next[id] = { ...existing, ...patch };
                    }
                    onFfRosterChange(next);
                  }} />
                <button onClick={() => setFfThisWeekOffset(Math.max(0, ffThisWeekOffset - 1))} disabled={ffThisWeekOffset === 0} className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">← Prev</button>
                <button onClick={() => setFfThisWeekOffset(Math.min(maxFfThisWeekOffset, ffThisWeekOffset + 1))} disabled={ffThisWeekOffset >= maxFfThisWeekOffset} className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">Next →</button>
              </div>
            </div>
            <BatchGoalBar selection={ffSel} unit="ord" weekIso={isoMonday(ffThisWeekOffset)} ctx={ffBatchCtx} onWrite={writeFFBatch} />
            <div className="overflow-x-auto">
              <table className={`min-w-full text-xs ${view.weekend ? '' : HIDE_WEEKEND}`}>
                <thead>
                  <tr className="border-b border-slate-100">
                    <th className="sticky left-0 z-10 bg-white px-4 py-3 text-left text-[13px] font-medium text-slate-500 min-w-[190px]">Team member</th>
                    {days.map((d, i) => (
                      <th key={i} className="relative px-1.5 py-3 min-w-[104px]">
                        {ffSel.active && <SelectOverlay selected={visibleTeam.some(mm => ffPickable(mm.id, i)) && visibleTeam.every(mm => !ffPickable(mm.id, i) || ffSel.has(mm.id, i))}
                          onClick={() => ffSel.toggle(visibleTeam.filter(mm => ffPickable(mm.id, i)).map(mm => ({ id: mm.id, di: i })))} title="Select everyone on this day" />}
                        <DayHead label={d.label} iso={d.iso} today={d.iso === todayIso} holiday={isHolidayDay(i)} />
                      </th>
                    ))}
                    <th className="px-3 py-3 text-center text-[13px] font-medium text-slate-500 whitespace-nowrap">Week total</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleTeam.length === 0 && (
                        <tr><td colSpan={days.length + 2} className="px-4 py-6 text-center text-xs text-slate-400">
                          No one is on the roster this week.
                        </td></tr>
                      )}
                  {visibleTeam.map((m) => {
                    const weekOrders = days.reduce((s, _, di) => { const h = getFFH(m.id, di); return s + (m.ratio > 0 && h > 0 ? h / m.ratio : 0); }, 0);
                    const weekHrs = days.reduce((s, _, di) => s + (m.isManager ? getMgrTotalFFH(m.id, di) : getFFH(m.id, di)), 0);
                    return (
                      <tr key={m.id} {...ffRowDrag.rowProps(m.id)} className={`border-b border-slate-100 ${ffRowDrag.isOver(m.id) ? 'bg-sky-50' : ''}`}>
                        <td {...ffRowDrag.handleProps(m.id)} className={`sticky left-0 z-10 cursor-grab ${ffRowDrag.isOver(m.id) ? 'bg-sky-50' : 'bg-white'} px-4 py-2 whitespace-nowrap`}>
                          {ffSel.active && <SelectOverlay selected={days.some((_, di) => ffPickable(m.id, di)) && days.every((_, di) => !ffPickable(m.id, di) || ffSel.has(m.id, di))}
                            onClick={() => ffSel.toggle(days.map((_, di) => ({ id: m.id, di })).filter(c => ffPickable(c.id, c.di)))} title={`Select ${m.name}'s whole week`} />}
                          <PersonCell name={m.name} grip>
                            <MemberTierBadges name={m.name} location={location} dept="Fulfillment" fallbackRole={m.role} fallbackIsManager={m.isManager} />
                            {fulfillmentActuals.unmatched.has(m.name.trim()) && <div className="text-[9px] font-medium text-red-500">MT staff not linked</div>}
                          </PersonCell>
                        </td>
                        {days.map((_, dayIdx) => {
                          const h = getFFH(m.id, dayIdx);
                          const isOverride = isFFHOverride(m.id, dayIdx);
                          const totalH = m.isManager ? getMgrTotalFFH(m.id, dayIdx) : h;
                          const orders = m.ratio > 0 && h > 0 ? h / m.ratio : 0;
                          const cost = ffDailyCost(m, dayIdx);
                          const holiday = isHolidayDay(dayIdx);
                          const hoursOff = ffRoster[m.id]?.hoursOff?.[days[dayIdx]?.iso ?? ''] ?? 0;
                          const dayEntries = dayAvailability({ list: unavailability, roster: ffRoster[m.id], personId: m.id, personName: m.name, iso: days[dayIdx].iso, weekIso: isoMonday(ffThisWeekOffset), di: dayIdx });
                          const avail = showAvail ? dayEntries : [];
                          const unav = avail.some(e => e.kind === 'unavailable');
                          const working = h > 0 || (!!m.isManager && totalH > 0);
                          // With hours and output hidden, a working day's block would only say
                          // "Scheduled" — skip it unless something else in it is turned on.
                          const hideBlock = working && !view.hours && !view.output && !((!!m.isManager && view.mgrTotal) || view.actuals || avail.length > 0 || holiday || hoursOff > 0);
                          if (ffRoster[m.id]?.daysOff?.includes(days[dayIdx]?.iso ?? '')) {
                            return <td key={dayIdx} className="p-1 align-top"><OffBlock sub={holiday ? 'Holiday' : 'Time off'} /></td>;
                          }
                          return (
                            <td key={dayIdx} className="group relative p-1 align-top">
                              {ffSel.active && <SelectOverlay selected={ffSel.has(m.id, dayIdx)} onClick={() => ffSel.toggle([{ id: m.id, di: dayIdx }])} title="Select this day" />}
                              {view.times && <ScheduledTimeBox entries={dayEntries} hours={m.isManager ? totalH : h} tone="fulfillment" />}
                              {!hideBlock && (
                              <ShiftBlock tone={working ? 'fulfillment' : holiday ? 'holiday' : unav ? 'unavailable' : avail.length ? 'preferred' : null} edited={isOverride && h > 0}>
                                {h > 0 ? (
                                  <HoursGoalLines hours={h} ratio={m.ratio} unit="ord" showHours={view.hours} showOutput={view.output}
                                    hoursText={`${round2(h)}h`} onHours={raw => setFFH(m.id, dayIdx, raw)}
                                    hoursTitle={holiday
                                      ? (isOverride ? 'Paid holiday — worked hours, paid on top of guaranteed holiday pay' : 'Paid holiday — no production expected, staff still paid. Click to enter hours if someone worked.')
                                      : isOverride ? 'Changed for this day only — click to edit' : 'Following the standard weekly schedule — click to override just this day'} />
                                ) : (
                                <InlineNumber
                                  value=""
                                  step="0.5"
                                  title={holiday
                                    ? 'Paid holiday — no production expected, staff still paid. Click to enter hours if someone worked.'
                                    : 'Click to enter hours for this day'}
                                  onChange={raw => setFFH(m.id, dayIdx, raw)}
                                  className="block w-full">
                                    <span className="block py-1">{holiday ? 'Holiday' : m.isManager && totalH > 0 ? (view.hours ? 'No production' : '') : unav ? 'Unavailable' : 'Available'}</span>
                                </InlineNumber>
                                )}
                                {m.isManager && view.mgrTotal && (
                                  <InlineNumber value={totalH || ''} onChange={v => setMgrTotalFFH(m.id, dayIdx, v)} placeholder="total h"
                                    title="Total hours (production + managerial) — click to edit"
                                    className="mt-0.5 block text-[10px] font-medium text-violet-700">
                                    {totalH > 0 ? `${round2(totalH)}h total` : '+ total'}
                                  </InlineNumber>
                                )}
                                {view.actuals && <ProductionActual value={fulfillmentActuals.getCount(m.name, days[dayIdx].iso, 'fulfillment')} loading={fulfillmentActuals.loading} unit=" ord" drill={{ name: m.name, start: days[dayIdx].iso, end: days[dayIdx].iso, department: 'fulfillment' }}
                                  goal={days[dayIdx].iso <= todayIso ? orders : null} />}
                                <AvailabilityChips entries={avail} iso={days[dayIdx].iso} scheduled={working} list={unavailability} onChange={onUnavailabilityChange} />
                                {holiday && <div className="text-[10px] text-amber-700">holiday pay{ffHasRates && cost > 0 ? ` ${fmt$(cost)}` : ''}</div>}
                                {hoursOff > 0 && <div className="text-[10px] font-semibold text-red-500" title="Hours off on the Days off calendar">{hoursOff}h off</div>}
                              </ShiftBlock>
                              )}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2 text-center">
                          <div className="font-medium text-amber-700">{Math.round(weekOrders * 100) / 100} ord</div>
                          <div className="text-slate-400 text-[10px]">{round2(weekHrs)}h</div>
                          <ProductionActual
                            value={sumActuals(days.map(day => fulfillmentActuals.getCount(m.name, day.iso, 'fulfillment')))}
                            loading={fulfillmentActuals.loading}
                            unit=" ord"
                            drill={{ name: m.name, start: days[0].iso, end: days[days.length - 1].iso, department: 'fulfillment' }}
                          />
                          <AheadBehind
                            actual={sumActuals(days.map(day => fulfillmentActuals.getCount(m.name, day.iso, 'fulfillment')))}
                            goal={plannedToDate(dayIdx => { const h = getFFH(m.id, dayIdx); return m.ratio > 0 && h > 0 ? h / m.ratio : 0; })}
                            unit=" ord"
                          />
                        </td>
                      </tr>
                    );
                  })}
                  <tr className="border-t-2 border-slate-200 bg-slate-50 font-semibold">
                    <td className="sticky left-0 bg-slate-50 px-4 py-2 text-xs text-slate-600">Planned total</td>
                    {days.map((_, di) => {
                      const o = teamDailyOrders(di); const cc = teamDailyCost(di);
                      // h/ord ratio excludes managers entirely — neither their hours nor
                      // their order output count toward it — while `o` above stays the
                      // full team order total.
                      let ffDayRatioHours = 0, ffDayRatioOrders = 0;
                      team.forEach(m => {
                        if (m.isManager) return;
                        const h = getFFH(m.id, di);
                        ffDayRatioHours += h;
                        ffDayRatioOrders += m.ratio > 0 && h > 0 ? h / m.ratio : 0;
                      });
                      const ffDayRatio = ffDayRatioOrders > 0 ? ffDayRatioHours / ffDayRatioOrders : null;
                      return (
                        <td key={di} className={`px-2 py-2 text-center ${di === 0 ? 'bg-amber-50/50' : ''}`}>
                          <div className="text-amber-700">{Math.round(o * 100) / 100} ord</div>
                          {ffDayRatio !== null && <div className="text-[10px] text-slate-500">{Math.round(ffDayRatio * 100) / 100} h/ord</div>}
                          {ffHasRates && isHolidayDay(di) && cc > 0 && <div className="text-[10px] text-amber-600">{fmt$(cc)} paid</div>}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2 text-center font-semibold text-amber-700">{Math.round(teamWeekOrders * 100) / 100} ord</td>
                  </tr>
                  <tr className="border-t-2 border-sky-200 bg-sky-50/60 font-semibold">
                    <td className="sticky left-0 bg-sky-50 px-4 py-2 text-xs text-sky-800">
                      <div>Actual total</div>
                      <div className="text-[9px] font-normal text-sky-600">MT production</div>
                    </td>
                    {days.map((day, di) => (
                      <td key={day.iso} className="px-2 py-2 text-center">
                        <ProductionActual
                          value={sumActuals(team.map(member => fulfillmentActuals.getCount(member.name, day.iso, 'fulfillment')))}
                          loading={fulfillmentActuals.loading}
                          unit=" ord"
                          goal={day.iso <= todayIso ? teamDailyOrders(di) : null}
                        />
                      </td>
                    ))}
                    <td className="px-3 py-2 text-center">
                      <ProductionActual
                        value={sumActuals(team.flatMap(member => days.map(day => fulfillmentActuals.getCount(member.name, day.iso, 'fulfillment'))))}
                        loading={fulfillmentActuals.loading}
                        unit=" ord"
                      />
                      <AheadBehind
                        actual={sumActuals(team.flatMap(member => days.map(day => fulfillmentActuals.getCount(member.name, day.iso, 'fulfillment'))))}
                        goal={plannedToDate(teamDailyOrders)}
                        unit=" ord"
                      />
                    </td>
                  </tr>
                  {ffHasRates && (
                    <PlannedActualCpoRow
                      days={days}
                      dayCost={teamDailyCost}
                      plannedOutput={teamDailyOrders}
                      actualOutput={di => sumActuals(team.map(member => fulfillmentActuals.getCount(member.name, days[di].iso, 'fulfillment')))}
                      dayCellClass={di => isHolidayDay(di) ? 'bg-amber-50/60' : di === 0 ? 'bg-amber-50/30' : ''}
                    />
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {ffTab === 'schedule' && (
        <>
          <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 flex-wrap gap-2">
              <h3 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.hoursPerMember">Hours per team member per week</HelpTip></h3>
              <div className="flex items-center gap-2">
                <InputModeToggle mode={ffInputMode} onChange={setFfInputMode} unitLabel="Frames" />
                <button onClick={() => setWeekOffset(Math.max(0, weekOffset - WINDOW))} disabled={weekOffset === 0}
                  className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">← Prev</button>
                <span className="text-xs text-slate-400">{getWeekLabel(weekOffset)} – {getWeekLabel(weekOffset + WINDOW - 1)}</span>
                <button onClick={() => setWeekOffset(Math.min(WEEKS - WINDOW, weekOffset + WINDOW))} disabled={weekOffset + WINDOW >= WEEKS}
                  className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">Next →</button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-100">
                    <th className="sticky left-0 bg-slate-50 px-4 py-2 text-left font-medium text-slate-500 min-w-[160px]">Team member</th>
                    {Array.from({ length: WINDOW }, (_, i) => i + weekOffset).filter(i => i < WEEKS).map(w => (
                      <th key={w} className="px-1 py-2 text-center font-medium text-slate-500 whitespace-nowrap min-w-[110px]">
                        <WeekHead label={getWeekLabel(w)} now={w === 0} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {team.map((m, mi) => (
                    <tr key={m.id} {...ffRowDrag.rowProps(m.id)} className={`border-b border-slate-50 ${ffRowDrag.isOver(m.id) ? 'bg-sky-50' : mi % 2 === 0 ? '' : 'bg-slate-50/40'}`}>
                      <td {...ffRowDrag.handleProps(m.id)} className={`sticky left-0 z-10 cursor-grab ${ffRowDrag.isOver(m.id) ? 'bg-sky-50' : mi % 2 === 0 ? 'bg-white' : 'bg-slate-50'} px-4 py-2 whitespace-nowrap`}>
                        <PersonCell name={m.name} grip>
                          <MemberTierBadges name={m.name} location={location} dept="Fulfillment" fallbackRole={m.role} fallbackIsManager={m.isManager} />
                          {m.payType === 'salary' && <div className="text-[10px] text-amber-600">salary</div>}
                        </PersonCell>
                      </td>
                      {Array.from({ length: WINDOW }, (_, i) => i + weekOffset).filter(i => i < WEEKS).map(w => {
                        const weekIso = isoMonday(w);
                        const { hours: prodH, payHours: payH } = resolveWeekHoursBoth({
                          dailyMap: ffDailyHours, weekKey: `${weekIso}-${m.id}`,
                          legacyWeeklyValue: ffHours[m.id]?.[weekIso],
                          standardWeeklyHours: ffRoster[m.id]?.standardWeeklyHours,
                          hardcodedDefault: m.defaultHrs,
                          employment: { weekIso, startDate: ffRoster[m.id]?.startDate, endDate: ffRoster[m.id]?.endDate, rules: ffRoster[m.id]?.scheduleRules, daysOff: ffRoster[m.id]?.daysOff, hoursOff: ffRoster[m.id]?.hoursOff }, holidays: paidHolidays,
                        });
                        const totalH = m.isManager ? resolveFfMgrTotalWeekHours(w, m.id, payH) : payH;
                        const o = m.ratio > 0 ? prodH / m.ratio : 0;
                        const cost = m.payType === 'salary' ? m.annualSalary / 52 : totalH * m.rate;
                        const cpo = (!m.isManager || canSeeManagerCPO(m.name)) && o > 0 && cost > 0 ? cost / o : null;
                        return (
                          <td key={w} className="p-1 align-top">
                            <WeekCell tone="fulfillment" mode={ffInputMode} hours={prodH} output={o} outputUnit="orders"
                              totalHours={m.isManager ? totalH : undefined} paidHours={m.isManager ? undefined : payH}
                              cpo={cpo !== null ? fmt$(cpo) : null} />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  <tr className="border-t-2 border-slate-200 bg-slate-50 font-semibold">
                    <td className="sticky left-0 bg-slate-50 px-4 py-2 text-xs text-slate-600">Week total</td>
                    {Array.from({ length: WINDOW }, (_, i) => i + weekOffset).filter(i => i < WEEKS).map(w => {
                      const weekIso = isoMonday(w);
                      const weekHours = (m: typeof team[number]) => resolveWeekHoursBoth({
                        dailyMap: ffDailyHours, weekKey: `${weekIso}-${m.id}`,
                        legacyWeeklyValue: ffHours[m.id]?.[weekIso],
                        standardWeeklyHours: ffRoster[m.id]?.standardWeeklyHours,
                        hardcodedDefault: m.defaultHrs,
                        employment: { weekIso, startDate: ffRoster[m.id]?.startDate, endDate: ffRoster[m.id]?.endDate, rules: ffRoster[m.id]?.scheduleRules, daysOff: ffRoster[m.id]?.daysOff, hoursOff: ffRoster[m.id]?.hoursOff }, holidays: paidHolidays,
                      });
                      const c = team.reduce((s, m) => s + (m.ratio > 0 ? weekHours(m).hours / m.ratio : 0), 0);
                      const cost = team.reduce((s, m) => {
                        const payH = weekHours(m).payHours;
                        const totalH = m.isManager ? resolveFfMgrTotalWeekHours(w, m.id, payH) : payH;
                        return s + (m.payType === 'salary' ? m.annualSalary / 52 : totalH * m.rate);
                      }, 0);
                      const cpo = c > 0 && cost > 0 ? cost / c : null;
                      return (
                        <td key={w} className={`px-2 py-2 text-center ${w === 0 ? 'bg-indigo-50/50' : ''}`}>
                          <div className="text-amber-700">{round2(c)} ord</div>
                          {cpo !== null && <div className="text-[10px] text-amber-600">{fmt$(cpo)}</div>}
                        </td>
                      );
                    })}
                  </tr>
                  <tr className="border-t border-slate-100 bg-white">
                    <td className="sticky left-0 bg-white px-4 py-2 text-xs text-slate-600">
                      <div className="font-semibold">Orders to fulfill</div>
                      <div className="text-[10px] font-normal text-slate-400">backlog + Design output</div>
                    </td>
                    {Array.from({ length: WINDOW }, (_, i) => i + weekOffset).filter(i => i < WEEKS).map(w => {
                      const week = ffStaffingByWeek[w];
                      const status = week ? ffStaffingStatus(week) : null;
                      return (
                        <td key={w} className={`px-2 py-2 text-center ${w === 0 ? 'bg-indigo-50/30' : ''}`}>
                          {week && status && (
                            <>
                              <div className="text-slate-700 font-medium">{round2(week.available)} ord</div>
                              <div className={`mt-1 inline-block text-[10px] font-medium rounded px-1.5 py-0.5 border whitespace-nowrap ${status.text} ${status.bg} ${status.border}`}
                                title={status.label}>
                                {status.short}
                              </div>
                            </>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <p className="text-xs text-slate-400">Right-click any hours cell to apply that value to all 52 weeks for that team member.
            &ldquo;Orders to fulfill&rdquo; is the backlog carried into the week plus what Design is scheduled to finish; spare capacity beyond
            {' '}{Math.round(FF_OVERSTAFF_PCT * 100)}% of that reads as overstaffed, shown as idle hours at that week&apos;s pace.</p>
        </>
      )}

      {ffTab === 'queue' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-100 rounded-xl p-5">
            <div className="flex items-start justify-between gap-2 flex-wrap mb-1">
              <h2 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.hiring">Hiring plan — hypothetical new hires</HelpTip></h2>
            </div>
            <p className="text-xs text-slate-400 mb-3">
              Hours/wk a hypothetical new hire starting that week would average. Affects the Planned column below for every
              cohort still waiting on Fulfillment — a hire made now can pull in turnaround for orders already past Design,
              not just future arrivals.
            </p>
            <div className="overflow-x-auto -mx-1 pb-1">
              <div className="flex gap-1.5" style={{ width: 'max-content' }}>
                {Array.from({ length: WEEKS }, (_, w) => w).map(w => {
                  const weekIso = isoMonday(w);
                  const hireCum = ffHiringPlan.hireHoursByWeek[w];
                  return (
                    <div key={w} className={`flex flex-col items-center gap-0.5 px-1 py-1 rounded ${w === 0 ? 'bg-indigo-50/60' : ''}`}>
                      <span className="text-[9px] text-slate-400 whitespace-nowrap">{getWeekLabel(w)}</span>
                      <input
                        type="number" step="1" placeholder="0"
                        value={ffNewHireHours[weekIso] ?? ''}
                        onChange={e => setFfNewHireHours(weekIso, parseFloat(e.target.value) || 0)}
                        className="w-12 border border-slate-200 rounded px-1 py-0.5 text-center text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-emerald-300"
                        title={`Hours/wk a hypothetical new hire starting ${fmtDate(weekIso)} would average (negative to remove hours)`}
                      />
                      {hireCum !== 0 && (
                        <span className={`text-[9px] whitespace-nowrap ${hireCum > 0 ? 'text-emerald-600' : 'text-rose-500'}`}>
                          {hireCum > 0 ? '+' : ''}{Math.round(hireCum)}h
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-100 flex items-start justify-between gap-3 flex-wrap">
              <div>
                <h2 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.queueTurnaround">Queue &amp; turnaround — every intake week, oldest first</HelpTip></h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Every intake week, received or not: estimated weeks from today until that cohort ships, chaining Design&apos;s own queue estimate
                  into Fulfillment&apos;s for whatever hasn&apos;t reached Fulfillment yet. Target is {FF_TARGET_WEEKS} weeks or less. Based on {location} fulfillment
                  backlog of {ffDerivedBacklog.toLocaleString()} orders (from actual design output) and scheduled capacity at both stages.
                  {!countsLoading && <> Live PF status snapshot currently shows {fulfillmentQueue.toLocaleString()} — for reference only, not used in this math.</>}
                </p>
              </div>
              {(() => {
                const doneCount = fullPipelineRemaining.filter(r => r.stage === 'fulfilled').length;
                return doneCount > 0 ? (
                  <button onClick={() => setShowDoneFfCohorts(v => !v)}
                    className="text-xs px-2.5 py-1 border border-slate-200 rounded text-slate-500 hover:bg-slate-50 whitespace-nowrap shrink-0">
                    {showDoneFfCohorts ? `Hide ${doneCount} completed ▲` : `Show ${doneCount} completed ▼`}
                  </button>
                ) : null;
              })()}
            </div>
            <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
              <table className="min-w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-100 sticky top-0">
                    <th className="px-4 py-2 text-left font-medium text-slate-500 whitespace-nowrap">Intake week</th>
                    <th className="px-3 py-2 text-right font-medium text-slate-500">Orders</th>
                    <th className="px-3 py-2 text-right font-medium text-slate-500">Status</th>
                    <th className="px-3 py-2 text-left font-medium text-slate-500 min-w-[160px]"><HelpTip id="sched.weeksUntilFulfilled">Weeks until fulfilled</HelpTip></th>
                    <th className="px-3 py-2 text-center font-medium text-slate-500 whitespace-nowrap">Total to fulfill</th>
                    <th className="px-3 py-2 text-center font-medium text-slate-500 whitespace-nowrap" title={`Total time in the Fulfillment stage, start to finish — actual + remaining for orders already there, projected for orders still upstream. Red if over ${FF_TARGET_WEEKS} weeks.`}>Time in Fulfillment</th>
                  </tr>
                </thead>
                <tbody>
                  {fullPipelineRemaining.filter(row => showDoneFfCohorts || row.stage !== 'fulfilled').map((row, i) => {
                    const weeksLeft = row.weeksFromNow;
                    const weeksLeftPlanned = row.weeksFromNowPlanned;
                    const totalToFulfill = row.stage !== 'fulfilled' && weeksLeft !== null ? row.weeksElapsed + weeksLeft : null;
                    const totalToFulfillPlanned = row.stage !== 'fulfilled' && weeksLeftPlanned !== null ? row.weeksElapsed + weeksLeftPlanned : null;
                    const done = row.stage === 'fulfilled';
                    // A cohort clearing Fulfillment the same week it arrives can't show
                    // overstaffing as weeks — show the spare hours that week instead.
                    const ffWeek = !done && row.ffOnlyWeeks === 0 ? ffStaffingByWeek[row.designCompleteWeek ?? 0] : undefined;
                    const ffOverstaffed = ffWeek && ffStaffingStatus(ffWeek).kind === 'over' ? ffWeek : null;
                    return (
                      <tr key={i} className={`border-b border-slate-50 ${
                        done ? 'bg-slate-50 opacity-50' : row.stage === 'partially_designed' ? 'bg-amber-50/30' : weeksLeft === 0 ? 'bg-indigo-50/40' : row.stage === 'not_yet_received' ? 'bg-slate-50/40' : 'hover:bg-slate-50'
                      }`}>
                        <td className="px-4 py-2 font-medium text-slate-700 whitespace-nowrap">
                          {fmtDate(row.weekOf)} <span className="font-normal text-slate-300">wk{getISOWeekNumber(row.weekOf)}</span>
                          {done && <span className="ml-2 text-[10px] bg-slate-200 text-slate-500 rounded px-1 py-px">✓ fulfilled</span>}
                          {row.stage === 'partially_designed' && <span className="ml-2 text-[10px] bg-amber-100 text-amber-700 rounded px-1 py-px">partially designed</span>}
                          {row.stage === 'not_yet_received' && <span className="ml-2 text-[10px] bg-slate-100 text-slate-400 rounded px-1 py-px">est.</span>}
                        </td>
                        <td className="px-3 py-2 text-right text-slate-600">
                          {row.stage === 'partially_designed' ? (
                            <div className="flex flex-col items-end">
                              <span className="font-medium">{Math.round(row.count)}</span>
                              <span className="text-[10px] text-slate-400 whitespace-nowrap">{row.designedCount} designed / {row.queuedCount} queued</span>
                            </div>
                          ) : Math.round(row.count)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {done ? (
                            <span className="text-slate-400 text-[10px]">complete</span>
                          ) : row.stage === 'in_fulfillment' && weeksLeft === 0 ? (
                            <span className="text-indigo-700 text-[10px] bg-indigo-100 rounded px-1.5 py-0.5">fulfilling now</span>
                          ) : row.stage === 'in_fulfillment' ? (
                            <span className="text-slate-500 text-[10px]">in fulfillment queue</span>
                          ) : row.stage === 'partially_designed' ? (
                            <span className="text-amber-700 text-[10px] bg-amber-100 rounded px-1.5 py-0.5">
                              partially designed — {row.queuedCount} queued
                            </span>
                          ) : row.stage === 'in_design_queue' ? (
                            <span className="text-violet-700 text-[10px] bg-violet-100 rounded px-1.5 py-0.5">in design queue</span>
                          ) : row.stage === 'still_drying' ? (
                            <span className="text-green-700 text-[10px] bg-green-100 rounded px-1.5 py-0.5">still drying</span>
                          ) : (
                            <span className="text-slate-400 text-[10px] bg-slate-100 rounded px-1.5 py-0.5">not yet received</span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          {done ? (
                            <span className="text-xs text-slate-400 italic">already fulfilled</span>
                          ) : weeksLeft === null ? (
                            <span className="text-xs text-red-400 italic">not cleared in 52 wks</span>
                          ) : (
                            <div className="space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="text-[10px] text-slate-400 w-14 shrink-0">Scheduled</span>
                                {weeksLeft === 0 ? (
                                  <span className="text-xs font-semibold text-indigo-700">this week</span>
                                ) : (
                                  <>
                                    <div className="flex-1 bg-slate-100 rounded-full h-1.5 max-w-24">
                                      <div className={`h-1.5 rounded-full ${weeksLeft <= 12 ? 'bg-green-400' : weeksLeft <= 18 ? 'bg-amber-400' : 'bg-red-500'}`}
                                        style={{ width: `${Math.min(100, (weeksLeft / 24) * 100)}%` }} />
                                    </div>
                                    <span className={`text-[10px] font-medium whitespace-nowrap ${weeksLeft <= 12 ? 'text-green-700' : weeksLeft <= 18 ? 'text-amber-700' : 'text-red-700'}`}>
                                      ~{weeksLeft} wk{weeksLeft !== 1 ? 's' : ''}
                                    </span>
                                  </>
                                )}
                              </div>
                              {weeksLeftPlanned !== null && weeksLeftPlanned !== weeksLeft && (
                                <div className="flex items-center gap-2">
                                  <span className="text-[10px] text-emerald-600 w-14 shrink-0">Planned</span>
                                  {weeksLeftPlanned === 0 ? (
                                    <span className="text-xs font-semibold text-indigo-700">this week</span>
                                  ) : (
                                    <>
                                      <div className="flex-1 bg-slate-100 rounded-full h-1.5 max-w-24">
                                        <div className={`h-1.5 rounded-full ${weeksLeftPlanned <= 12 ? 'bg-green-400' : weeksLeftPlanned <= 18 ? 'bg-amber-400' : 'bg-red-500'}`}
                                          style={{ width: `${Math.min(100, (weeksLeftPlanned / 24) * 100)}%` }} />
                                      </div>
                                      <span className={`text-[10px] font-semibold whitespace-nowrap ${weeksLeftPlanned <= 12 ? 'text-green-700' : weeksLeftPlanned <= 18 ? 'text-amber-700' : 'text-red-700'}`}>
                                        ~{weeksLeftPlanned} wk{weeksLeftPlanned !== 1 ? 's' : ''}
                                      </span>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                          {row.designCompleteWeek !== null && row.designCompleteWeek > 0 && row.ffOnlyWeeks !== null && (
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              ~{row.designCompleteWeek}w to design, then ~{row.ffOnlyWeeks}w in fulfillment
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 text-center">
                          {totalToFulfill !== null ? (
                            <div className="space-y-0.5">
                              <div className={`text-xs font-semibold ${totalToFulfill <= 14 ? 'text-green-700' : totalToFulfill <= 20 ? 'text-amber-700' : 'text-red-700'}`}>
                                ~{totalToFulfill} wks
                              </div>
                              {totalToFulfillPlanned !== null && totalToFulfillPlanned !== totalToFulfill && (
                                <div className={`text-[10px] font-medium ${totalToFulfillPlanned <= 14 ? 'text-emerald-600' : totalToFulfillPlanned <= 20 ? 'text-amber-600' : 'text-red-600'}`}>
                                  planned ~{totalToFulfillPlanned} wks
                                </div>
                              )}
                            </div>
                          ) : done ? <span className="text-xs text-slate-300">—</span>
                                   : <span className="text-xs text-slate-400">TBD</span>}
                        </td>
                        <td className="px-3 py-2 text-center">
                          {row.totalFulfillmentWeeks !== null ? (
                            <div className="space-y-0.5">
                              <div className={`text-xs font-semibold ${row.totalFulfillmentWeeks > FF_TARGET_WEEKS ? 'text-red-700' : ffOverstaffed ? 'text-orange-700' : 'text-slate-600'}`}
                                title={row.totalFulfillmentWeeks > FF_TARGET_WEEKS ? `Over the ${FF_TARGET_WEEKS}-week target` : undefined}>
                                ~{row.totalFulfillmentWeeks} wk{row.totalFulfillmentWeeks !== 1 ? 's' : ''}
                              </div>
                              {ffOverstaffed && (
                                <div className="text-[10px] text-orange-600 whitespace-nowrap"
                                  title={`Week of ${fmtDate(isoMonday(row.designCompleteWeek ?? 0))}: ${Math.round(ffOverstaffed.available)} orders to fulfill vs. ${Math.round(ffOverstaffed.capacity)} scheduled capacity (${Math.round(ffOverstaffed.hours)}h). Team-wide for that week, not just this cohort.`}>
                                  overstaffed · ~{Math.round(ffOverstaffed.idleHours)}h too many
                                </div>
                              )}
                              {row.totalFulfillmentWeeksPlanned !== null && row.totalFulfillmentWeeksPlanned !== row.totalFulfillmentWeeks && (
                                <div className={`text-[10px] font-medium ${row.totalFulfillmentWeeksPlanned > FF_TARGET_WEEKS ? 'text-red-600' : 'text-emerald-600'}`}>
                                  planned ~{row.totalFulfillmentWeeksPlanned} wk{row.totalFulfillmentWeeksPlanned !== 1 ? 's' : ''}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-slate-300">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {ffTab === 'historicals' && (
        <HistoricalsSection
          department="fulfillment"
          location={location}
          members={team.map(m => ({ id: m.id, name: m.name, payType: m.payType ?? 'hourly', hourlyRate: m.rate, annualSalary: m.annualSalary ?? 0, isManager: m.isManager, excludeFromCPO: (m as {excludeFromCPO?:boolean}).excludeFromCPO }))}
          ordersLabel="orders"
          canSeeManagerCPO={canSeeManagerCPO}
        />
      )}
    </div>
  );
}

// ─── Master roster data ───────────────────────────────────────────────────────
// All real staff per location with home dept and whether they are on-call only

interface StaffMember {
  id:       string;
  name:     string;
  homeDept: 'design' | 'preservation' | 'fulfillment' | 'resin' | 'bloomstock';
  onCall:   boolean;
}

const UTAH_STAFF: StaffMember[] = [
  { id: 'ut-mgr', name: 'Jennika Merrill',       homeDept: 'design',       onCall: false },
  { id: 'ut-1',   name: 'Deanna Haug',         homeDept: 'design',       onCall: false },
  { id: 'ut-3',   name: 'Kathryn Sonntag',            homeDept: 'design',       onCall: false },
  { id: 'ut-4',   name: 'Mia Legas Boots',               homeDept: 'design',       onCall: false },
  { id: 'ut-5',   name: 'Sloane James',            homeDept: 'design',       onCall: false },
  { id: 'ut-6',   name: 'Audrey Windsor',            homeDept: 'design',       onCall: false },
  { id: 'ut-7',   name: 'Chloe Jensen',           homeDept: 'design',       onCall: false },
  { id: 'ut-p1',  name: 'Katelyn Wilson',          homeDept: 'preservation', onCall: false },
  { id: 'ut-p2',  name: 'Emma Dunakey',            homeDept: 'preservation', onCall: true  },
  { id: 'ut-f1',  name: 'Bella DePrima',        homeDept: 'fulfillment',  onCall: false },
  { id: 'ut-f2',  name: 'Warner Neuenschwander',   homeDept: 'fulfillment',  onCall: false },
  { id: 'ut-f3',  name: 'Owen Shaw',               homeDept: 'fulfillment',  onCall: false },
  { id: 'ut-f4',  name: 'Emma Van Dyke',            homeDept: 'fulfillment',  onCall: false },
  { id: 'resin-1', name: 'Preslee Peterson',       homeDept: 'resin',       onCall: false },
];

const GEORGIA_STAFF: StaffMember[] = [
  { id: 'ga-1',  name: 'Katherine Piper',  homeDept: 'design',       onCall: false },
  { id: 'ga-2',  name: 'Allanna Harlan',   homeDept: 'design',       onCall: false },
  { id: 'ga-3',  name: 'Erin Webb',        homeDept: 'design',       onCall: false },
  { id: 'ga-4',  name: 'Rachel Tucker',    homeDept: 'design',       onCall: false },
  { id: 'ga-p2', name: 'Celt Stewart',     homeDept: 'preservation', onCall: false },
  { id: 'ga-f1', name: 'Yann Jean-Louis',  homeDept: 'fulfillment',  onCall: false },
  { id: 'ga-f2', name: 'Nahid Knight',     homeDept: 'fulfillment',  onCall: false },
  { id: 'ga-f3', name: 'Shantel Phifer',   homeDept: 'fulfillment',  onCall: false },
];

const DEPT_COLOR: Record<string, string> = {
  design:       'bg-indigo-100 text-indigo-700',
  preservation: 'bg-green-100 text-green-700',
  fulfillment:  'bg-amber-100 text-amber-700',
  resin:        'bg-purple-100 text-purple-700',
};

// Returns next N weekdays (Mon-Fri) from today, optionally offset by weeks
function getWeekdays(weekOffset: number): { iso: string; label: string; dateStr: string }[] {
  const days: { iso: string; label: string; dateStr: string }[] = [];
  // Start from Monday of the offset week
  const today = new Date();
  const dow = today.getDay();
  const monday = new Date(today);
  monday.setDate(today.getDate() - (dow === 0 ? 6 : dow - 1) + weekOffset * 7);
  monday.setHours(0,0,0,0);
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    days.push({
      iso:     d.toISOString().split('T')[0],
      label:   d.toLocaleDateString('en-US', { weekday: 'short' }),
      dateStr: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    });
  }
  return days;
}

// ─── MasterScheduleSection ────────────────────────────────────────────────────

function MasterScheduleSection({ location, masterAvailability, onAvailabilityChange,
  designHours, designSchedule, presHours, ffHours, resinHours, designRoster, presRoster, ffRoster, designDailyHours, ffDailyHours, presDailyHours, resinRoster, resinDailyHours, bloomRoster, bloomDailyHours, paidHolidays, unavailability, onUnavailabilityChange }: {
  location:             'Utah' | 'Georgia';
  masterAvailability:   Record<string, { defaultHours: number; overrides: Record<string, number> }>;
  onAvailabilityChange: (a: Record<string, { defaultHours: number; overrides: Record<string, number> }>) => void;
  designHours:          Record<string, Record<string, number>>;
  designSchedule:       WeekSchedule[];
  presHours:            Record<string, Record<string, number>>;
  ffHours:              Record<string, Record<string, number>>;
  resinHours:           Record<string, Record<string, number>>;
  designRoster:         Record<string, { ratio: number; name: string; standardWeeklyHours?: number[]; startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> }>;
  designDailyHours:     DailyHoursMap;
  presRoster:           Record<string, { ratio: number; name: string; standardWeeklyHours?: number[]; startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> }>;
  ffRoster:             Record<string, { ratio: number; name: string; standardWeeklyHours?: number[]; startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> }>;
  ffDailyHours:         DailyHoursMap;
  presDailyHours:       DailyHoursMap;
  resinRoster:          ResinMember[];
  resinDailyHours:      DailyHoursMap;
  bloomRoster:          BloomStockMember[];
  bloomDailyHours:      DailyHoursMap;
  paidHolidays:         string[];
  unavailability:       UnavailabilityEntry[];
  onUnavailabilityChange: (next: UnavailabilityEntry[]) => void;
}) {
  const [showAvail] = useShowAvailability();
  const view = useGridView();
  const [weekOffset, setWeekOffset] = useState(0);
  const baseStaff = location === 'Utah' ? UTAH_STAFF : GEORGIA_STAFF;
  // Bloom Stock (Utah-only) keeps its own roster with its own ids (bs-1…), so
  // match people to the master list by name; anyone not already on it gets a
  // row under a Bloom Stock group.
  const normName = (n: string | undefined) => (n ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const bloomMembers = location === 'Utah' ? bloomRoster : [];
  const staff: StaffMember[] = [
    ...baseStaff,
    ...bloomMembers
      .filter(m => m.name?.trim() && !baseStaff.some(p => normName(p.name) === normName(m.name)))
      .map(m => ({ id: m.id, name: m.name, homeDept: 'bloomstock' as const, onCall: false })),
  ];
  function bloomMemberFor(person: StaffMember): BloomStockMember | undefined {
    return bloomMembers.find(m => m.id === person.id) ?? bloomMembers.find(m => normName(m.name) === normName(person.name));
  }
  const days   = getWeekdays(weekOffset);

  // Week index for design/ff (weekly schedules)
  const weekIdx = weekOffset;

  // ── Weekly totals per person ──────────────────────────────────────────────
  // designSchedule is already merged (persisted + defaults) — use it directly
  function getWeeklyScheduled(person: StaffMember): {
    design: number; preservation: number; fulfillment: number; resin: number; bloomstock: number; total: number;
  } {
    // Design: read from the already-merged schedule array
    const dHrs = designSchedule[weekIdx]?.[person.id] ?? 0;
    // Preservation: This Week overrides -> standard template -> legacy weekly value
    const weekIso = isoMonday(weekIdx);
    const pMember = presRoster[person.id];
    const pHrs = resolveWeekHours({
      dailyMap: presDailyHours, weekKey: `${weekIso}-${person.id}`,
      legacyWeeklyValue: presHours[person.id]?.[weekIso],
      standardWeeklyHours: pMember?.standardWeeklyHours,
      employment: { weekIso, startDate: pMember?.startDate, endDate: pMember?.endDate, rules: pMember?.scheduleRules, daysOff: pMember?.daysOff, hoursOff: pMember?.hoursOff }, holidays: paidHolidays,
    });
    const fMember = ffRoster[person.id];
    const fHrs = resolveWeekHours({
      dailyMap: ffDailyHours, weekKey: `${weekIso}-${person.id}`,
      legacyWeeklyValue: ffHours[person.id]?.[weekIso],
      standardWeeklyHours: fMember?.standardWeeklyHours,
      employment: { weekIso, startDate: fMember?.startDate, endDate: fMember?.endDate, rules: fMember?.scheduleRules, daysOff: fMember?.daysOff, hoursOff: fMember?.hoursOff }, holidays: paidHolidays,
    });
    // Resin: This Week overrides -> standard template -> legacy weekly value
    // (stored week-of-first, opposite nesting from design/ff)
    const rMember = resinRoster.find(m => m.id === person.id);
    const rHrs = resolveWeekHours({
      dailyMap: resinDailyHours, weekKey: `${weekIso}-${person.id}`,
      legacyWeeklyValue: resinHours[weekIso]?.[person.id],
      standardWeeklyHours: rMember?.standardWeeklyHours,
      employment: { weekIso, startDate: rMember?.startDate, endDate: rMember?.endDate, rules: rMember?.scheduleRules, daysOff: rMember?.daysOff, hoursOff: rMember?.hoursOff }, holidays: paidHolidays,
    });
    const bMember = bloomMemberFor(person);
    const bHrs = bMember ? resolveWeekHours({
      dailyMap: bloomDailyHours, weekKey: `${weekIso}-${bMember.id}`,
      standardWeeklyHours: bMember.standardWeeklyHours,
      employment: { weekIso, startDate: bMember.startDate, endDate: bMember.endDate, rules: bMember.scheduleRules, daysOff: bMember.daysOff, hoursOff: bMember.hoursOff }, holidays: paidHolidays,
    }) : 0;
    return { design: dHrs, preservation: pHrs, fulfillment: fHrs, resin: rHrs, bloomstock: bHrs, total: dHrs + pHrs + fHrs + rHrs + bHrs };
  }

  // Weekly available = defaultHours × 5, overridable per week
  function getWeeklyAvail(person: StaffMember): number {
    const stored = masterAvailability[person.id];
    const mondayIso = days[0]?.iso ?? '';
    if (stored?.overrides?.[mondayIso] !== undefined) return stored.overrides[mondayIso];
    return (stored?.defaultHours ?? 8) * 5;
  }

  // Daily available for a specific day (used for preservation which is daily)
  function getDailyAvail(person: StaffMember, iso: string): number {
    const stored = masterAvailability[person.id];
    if (stored?.overrides?.[iso] !== undefined) return stored.overrides[iso];
    return stored?.defaultHours ?? 8;
  }

  function setDefault(personId: string, hours: number) {
    const existing = masterAvailability[personId] ?? { defaultHours: 8, overrides: {} };
    onAvailabilityChange({ ...masterAvailability, [personId]: { ...existing, defaultHours: hours } });
  }

  // Override for a specific day (pres team) or week Monday (design/ff)
  function setOverride(personId: string, iso: string, hours: number) {
    const existing = masterAvailability[personId] ?? { defaultHours: 8, overrides: {} };
    onAvailabilityChange({ ...masterAvailability, [personId]: { ...existing, overrides: { ...existing.overrides, [iso]: hours } } });
  }

  const weekLabel = weekOffset === 0 ? 'This week'
    : weekOffset === 1 ? 'Next week'
    : 'Week after next';

  const mondayIso = days[0]?.iso ?? '';
  const todayIso  = localTodayIso();
  const weekIso   = isoMonday(weekIdx);

  // ── Per-day hours by department, for the shift blocks ─────────────────────
  type DayRoster = { standardWeeklyHours?: number[]; startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> } | undefined;
  function resolveFor(dailyMap: DailyHoursMap, member: DayRoster, personId: string, di: number) {
    return resolveDayHours(dailyMap, `${weekIso}-${personId}`, di, member?.standardWeeklyHours,
      { weekIso, startDate: member?.startDate, endDate: member?.endDate, rules: member?.scheduleRules, daysOff: member?.daysOff, hoursOff: member?.hoursOff }, paidHolidays);
  }
  function getDaySchedule(person: StaffMember, di: number) {
    const parts: { tone: ShiftTone; r: ReturnType<typeof resolveDayHours> }[] = [
      { tone: 'design',       r: resolveFor(designDailyHours, designRoster[person.id], person.id, di) },
      { tone: 'preservation', r: resolveFor(presDailyHours, presRoster[person.id], person.id, di) },
      { tone: 'fulfillment',  r: resolveFor(ffDailyHours, ffRoster[person.id], person.id, di) },
      { tone: 'resin',        r: resolveFor(resinDailyHours, resinRoster.find(m => m.id === person.id), person.id, di) },
    ];
    const bMember = bloomMemberFor(person);
    if (bMember) parts.push({ tone: 'bloomstock', r: resolveFor(bloomDailyHours, bMember, bMember.id, di) });
    const shifts = parts.filter(p => p.r.hours > 0).map(p => ({ tone: p.tone, hours: p.r.hours }));
    return {
      shifts,
      total:   shifts.reduce((s, x) => s + x.hours, 0),
      dayOff:  parts.some(p => p.r.isDayOff),
      holiday: paidHolidays.includes(days[di]?.iso ?? ''),
    };
  }
  const dayTotals = days.map((_, di) => staff.reduce((s, p) => s + getDaySchedule(p, di).total, 0));
  // Rows: everyone employed some day this week, scheduled or not
  function personVisible(person: StaffMember) {
    // Archived on their home department's roster → never shown
    const home = person.homeDept === 'design' ? designRoster : person.homeDept === 'preservation' ? presRoster : person.homeDept === 'fulfillment' ? ffRoster : null;
    if ((home?.[person.id] as { _removed?: boolean } | undefined)?._removed) return false;
    if (days.some((_, di) => getDaySchedule(person, di).total > 0)) return true;
    const homeR = (home?.[person.id] as Parameters<typeof standardHoursOn>[0]) ?? resinRoster.find(r => r.id === person.id) ?? (person.homeDept === 'bloomstock' ? bloomMemberFor(person) : undefined);
    const employment = { weekIso, startDate: homeR?.startDate, endDate: homeR?.endDate };
    return days.some((_, di) => isWithinEmployment(di, employment));
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.masterSchedule">{location} master schedule</HelpTip></h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Everyone&apos;s week by day, coloured by department. Click a default or availability to edit it.
            <span className="ml-2 text-red-500 font-medium">Red ⚠ = over-scheduled</span>
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          <GridViewMenu options={['times', 'weekend']} />
          <AddUnavailabilityButton people={staff.map(p => ({ id: p.id, name: p.name, group: SHIFT_LABEL[p.homeDept] }))} list={unavailability}
            onChange={onUnavailabilityChange} defaultDate={days.find(day => day.iso >= todayIso)?.iso ?? days[0]?.iso} />
          <button onClick={() => setWeekOffset(Math.max(0, weekOffset - 1))} disabled={weekOffset === 0}
            className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">← Prev</button>
          <span className="text-xs font-medium text-slate-600 min-w-[100px] text-center">
            {weekLabel} · {days[0]?.dateStr} – {days[6]?.dateStr}
          </span>
          <button onClick={() => setWeekOffset(Math.min(4, weekOffset + 1))} disabled={weekOffset >= 4}
            className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">Next →</button>
        </div>
      </div>

      {/* Legend */}
      <div className="flex gap-2 flex-wrap">
        {(['design','preservation','fulfillment','resin', ...(bloomMembers.length ? ['bloomstock'] as const : [])] as const).map(d => (
          <span key={d} className={`text-xs rounded-md border px-2 py-0.5 ${SHIFT_TONE[d]}`}>{SHIFT_LABEL[d]}</span>
        ))}
        <span className="text-xs rounded-md border border-dashed border-slate-300 text-slate-500 px-2 py-0.5">Available</span>
        <span className="text-xs rounded-md border border-red-200 bg-red-50 text-red-600 px-2 py-0.5">Unavailable</span>
        <span className="text-xs rounded-md border border-teal-300 bg-white text-teal-700 px-2 py-0.5">Available</span>
        <span className="text-xs rounded-md border border-amber-200 bg-amber-50 text-amber-700 px-2 py-0.5">Holiday</span>
      </div>

      {/* ── Everyone × day ────────────────────────────────────────────────── */}
      <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className={`min-w-full text-xs ${view.weekend ? '' : HIDE_WEEKEND}`}>
            <thead>
              <tr className="border-b border-slate-100">
                <th className="sticky left-0 z-10 bg-white px-4 py-3 text-left text-[13px] font-medium text-slate-500 min-w-[190px]">View by employee</th>
                {days.map(d => (
                  <th key={d.iso} className="px-1.5 py-3 min-w-[104px]">
                    <DayHead label={d.label} iso={d.iso} today={d.iso === todayIso} holiday={paidHolidays.includes(d.iso)} />
                  </th>
                ))}
                <th className="px-3 py-3 text-center text-[13px] font-medium text-slate-500 whitespace-nowrap">Week</th>
              </tr>
              <tr className="border-b border-slate-100 bg-slate-50/60">
                <th className="sticky left-0 z-10 bg-slate-50 px-4 py-2 text-left text-[13px] font-semibold text-slate-700">Scheduled hours</th>
                {days.map((d, di) => (
                  <th key={d.iso} className="px-1.5 py-2 text-center text-xs font-semibold text-slate-600">{round2(dayTotals[di])}h</th>
                ))}
                <th className="px-3 py-2 text-center text-xs font-semibold text-slate-600">{round2(dayTotals.reduce((s, h) => s + h, 0))}h</th>
              </tr>
            </thead>
            <tbody>
              {(['design','preservation','fulfillment','resin','bloomstock'] as const).map(deptKey => {
                const isScheduled = (p: StaffMember) => days.some((_, di) => getDaySchedule(p, di).total > 0);
                const deptMembers = staff.filter(s => s.homeDept === deptKey).filter(personVisible)
                  .sort((a, b) => Number(isScheduled(b)) - Number(isScheduled(a)));
                if (deptMembers.length === 0) return null;
                return (
                  <Fragment key={deptKey}>
                    <tr>
                      <td colSpan={days.length + 2} className="px-4 pt-4 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        {SHIFT_LABEL[deptKey]} · {deptMembers.length}
                      </td>
                    </tr>
                    {deptMembers.map(person => {
                      const isPres   = deptKey === 'preservation';
                      const sched    = getWeeklyScheduled(person);
                      const defaultH = masterAvailability[person.id]?.defaultHours ?? 8;
                      // Preservation availability is per day; everyone else has a weekly figure
                      const weekOverride = isPres ? undefined : masterAvailability[person.id]?.overrides?.[mondayIso];
                      const avail    = isPres ? defaultH * 5 : getWeeklyAvail(person);
                      const remain   = avail - sched.total;
                      const over     = sched.total > avail && sched.total > 0;
                      return (
                        <tr key={person.id} className="border-b border-slate-100">
                          <td className="sticky left-0 z-10 bg-white px-4 py-2 whitespace-nowrap">
                            <PersonCell name={person.name}>
                              <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
                                <InlineNumber value={defaultH || ''} onChange={v => setDefault(person.id, v)} placeholder="8"
                                  title="Default available hours per day — click to edit" className="px-0.5">
                                  {defaultH}h/day
                                </InlineNumber>
                                {person.onCall && <span className="rounded bg-slate-100 px-1 py-px text-slate-500">on call</span>}
                              </div>
                            </PersonCell>
                          </td>
                          {days.map((d, di) => {
                            const { shifts, total, dayOff, holiday } = getDaySchedule(person, di);
                            const dayAvail = isPres ? getDailyAvail(person, d.iso) : (di < 5 ? defaultH : 0);
                            const dayOver  = isPres && total > dayAvail && total > 0;
                            const homeRoster = person.homeDept === 'design' ? designRoster[person.id] : person.homeDept === 'preservation' ? presRoster[person.id] : person.homeDept === 'fulfillment' ? ffRoster[person.id] : person.homeDept === 'bloomstock' ? bloomMemberFor(person) : resinRoster.find(r => r.id === person.id);
                            const dayEntries = dayAvailability({ list: unavailability, roster: homeRoster, personId: person.id, personName: person.name, iso: d.iso, weekIso, di });
                            const avail    = showAvail ? dayEntries : [];
                            const unav     = avail.some(e => e.kind === 'unavailable');
                            const chips    = <AvailabilityChips entries={avail} iso={d.iso} scheduled={shifts.length > 0} list={unavailability} onChange={onUnavailabilityChange} hoverReveal />;
                            const availEdit = (label: ReactNode) => (
                              <InlineNumber value={dayAvail || ''} onChange={v => setOverride(person.id, d.iso, v)} placeholder={String(defaultH)}
                                title="Available hours this day — click to edit" className="px-0.5">
                                {label}
                              </InlineNumber>
                            );
                            if (dayOff) return <td key={d.iso} className="p-1 align-top"><OffBlock sub="Time off" /></td>;
                            if (shifts.length === 0) {
                              return (
                                <td key={d.iso} className="group relative p-1 align-top">
                                  {holiday ? (
                                    <ShiftBlock tone="holiday"><span className="block py-1 text-center">Holiday</span>{chips}</ShiftBlock>
                                  ) : avail.length > 0 ? (
                                    <ShiftBlock tone={unav ? 'unavailable' : 'preferred'}>
                                      <span className="block text-xs font-semibold">{unav ? 'Unavailable' : 'Available'}</span>
                                      {chips}
                                    </ShiftBlock>
                                  ) : (
                                    <div className="flex min-h-[52px] flex-col items-center justify-center rounded-lg px-2 py-1.5 text-center text-[11px] leading-snug text-slate-400">
                                      {dayAvail > 0 ? (
                                        <div className="invisible flex flex-col items-center group-hover:visible">
                                          <span>Available</span>
                                          {isPres ? availEdit(<span className="text-[10px]">{dayAvail}h</span>) : <span className="text-[10px]">{dayAvail}h</span>}
                                        </div>
                                      ) : <span className="text-slate-300">—</span>}
                                    </div>
                                  )}
                                </td>
                              );
                            }
                            return (
                              <td key={d.iso} className="group relative p-1 align-top">
                                <div className={`space-y-1 rounded-lg ${dayOver ? 'ring-2 ring-red-300 ring-offset-1' : ''}`}>
                                  {view.times && <ScheduledTimeBox entries={dayEntries} hours={total} tone={shifts[0].tone} />}
                                  {shifts.map(s => (
                                    <ShiftBlock key={s.tone} tone={s.tone} compact={shifts.length > 1}>
                                      <span className="block text-xs font-semibold">{round2(s.hours)}h</span>
                                      <span className="block opacity-70">{SHIFT_LABEL[s.tone]}</span>
                                    </ShiftBlock>
                                  ))}
                                  {chips}
                                  {dayOver && <div className="text-center text-[10px] font-semibold text-red-600">⚠ +{round2(total - dayAvail)}h over</div>}
                                  {isPres && !dayOver && dayAvail - total > 0 && (
                                    <div className="text-center text-[10px] text-slate-400">{availEdit(`${round2(dayAvail - total)}h free`)}</div>
                                  )}
                                </div>
                              </td>
                            );
                          })}
                          <td className="px-3 py-2 text-center whitespace-nowrap">
                            <div className="text-[13px] font-semibold text-slate-800">{round2(sched.total)}h</div>
                            <div className="text-[10px] text-slate-400">
                              of {isPres ? `${avail}h` : (
                                <InlineNumber value={weekOverride ?? avail} onChange={v => setOverride(person.id, mondayIso, v)}
                                  title="Total available hours this week — click to override"
                                  className={`px-0.5 ${weekOverride !== undefined ? 'text-indigo-600 font-medium' : ''}`}>
                                  {avail}h
                                </InlineNumber>
                              )} avail
                            </div>
                            <div className={`text-[10px] font-semibold ${over ? 'text-red-600' : remain > 0 ? 'text-green-700' : 'text-slate-400'}`}>
                              {over ? `⚠ ${round2(Math.abs(remain))}h over` : remain > 0 ? `${round2(remain)}h free` : '—'}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-3 gap-4">
        {(['design','preservation','fulfillment'] as const).map(d => {
          const deptStaff = staff.filter(s => s.homeDept === d && !s.onCall);
          const totalAvail = deptStaff.reduce((sum, p) => {
            const def = masterAvailability[p.id]?.defaultHours ?? 8;
            const mondayOverride = masterAvailability[p.id]?.overrides?.[mondayIso];
            return sum + (mondayOverride !== undefined ? mondayOverride : def * 5);
          }, 0);
          const totalSched = deptStaff.reduce((sum, p) => {
            const s = getWeeklyScheduled(p);
            return sum + s.total;
          }, 0);
          const pct = totalAvail > 0 ? Math.round(totalSched / totalAvail * 100) : 0;
          return (
            <div key={d} className="bg-white border border-slate-100 rounded-xl p-4">
              <p className={`text-xs font-semibold uppercase tracking-wide mb-2 ${DEPT_COLOR[d].split(' ')[1]}`}>
                {d.charAt(0).toUpperCase()+d.slice(1)}
              </p>
              <div className="flex items-end gap-1 mb-1">
                <span className="text-xl font-semibold text-slate-900">{totalSched}</span>
                <span className="text-xs text-slate-400 mb-0.5">/ {totalAvail} hrs this week</span>
              </div>
              <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                <div className={`h-1.5 rounded-full ${pct > 100 ? 'bg-red-500' : pct > 80 ? 'bg-green-500' : 'bg-slate-300'}`}
                  style={{ width: `${Math.min(100, pct)}%` }} />
              </div>
              <p className="text-xs text-slate-400 mt-1">{pct}% utilized · {Math.max(0, totalAvail - totalSched)}h free for flex</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Props from DashboardClient ────────────────────────────────────────────────

interface SchedulePageProps {
  utahDesignable?:    number;
  georgiaDesignable?: number;
  utahPreservation?:  number;
  georgiaPreservation?: number;
  utahFulfillment?:   number;
  georgiaFulfillment?: number;
  countsLoading?:     boolean;
  canEditUtah?:       boolean;
  canEditGeorgia?:    boolean;
  canViewCPO?:        boolean;
  userLocation?:      string | null;
  userDepartment?:    string | null;
  userRole?:          string;
}

// ─── Main SchedulePage ─────────────────────────────────────────────────────────

export function SchedulePage({
  utahDesignable    = 0,
  georgiaDesignable = 0,
  utahPreservation  = 0,
  georgiaPreservation = 0,
  utahFulfillment   = 0,
  georgiaFulfillment = 0,
  countsLoading     = false,
  canEditUtah       = false,
  canEditGeorgia    = false,
  canViewCPO        = true,
  userLocation      = null,
  userDepartment    = null,
  userRole          = 'admin',
}: SchedulePageProps) {

  const { canSeeManagerCPO } = useVisibleManagerCPO();
  const defaultLocation = (userLocation === 'Georgia' ? 'Georgia' : 'Utah') as 'Utah' | 'Georgia';
  const [location, setLocation] = useState<'Utah' | 'Georgia'>(defaultLocation);
  // Permission derived from current location
  const canEditCurrent = location === 'Utah' ? canEditUtah : canEditGeorgia;
  const defaultDept = (userDepartment as 'design' | 'preservation' | 'fulfillment' | null) ?? 'design';
  const [dept, setDept] = useState<'design' | 'preservation' | 'fulfillment' | 'master' | 'payroll' | 'resin' | 'bloomstock'>(defaultDept);
  // Which department tabs this user sees.
  const deptVisible = (id: string): boolean => {
    if (userRole === 'manager' && userDepartment) {
      // The Utah design manager also runs Resin and Bloom Stock (both Utah-only).
      if (userDepartment === 'design' && userLocation === 'Utah') {
        return ['design', 'resin', 'bloomstock'].includes(id);
      }
      return id === userDepartment;
    }
    if (userRole === 'viewer') {
      return ['design', 'preservation', 'resin', 'bloomstock'].includes(id);
    }
    return true;
  };

  // ── Supabase-persisted settings ───────────────────────────────────────────────
  const { settings, loading: settingsLoading, loadedLocation: settingsLocation, loadError: settingsLoadError, reload: reloadSettings, saveState, saveError, update } = useScheduleSettings(location, canEditCurrent);
  const { holidays: paidHolidays, addHoliday, removeHoliday } = usePaidHolidays();
  const [pendingHolidayDate, setPendingHolidayDate] = useState('');
  // Employee rates from Rippling — used to fill zero rates for flex members
  const [employeeRates, setEmployeeRates] = useState<Record<string, { hourlyRate: number; annualSalary: number; payType: 'hourly'|'salary' }>>({});
  useEffect(() => {
    fetch(`/api/admin/employees-upload?location=${location}`)
      .then(r => r.json())
      .then((d: { employees?: { full_name: string; pay_type: string; hourly_rate: number; annual_salary: number }[] }) => {
        const map: Record<string, { hourlyRate: number; annualSalary: number; payType: 'hourly'|'salary' }> = {};
        (d.employees ?? []).forEach(e => {
          const entry = {
            hourlyRate:   e.hourly_rate > 0 ? e.hourly_rate : (e.annual_salary > 0 ? e.annual_salary / 2080 : 0),
            annualSalary: e.annual_salary ?? 0,
            payType:      (e.pay_type === 'salary' ? 'salary' : 'hourly') as 'hourly'|'salary',
          };
          // Index by full name, lowercase full name, and lowercase first name for flex member lookups
          map[e.full_name] = entry;
          map[e.full_name.toLowerCase()] = entry;
          const firstName = e.full_name.split(' ')[0].toLowerCase();
          if (!map[firstName]) map[firstName] = entry;
        });
        setEmployeeRates(map);
      })
      .catch(() => {});
  }, [location]); // eslint-disable-line react-hooks/exhaustive-deps


  // Derive designers and schedule from persisted settings + defaults
  const defaultDesigners = location === 'Utah' ? DEFAULT_UTAH_DESIGNERS : DEFAULT_GEORGIA_DESIGNERS;
  const defaultSchedule  = location === 'Utah' ? buildDefaultUtahSchedule() : buildDefaultGeorgiaSchedule();

  // Merge persisted roster over defaults — includes custom added designers.
  // `includeRemoved: true` returns everyone who's ever been on the roster
  // (including soft-deleted members) — used only for historicals, so past
  // scheduled-hours/goal data doesn't vanish when someone leaves.
  const buildDesigners = (includeRemoved: boolean): Designer[] => {
    const base = defaultDesigners
      .filter(d => includeRemoved || !settings.designRoster[d.id]?._removed)
      .map(d => {
        const persisted = settings.designRoster[d.id];
        if (!persisted) return d;
        const rateFromRippling = employeeRates[persisted.name ?? d.name]?.hourlyRate ?? 0;
        return { ...d, name: persisted.name ?? d.name, ratio: persisted.ratio, payType: persisted.payType, hourlyRate: persisted.hourlyRate > 0 ? persisted.hourlyRate : rateFromRippling, annualSalary: persisted.annualSalary, role: (persisted as {role?: Designer['role']}).role ?? d.role, isManager: (persisted as {isManager?: boolean}).isManager ?? d.isManager };
      });
    const defaultIds = new Set(defaultDesigners.map(d => d.id));
    Object.entries(settings.designRoster).forEach(([id, r]) => {
      if (!defaultIds.has(id) && (includeRemoved || !r._removed)) {
        base.push({ id, name: r.name ?? 'New Designer', ratio: r.ratio ?? 1.5, payType: r.payType ?? 'hourly', hourlyRate: r.hourlyRate ?? 0, annualSalary: r.annualSalary ?? 0, role: (r as {role?: Designer['role']}).role, isManager: (r as {isManager?: boolean}).isManager });
      }
    });
    return sortByRosterOrder(base.filter(d => !isNonProductionStaff(d.name)), settings.designRoster);
  };
  const designers: Designer[] = buildDesigners(false);
  function handleDesignerReorder(newOrder: string[]) {
    const next = { ...settings.designRoster };
    newOrder.forEach((id, i) => {
      const d = designers.find(x => x.id === id);
      next[id] = { ...(next[id] ?? { ratio: d?.ratio ?? 1.5, payType: d?.payType ?? 'hourly', hourlyRate: d?.hourlyRate ?? 0, annualSalary: d?.annualSalary ?? 0, name: d?.name ?? '' }), _order: i };
    });
    update('designRoster', next);
  }
  const designRowDrag = useRowDrag(designers, handleDesignerReorder);

  // "This Week" daily overrides — declared here (rather than lower with the
  // rest of Design's local UI state) because `schedule` below now needs to
  // resolve through it. See src/lib/scheduleResolution.ts.
  const [designDailyHours, setDesignDailyHours] = useState<DailyHoursMap>(settings.designDailyHours ?? {});
  useEffect(() => { if (settings.designDailyHours && Object.keys(settings.designDailyHours).length > 0) setDesignDailyHours(settings.designDailyHours); }, [JSON.stringify(settings.designDailyHours)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Weekly Schedule is a read-only view derived from "This Week": explicit
  // daily overrides first, then the designer's standard weekly template, then
  // any legacy pre-cutover weekly value already saved directly here, then the
  // hardcoded onboarding/offboarding ramp in defaultSchedule.
  // `paySchedule` is the matching guaranteed-pay basis — identical except on a
  // paid holiday, where production is 0 but staff are still paid, so cost
  // reads from it while frames/capacity read from `schedule`.
  const paySchedule: WeekSchedule[] = [];
  const schedule: WeekSchedule[] = Array.from({ length: WEEKS }, (_, w) => {
    const weekObj: WeekSchedule = {};
    const payObj: WeekSchedule = {};
    const weekKey = isoMonday(w);
    designers.forEach(d => {
      const both = resolveWeekHoursBoth({
        dailyMap: designDailyHours,
        weekKey: `${weekKey}-${d.id}`,
        legacyWeeklyValue: settings.designHours[d.id]?.[weekKey],
        standardWeeklyHours: settings.designRoster[d.id]?.standardWeeklyHours,
        hardcodedDefault: defaultSchedule[w]?.[d.id] ?? 0,
        employment: { weekIso: weekKey, startDate: settings.designRoster[d.id]?.startDate, endDate: settings.designRoster[d.id]?.endDate, rules: settings.designRoster[d.id]?.scheduleRules, daysOff: settings.designRoster[d.id]?.daysOff, hoursOff: settings.designRoster[d.id]?.hoursOff }, holidays: paidHolidays,
      });
      weekObj[d.id] = both.hours;
      payObj[d.id] = both.payHours;
    });
    paySchedule[w] = payObj;
    return weekObj;
  });

  // Preservation actuals from Supabase
  const [presActuals, setPresActuals] = useState<Record<string, number>>({});
  const [presActualsLoading, setPresActualsLoading] = useState(false);

  useEffect(() => {
    setPresActualsLoading(true);
    fetch(`/api/actuals?location=${location}&type=preservation&weeks=52`)
      .then(r => r.json())
      .then((d: { preservationActuals?: { week_of: string; received: number }[] }) => {
        const map: Record<string, number> = {};
        (d.preservationActuals ?? []).forEach(row => { map[row.week_of] = row.received; });
        setPresActuals(map);
      })
      .catch(() => {})
      .finally(() => setPresActualsLoading(false));
  }, [location]);

  // Team actuals from Supabase
  const [teamActuals, setTeamActuals] = useState<{
    department: string; week_of: string; member_name: string; actual_hours: number; actual_orders: number;
  }[]>([]);

  useEffect(() => {
    fetch(`/api/actuals?location=${location}&type=team&weeks=52`)
      .then(r => r.json())
      .then((d: { teamActuals?: typeof teamActuals }) => { setTeamActuals(d.teamActuals ?? []); })
      .catch(() => {});
  }, [location]);

  // Keep Preservation's recent pace current: once this location's saved
  // settings are in, set each member's recentRatio from their last few
  // complete weeks of actuals (see ratioFromActuals). Only recentRatio —
  // `ratio` feeds Goal (min of ratio and tier target), so it changes only
  // when a manager edits it or clicks ↻; otherwise one fast month would
  // quietly tighten everyone's goal. Fetched separately from
  // teamActuals above so a quick location switch can't pair one site's
  // actuals with the other's roster. Editors only — it saves the roster.
  const presRosterRef = useRef(settings.presRoster);
  presRosterRef.current = settings.presRoster;
  useEffect(() => {
    if (settingsLoading || settingsLoadError || settingsLocation !== location || !canEditCurrent) return;
    let cancelled = false;
    fetch(`/api/actuals?location=${location}&type=team&weeks=52`)
      .then(r => r.ok ? r.json() : Promise.reject())
      .then((d: { teamActuals?: RatioActualRow[] }) => {
        if (cancelled) return;
        const next = syncRosterRatios(presRosterRef.current ?? {}, d.teamActuals ?? [], 'preservation', isoMonday(0));
        if (next) update('presRoster', next);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [location, settingsLoading, settingsLoadError, settingsLocation, canEditCurrent]); // eslint-disable-line react-hooks/exhaustive-deps

  // The other location's actuals — needed to derive this location's share of
  // the company-wide "bouquets received" projection (see actualIntakeByWeek/
  // companyActualIntakeByWeek below): the Growth & Distribution tab's company
  // multiplier + UT/GA % split now drives this instead of a local per-location
  // multiplier, so this location's estimate can't be computed without knowing
  // what the other location actually received too.
  const otherLocation = location === 'Utah' ? 'Georgia' : 'Utah';
  const [otherPresActuals, setOtherPresActuals] = useState<Record<string, number>>({});
  const [otherTeamActuals, setOtherTeamActuals] = useState<TeamActualRow[]>([]);
  useEffect(() => {
    fetch(`/api/actuals?location=${otherLocation}&type=preservation&weeks=52`)
      .then(r => r.json())
      .then((d: { preservationActuals?: { week_of: string; received: number }[] }) => {
        const map: Record<string, number> = {};
        (d.preservationActuals ?? []).forEach(row => { map[row.week_of] = row.received; });
        setOtherPresActuals(map);
      })
      .catch(() => {});
    fetch(`/api/actuals?location=${otherLocation}&type=team&weeks=52`)
      .then(r => r.json())
      .then((d: { teamActuals?: TeamActualRow[] }) => setOtherTeamActuals(d.teamActuals ?? []))
      .catch(() => {});
  }, [otherLocation]);
  const { companyMultipliers, distributionPct } = useGrowthSettings();
  const { estimates: distributionEstimates, getSuggestedUtPct } = useDistributionEstimate();

  // Design delivery promises — the "weeks until designed" in the most recent
  // biweekly bloom update emailed to clients (buffers included), see the
  // "Send biweekly bloom update" button on the Queue & Turnaround tab. Keyed by
  // intake week; cohorts that weren't in that email have no promise.
  const [designPromises, setDesignPromises] = useState<Record<string, {
    promisedByDate: string; promisedWeeks: number; lastConfirmedWeeks: number; lastConfirmedAt: string;
  }>>({});
  const [bloomModalOpen, setBloomModalOpen] = useState(false);
  const [bloomHistoryOpen, setBloomHistoryOpen] = useState(false);
  const [bloomHistory, setBloomHistory] = useState<{ id: number; sent_at: string; rows: BloomUpdateRow[] }[]>([]);
  const [bloomHistoryLoading, setBloomHistoryLoading] = useState(false);

  function loadDesignPromises() {
    fetch(`/api/bloom-updates?location=${location}`)
      .then(r => r.json())
      .then((d: { updates?: { id: number; sent_at: string; rows: BloomUpdateRow[] }[] }) => {
        const map: Record<string, { promisedByDate: string; promisedWeeks: number; lastConfirmedWeeks: number; lastConfirmedAt: string }> = {};
        const latest = d.updates?.[0]; // API returns newest first
        if (latest) {
          // Weeks are counted from the Monday of the week it was sent, same as
          // when the update was locked in.
          latest.rows.forEach(row => {
            const promisedByDate = publishedDesignMonday(location, latest.sent_at, row.weeksUntilDesigned);
            if (!promisedByDate) return;
            map[row.weekOf] = {
              promisedByDate,
              promisedWeeks:      row.weeksUntilDesigned,
              lastConfirmedWeeks: row.weeksUntilDesigned,
              lastConfirmedAt:    latest.sent_at,
            };
          });
        }
        setDesignPromises(map);
      })
      .catch(() => {});
  }

  useEffect(() => { loadDesignPromises(); }, [location]); // eslint-disable-line react-hooks/exhaustive-deps

  function loadBloomHistory() {
    setBloomHistoryLoading(true);
    fetch(`/api/bloom-updates?location=${location}`)
      .then(r => r.json())
      .then((d: { updates?: { id: number; sent_at: string; rows: BloomUpdateRow[] }[] }) => {
        setBloomHistory(d.updates ?? []);
      })
      .catch(() => {})
      .finally(() => setBloomHistoryLoading(false));
  }

  const weeklyEstimates = settings.weeklyEstimates;

  // Same hook/endpoint the All KPIs tab uses — the per-department Monthly KPI
  // bars read from this so the two views can never disagree on formulas
  // (see /api/kpis for the canonical math).
  const kpiMetrics = useKpiMetrics();

  const hasAnyRates = canViewCPO && [...designers, ...(location === 'Utah' ? UTAH_PRESERVATION_TEAM : GEORGIA_PRESERVATION_TEAM), ...(location === 'Utah' ? UTAH_FULFILLMENT_TEAM : GEORGIA_FULFILLMENT_TEAM)].some(m => {
    const anyM = m as {rate?: number; hourlyRate?: number; annualSalary?: number; payType?: string};
    return (anyM.rate ?? anyM.hourlyRate ?? 0) > 0 || (anyM.annualSalary ?? 0) > 0;
  });
  function setWeeklyEstimate(weekOf: string, val: number) {
    const existing = weeklyEstimates[weekOf] ?? { ut: 0, ga: 0 };
    const updated = location === 'Utah'
      ? { ...existing, ut: val }
      : { ...existing, ga: val };
    update('weeklyEstimates', { ...weeklyEstimates, [weekOf]: updated });
  }
  // Removes a manual bq override entirely so the week falls back to the
  // company-multiplier × distribution-% formula — otherwise there's no way
  // back to the computed estimate short of retyping it, and a stale
  // override (e.g. typed before this projection existed) silently keeps
  // blocking the formula forever with no visible explanation.
  function clearWeeklyEstimate(weekOf: string) {
    const next = { ...weeklyEstimates };
    delete next[weekOf];
    update('weeklyEstimates', next);
  }

  const avgIntake = settings.avgIntake;

  const [showRoster,   setShowRoster]  = useState(false);
  const [weekOffset,   setWeekOffset]  = useState(0);
  const [showCPO,      setShowCPO]     = useState(true);
  const [designInputMode, setDesignInputMode] = useState<InputMode>('hours');
  const [showAvail] = useShowAvailability();
  const view = useGridView();
  const [activeTab,    setActiveTab]   = useState<'thisweek' | 'schedule' | 'monthly' | 'queue' | 'historicals'>('thisweek');
  const [showDoneCohorts, setShowDoneCohorts] = useState(false);
  const [designThisWeekOffset, setDesignThisWeekOffset] = useState(0);
  const designSel = useCellSelection(`${location}-${designThisWeekOffset}`);
  const designActualDays = getWeekdays(designThisWeekOffset);
  const designActuals = useProductionAssignmentCounts({
    names: designers.map(designer => designer.name),
    dates: designActualDays.map(day => day.iso),
    enabled: dept === 'design' && activeTab === 'thisweek',
  });
  // "This Week" needs to reach as far out as "Weekly Schedule" does — now that
  // Weekly Schedule is read-only, far-future one-off exceptions can only be
  // entered here.
  const maxDesignThisWeekOffset = WEEKS - 1;
  const [presDailyHours, setPresDailyHours] = useState<DailyHoursMap>(settings.presDailyHours ?? {});
  const [presCheckHours, setPresCheckHours] = useState<DailyHoursMap>(settings.presCheckHours ?? {});
  useEffect(() => { if (settings.presDailyHours && Object.keys(settings.presDailyHours).length > 0) setPresDailyHours(settings.presDailyHours); }, [JSON.stringify(settings.presDailyHours)]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (settings.presCheckHours && Object.keys(settings.presCheckHours).length > 0) setPresCheckHours(settings.presCheckHours); }, [JSON.stringify(settings.presCheckHours)]); // eslint-disable-line react-hooks/exhaustive-deps
  const [deletedStack, setDeletedStack] = useState<{designer: Designer; schedule: WeekSchedule[]}[]>([]);

  // Live queue counts from parent (no more manual inputs)
  const preservationQueue = location === 'Utah' ? utahPreservation  : georgiaPreservation;
  const fulfillmentQueue  = location === 'Utah' ? utahFulfillment   : georgiaFulfillment;

  // ── Roster handlers ──────────────────────────────────────────────────────────
  function handleDesignerChange(id: string, field: keyof Designer, value: string) {
    const currentRoster = { ...settings.designRoster };
    const existing = currentRoster[id] ?? designers.find(d => d.id === id) ?? {};
    if (field === 'name')    currentRoster[id] = { ...existing, name: value } as typeof currentRoster[string];
    else if (field === 'payType') currentRoster[id] = { ...existing, payType: value as PayType } as typeof currentRoster[string];
    else if (field === 'role') currentRoster[id] = { ...existing, role: value as Designer['role'] } as typeof currentRoster[string];
    else currentRoster[id] = { ...existing, [field]: parseFloat(value) || 0 } as typeof currentRoster[string];
    update('designRoster', currentRoster);
  }
  function handleDesignerTemplateChange(id: string, dayIdx: number, value: number) {
    const currentRoster = { ...settings.designRoster };
    const existing = currentRoster[id] ?? designers.find(d => d.id === id) ?? {};
    const prevTemplate = (existing as {standardWeeklyHours?: number[]}).standardWeeklyHours ?? [0, 0, 0, 0, 0, 0, 0];
    const nextTemplate = prevTemplate.map((h, j) => j === dayIdx ? value : h);
    currentRoster[id] = { ...existing, standardWeeklyHours: nextTemplate } as typeof currentRoster[string];
    update('designRoster', currentRoster);

    // Legacy per-week values (designHours) predate the standard-schedule
    // template and outrank it in resolveWeekHours — nothing in the current
    // UI writes new ones, so any left on a future week are stale
    // pre-template leftovers silently shadowing the template. Release just
    // those (current week forward, past weeks kept as historical record) so
    // a template edit actually takes effect. A week the manager has
    // genuinely touched via "This Week" has a real designDailyHours entry —
    // untouched here, so intentional day-level overrides never get wiped.
    const legacyForDesigner = settings.designHours[id];
    if (legacyForDesigner) {
      const nextLegacy = { ...legacyForDesigner };
      let changed = false;
      const currentWeekIso = isoMonday(0);
      for (let w = 0; w < WEEKS; w++) {
        const weekIso = isoMonday(w);
        if (weekIso < currentWeekIso) continue;
        if (nextLegacy[weekIso] === undefined) continue;
        if (designDailyHours[`${weekIso}-${id}`]) continue;
        delete nextLegacy[weekIso];
        changed = true;
      }
      if (changed) update('designHours', { ...settings.designHours, [id]: nextLegacy });
    }
  }
  // Manager-only: standard TOTAL hours template (production + managerial),
  // parallel to handleDesignerTemplateChange but for standardTotalWeeklyHours
  // / mgrTotalHours rather than standardWeeklyHours / designHours. No legacy
  // mgrTotalHours cleanup is needed here (unlike the production side) — that
  // map has no UI that writes new weekly entries, so nothing left there can
  // shadow the template.
  function handleDesignerTotalTemplateChange(id: string, dayIdx: number, value: number) {
    const currentRoster = { ...settings.designRoster };
    const existing = currentRoster[id] ?? designers.find(d => d.id === id) ?? {};
    const prevTemplate = (existing as {standardTotalWeeklyHours?: number[]}).standardTotalWeeklyHours ?? [0, 0, 0, 0, 0, 0, 0];
    const nextTemplate = prevTemplate.map((h, j) => j === dayIdx ? value : h);
    currentRoster[id] = { ...existing, standardTotalWeeklyHours: nextTemplate } as typeof currentRoster[string];
    update('designRoster', currentRoster);
  }
  function handleDesignerEmploymentChange(id: string, field: 'startDate' | 'endDate', value: string) {
    const currentRoster = { ...settings.designRoster };
    const existing = currentRoster[id] ?? designers.find(d => d.id === id) ?? {};
    currentRoster[id] = { ...existing, [field]: value || undefined } as typeof currentRoster[string];
    update('designRoster', currentRoster);
  }
  function handleDesignerRulesChange(id: string, rules: ScheduleRule[]) {
    const currentRoster = { ...settings.designRoster };
    const existing = currentRoster[id] ?? designers.find(d => d.id === id) ?? {};
    currentRoster[id] = { ...existing, scheduleRules: rules } as typeof currentRoster[string];
    update('designRoster', currentRoster);
  }
  // Clears every frozen day/week override for this designer from the current
  // week forward (never touches already-elapsed weeks) so they fall back to
  // following whatever the standard schedule template says. Without this,
  // editing someone's template has no visible effect on any week that
  // already has explicit hours sitting in it — which for an actively-used
  // schedule is most near-term weeks.
  function handleResetDesignerToTemplate(id: string) {
    if (!window.confirm('Clear this designer’s scheduled hours from this week forward and go back to following their standard schedule? Past weeks are not affected.')) return;
    const newDaily = { ...designDailyHours };
    let changedDaily = false;
    const newWeekly = { ...settings.designHours };
    let changedWeekly = false;
    for (let w = 0; w < WEEKS; w++) {
      const weekIso = isoMonday(w);
      const dailyKey = `${weekIso}-${id}`;
      if (newDaily[dailyKey]) { delete newDaily[dailyKey]; changedDaily = true; }
      if (newWeekly[id]?.[weekIso] !== undefined) {
        newWeekly[id] = { ...newWeekly[id] };
        delete newWeekly[id][weekIso];
        changedWeekly = true;
      }
    }
    if (changedDaily) { setDesignDailyHours(newDaily); update('designDailyHours', newDaily); }
    if (changedWeekly) update('designHours', newWeekly);
  }
  function handleAddDesigner() {
    const id = `${location.toLowerCase()}-${Date.now()}`;
    const newRoster = { ...settings.designRoster, [id]: { id, name: 'New Designer', ratio: 1.5, payType: 'hourly' as PayType, hourlyRate: 0, annualSalary: 0 } };
    update('designRoster', newRoster);
    // Add empty hours for new designer
    const newHours = { ...settings.designHours, [id]: {} };
    update('designHours', newHours);
  }
  function handleRemoveDesigner(id: string) {
    const designer = designers.find(d => d.id === id);
    if (designer) setDeletedStack(prev => [...prev, { designer, schedule: schedule.map(w => ({ ...w })) }]);
    // Soft-delete: mark as removed so they drop off the active roster, but
    // keep their roster entry and scheduledHours intact for historicals.
    const newRoster = { ...settings.designRoster };
    const existing = newRoster[id] ?? (designer as unknown as typeof newRoster[string]) ?? { ratio: 1.5, payType: 'hourly' as PayType, hourlyRate: 0, annualSalary: 0, name: '' };
    newRoster[id] = { ...existing, _removed: true };
    update('designRoster', newRoster);
  }
  function handleRestoreDesigner(id: string) {
    if (settings.designRoster[id]) update('designRoster', { ...settings.designRoster, [id]: { ...settings.designRoster[id], _removed: false } });
  }
  function handleUndo() {
    const last = deletedStack[deletedStack.length - 1];
    if (!last) return;
    // Restore roster entry
    const newRoster = { ...settings.designRoster, [last.designer.id]: last.designer as unknown as typeof settings.designRoster[string] };
    update('designRoster', newRoster);
    setDeletedStack(prev => prev.slice(0, -1));
  }

  // ── Per-designer stats ────────────────────────────────────────────────────────
  // Manager "total hours" (production + managerial) weekly resolution — same
  // override-then-fallback idea as resolveWeekHours, but each day's fallback is
  // that day's already-resolved PAY hours (not a flat template), so it can't
  // share the generic helper directly. Pay rather than production so a paid
  // holiday — 0 production hours — still costs the manager's standard day,
  // matching projectDept in scheduleProjection.ts.
  function resolveMgrTotalWeekHours(weekIdx: number, designerId: string, payHrs: number): number {
    const weekIso = isoMonday(weekIdx);
    const weekKey = `${weekIso}-${designerId}`;
    const employment = { weekIso, startDate: settings.designRoster[designerId]?.startDate, endDate: settings.designRoster[designerId]?.endDate, rules: settings.designRoster[designerId]?.scheduleRules, daysOff: settings.designRoster[designerId]?.daysOff, hoursOff: settings.designRoster[designerId]?.hoursOff };
    const totalTemplate = settings.designRoster[designerId]?.standardTotalWeeklyHours;
    const dailyOverrides = settings.mgrTotalDailyHours[weekKey];
    if (dailyOverrides !== undefined) {
      let sum = 0;
      for (let day = 0; day < 7; day++) {
        const override = dailyOverrides[day];
        sum += override != null ? override
          : totalTemplate ? applyTimeOff(totalTemplate[day] ?? 0, day, employment)
          : resolveDayHours(designDailyHours, `${weekIso}-${designerId}`, day, settings.designRoster[designerId]?.standardWeeklyHours, employment, paidHolidays).payHours;
      }
      return sum;
    }
    if (settings.mgrTotalHours[designerId]?.[weekIso] !== undefined) return settings.mgrTotalHours[designerId][weekIso];
    // No explicit override for this week at all: a standing total-hours
    // template (set alongside the production standard schedule, manager-only)
    // takes over here — without it, a manager's non-production time just
    // silently vanishes from any week nobody hand-entered a total for.
    if (totalTemplate) return resolveWeekHours({ dailyMap: {}, weekKey, standardWeeklyHours: totalTemplate, employment: { ...employment, rules: undefined } });
    return payHrs;
  }

  function weekStats(weekIdx: number, d: Designer) {
    const hrs    = schedule[weekIdx]?.[d.id] ?? 0;
    const frames = d.ratio > 0 ? hrs / d.ratio : 0;
    const isDesignMgr = !!((settings.designRoster[d.id] as {isManager?:boolean})?.isManager || (d as {isManager?:boolean}).isManager);
    const payHrs = paySchedule[weekIdx]?.[d.id] ?? hrs;
    const totalHrs = isDesignMgr ? resolveMgrTotalWeekHours(weekIdx, d.id, payHrs) : payHrs;
    const cost   = d.payType === 'salary' ? d.annualSalary / 52 : totalHrs * d.hourlyRate;
    const cpo    = (!isDesignMgr || canSeeManagerCPO(d.name)) && frames > 0 && cost > 0 ? cost / frames : null;
    return { hrs, frames, cost, cpo, totalHrs };
  }

  // ── Weekly totals ─────────────────────────────────────────────────────────────
  const weeklyTotals = useMemo(() =>
    Array.from({ length: WEEKS }, (_, w) => {
      let totalFrames = 0, totalCost = 0, totalHours = 0;
      designers.forEach(d => {
        const { frames, cost, hrs } = weekStats(w, d);
        totalFrames += frames;
        totalCost   += cost;
        totalHours  += hrs;
      });
      return { totalFrames, totalCost, totalHours, totalCPO: totalFrames > 0 && totalCost > 0 ? totalCost / totalFrames : null };
    }),
    [schedule, designers] // eslint-disable-line react-hooks/exhaustive-deps
  );

  // ── Monthly aggregation ───────────────────────────────────────────────────────
  const monthlyData = useMemo(() => {
    const map: Record<string, {
      monthKey: string; weeks: number; totalFrames: number; totalCost: number; totalHours: number;
      ratioHours: number; ratioFrames: number;
      byDesigner: Record<string, { frames: number; cost: number; hrs: number }>;
    }> = {};
    for (let w = 0; w < WEEKS; w++) {
      const key = getMonthKey(w);
      if (!map[key]) map[key] = { monthKey: key, weeks: 0, totalFrames: 0, totalCost: 0, totalHours: 0, ratioHours: 0, ratioFrames: 0, byDesigner: {} };
      map[key].weeks++;
      map[key].totalFrames += weeklyTotals[w].totalFrames;
      map[key].totalCost   += weeklyTotals[w].totalCost;
      designers.forEach(d => {
        const { frames, cost, hrs } = weekStats(w, d);
        if (!map[key].byDesigner[d.id]) map[key].byDesigner[d.id] = { frames: 0, cost: 0, hrs: 0 };
        map[key].byDesigner[d.id].frames += frames;
        map[key].byDesigner[d.id].cost   += cost;
        map[key].byDesigner[d.id].hrs    += hrs;
        map[key].totalHours += hrs;
        // Blended ratio excludes managers entirely (neither their hours nor
        // their production) — a manager's hours include non-production
        // (managerial/admin) time that would skew hrs/frame, and their
        // scheduled "production" is a rough proxy at best.
        const isMgr = !!((settings.designRoster[d.id] as {isManager?:boolean})?.isManager || (d as {isManager?:boolean}).isManager);
        if (!isMgr) {
          map[key].ratioHours  += hrs;
          map[key].ratioFrames += frames;
        }
      });
    }
    return Object.values(map).map(m => ({
      ...m,
      monthlyRatio: m.ratioFrames > 0 ? m.ratioHours / m.ratioFrames : null,
      monthlyCPO:   m.totalFrames > 0 && m.totalCost > 0 ? m.totalCost / m.totalFrames : null,
    }));
  }, [weeklyTotals, designers, schedule, settings.designRoster]); // eslint-disable-line react-hooks/exhaustive-deps

  // First week team_member_week_actuals has live preservation data, for both
  // locations. The UTAH_HISTORICAL_INTAKE/GEORGIA_HISTORICAL_INTAKE seed
  // arrays (src/lib/intakeHistory.ts) run a bit past LIVE_INTAKE_TRACKING_START
  // (through 2026-06-29) — a leftover overlap from before live tracking
  // existed. Kept as-is rather than trimmed, so the old data isn't lost, but
  // computeActualIntakeByWeek ignores the seed value for any week on/after
  // that date so it can't get added on top of the live total for that same
  // week.

  // ── Actual intake by week (merged: hardcoded historical < team actuals < Supabase actuals) ──
  // Single source of truth for "what actually came in a given week" — used both to graduate
  // the preservation queue and to look up same-week-last-year for projecting future intake.
  // Shared with the company-wide Growth & Distribution tab — see src/lib/intakeHistory.ts.
  const actualIntakeByWeek = useMemo(
    () => computeActualIntakeByWeek(location, teamActuals, presActuals),
    [location, teamActuals, presActuals],
  );

  // The other location's actual-intake-by-week, merged with this location's
  // own (above) into a company-wide total — needed because the projection
  // below is now company-wide-first, location-share-second (see below).
  const otherActualIntakeByWeek = useMemo(
    () => computeActualIntakeByWeek(otherLocation, otherTeamActuals, otherPresActuals),
    [otherLocation, otherTeamActuals, otherPresActuals],
  );
  const companyActualIntakeByWeek = useMemo(
    () => computeCombinedIntakeByWeek(actualIntakeByWeek, otherActualIntakeByWeek),
    [actualIntakeByWeek, otherActualIntakeByWeek],
  );

  // Default growth multiplier for a not-yet-manually-set future week: the
  // average realized company-wide multiplier (actual intake ÷ same week last
  // year, summed across both locations) across the 4 most recent ACTUAL
  // weeks that have both sides of that comparison. Recomputes automatically
  // as new actual weeks land; DEFAULT_INTAKE_MULTIPLIER is only the fallback
  // for when there isn't yet enough realized history to average.
  const rollingCompanyMultiplier = useMemo(
    () => computeRollingMultiplier(companyActualIntakeByWeek, isoMonday),
    [companyActualIntakeByWeek],
  );

  // "Bouquets received" projection is now driven by the Growth & Distribution
  // tab's company-wide growth multiplier + UT/GA % split (schedule_settings,
  // location='Global', keys companyMultipliers/distributionPct), not a local
  // per-location multiplier — editing the multiplier or the % split there
  // moves this location's projection here too, so the two tabs can't
  // disagree about how much volume is expected. Projected intake for THIS
  // location = (company last year × company multiplier) × this location's %.
  function getCompanyMultiplier(weekOf: string): number {
    return companyMultipliers[weekOf] ?? rollingCompanyMultiplier;
  }
  function getLocationPct(weekOf: string): number {
    // Manual override (Growth & Distribution tab) wins; otherwise the
    // seasonal + planned-reassignment-aware suggestion; otherwise flat 50/50.
    const utPct = distributionPct[weekOf]?.ut ?? getSuggestedUtPct(weekOf);
    return location === 'Utah' ? utPct : 100 - utPct;
  }
  // Shared with /api/labor-forecast (Preservation's labor cost is staffed to
  // this same volume) — see projectLocationIntake/estimateLocationBouquets.
  const intakeProjectionInputs: IntakeProjectionInputs = {
    companyActualIntakeByWeek, companyMultipliers, rollingCompanyMultiplier, distributionPct, suggestedUtPct: getSuggestedUtPct,
  };
  function getProjectedIntake(weekOf: string): number | undefined {
    return projectLocationIntake(location, weekOf, intakeProjectionInputs);
  }

  // The exact "Bouquets received" estimate shown per week on Design's Queue &
  // Turnaround tab (manual weeklyEstimates override, else last-year×multiplier
  // projection, else avgIntake) — reused as-is for Preservation's own arrivals
  // stream, so both tabs can never disagree about how many bouquets are
  // expected in a given week.
  const bouquetsReceivedByWeek = useMemo(() => Array.from({ length: WEEKS }, (_, w) => {
    return estimateLocationBouquets(location, isoMonday(w), weeklyEstimates, avgIntake, intakeProjectionInputs);
  }), [weeklyEstimates, location, companyActualIntakeByWeek, companyMultipliers, distributionPct, distributionEstimates, avgIntake]); // eslint-disable-line react-hooks/exhaustive-deps

  // Same decision estimateLocationBouquets makes, kept so Preservation's
  // Staffing Check can show the growth multiplier and distribution % behind
  // each week's number.
  const bouquetsEstimateSourceByWeek = useMemo<BouquetEstimateSource[]>(() => Array.from({ length: WEEKS }, (_, w) => {
    const weekOf = isoMonday(w);
    if (weeklyEstimates[weekOf] !== undefined) return { kind: 'manual' };
    const companyLastYear = companyActualIntakeByWeek[addDays(weekOf, -364)];
    if (companyLastYear === undefined) return { kind: 'average' };
    return {
      kind: 'projected', companyLastYear,
      multiplier: getCompanyMultiplier(weekOf), multiplierIsDefault: companyMultipliers[weekOf] === undefined,
      locationPct: getLocationPct(weekOf), pctIsManual: distributionPct[weekOf]?.ut !== undefined,
    };
  }), [weeklyEstimates, location, companyActualIntakeByWeek, companyMultipliers, distributionPct, distributionEstimates, rollingCompanyMultiplier]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Graduating cohorts (preservation → designable, per week) ────────────────
  const graduatingCohorts = useMemo(() => {
    const taByWeek: Record<string, number> = {};
    teamActuals.filter(r => r.department === 'preservation').forEach(r => {
      taByWeek[r.week_of] = (taByWeek[r.week_of] ?? 0) + r.actual_orders;
    });
    return Array.from({ length: WEEKS }, (_, w) => {
      const graduatingDate = getMondayDate(w - PRESERVATION_WEEKS);
      const graduatingIso  = graduatingDate.toISOString().split('T')[0];
      const intakeData     = location === 'Utah' ? UTAH_HISTORICAL_INTAKE : GEORGIA_HISTORICAL_INTAKE;
      // Priority: 1) Supabase actuals, 2) team actuals total, 3) hardcoded historical, 4) per-week estimate,
      // 5) projected (last year's same week × multiplier), 6) avg
      if (presActuals[graduatingIso] !== undefined) return presActuals[graduatingIso];
      if (taByWeek[graduatingIso] !== undefined) return taByWeek[graduatingIso];
      const hist = intakeData.find(h => h.weekOf === graduatingIso);
      if (hist) return hist.actual;
      const _we = weeklyEstimates[graduatingIso]; if (_we !== undefined) return location === 'Utah' ? _we.ut : _we.ga;
      const projected = getProjectedIntake(graduatingIso);
      if (projected !== undefined) return projected;
      return avgIntake;
    });
  }, [avgIntake, presActuals, weeklyEstimates, location, teamActuals, companyActualIntakeByWeek, companyMultipliers, distributionPct, distributionEstimates]);

  // ── Cohort intake (actual bouquets received from Preservation) ─────────────
  // Single source of truth for "how many orders are actually backed up
  // waiting to be designed right now" — built entirely from real
  // received-bouquet data (hardcoded historical intake + presActuals +
  // teamActuals), anchored to already-designed progress via
  // DESIGNED_BASELINE. Deliberately never touches the live Shopify/PF status
  // snapshot (readyToFrame/almostReadyToFrame) — that's a real-time count of
  // a different thing (current order status), not a measure of the
  // FIFO design queue derived from what Preservation has actually delivered.
  // Both the per-cohort "Weeks remaining until design" table and the
  // aggregate "Future turnaround" queue-clearing simulation read from this,
  // so they can never disagree about the backlog.
  const cohortIntake = useMemo(() => {
    const hardcoded = location === 'Utah' ? UTAH_HISTORICAL_INTAKE : GEORGIA_HISTORICAL_INTAKE;
    const teamActualsByWeek: Record<string, number> = {};
    teamActuals.filter(r => r.department === 'preservation').forEach(r => {
      teamActualsByWeek[r.week_of] = (teamActualsByWeek[r.week_of] ?? 0) + r.actual_orders;
    });
    const allWeeks = new Set([...hardcoded.map(h => h.weekOf), ...Object.keys(presActuals), ...Object.keys(teamActualsByWeek)]);
    const historicalIntake = [...allWeeks].sort().map(weekOf => ({
      weekOf,
      actual: presActuals[weekOf] ?? teamActualsByWeek[weekOf] ?? hardcoded.find(h => h.weekOf === weekOf)?.actual ?? 0,
    })).filter(h => h.actual > 0);
    const today = getMondayDate(0);
    const designableCohorts: { weekOf: string; count: number }[] = [];
    const inPreservationCohorts: { weekOf: string; count: number; weeksLeft: number }[] = [];
    historicalIntake.forEach(({ weekOf, actual }) => {
      // Midnight-anchored, matching getMondayDate's anchor for `today` — using
      // noon here (as elsewhere in this file, deliberately, for display-safe
      // date parsing) shifts every cohort's age down by half a day, enough to
      // misclassify one right at the 8-week boundary as still-drying a full
      // week longer than graduatingCohorts' isoMonday-offset indexing thinks,
      // so the "Future turnaround" and "Weeks remaining" tables disagreed
      // about exactly when that cohort graduates.
      const intakeDate = new Date(weekOf + 'T00:00:00');
      const ageWeeks   = Math.floor((today.getTime() - intakeDate.getTime()) / (7 * 24 * 60 * 60 * 1000));
      if (ageWeeks >= PRESERVATION_WEEKS) {
        designableCohorts.push({ weekOf, count: actual });
      } else {
        inPreservationCohorts.push({ weekOf, count: actual, weeksLeft: PRESERVATION_WEEKS - ageWeeks });
      }
    });
    const totalFromHistory = designableCohorts.reduce((s, c) => s + c.count, 0);
    // Designed-to-date = baseline + sum of actual frames from design historicals
    const designedByWeek: Record<string, number> = {};
    teamActuals.filter(r => r.department === 'design').forEach(r => {
      designedByWeek[r.week_of] = (designedByWeek[r.week_of] ?? 0) + (r.actual_orders ?? 0);
    });
    const designedActualsTotal = Object.values(designedByWeek).reduce((s, n) => s + n, 0);
    // A manager-confirmed queue front (set below the Queue & turnaround table)
    // replaces the hardcoded baseline: solve for the baseline that leaves
    // exactly `remaining` in the front week as of when it was set, then let
    // design output logged since then advance it. Only output logged before
    // the set moment is netted out — weeks before setWeek in full, plus
    // whatever setWeek itself already had — so later edits to older
    // Historicals weeks can't shift the anchored front, and intake edits are
    // picked up live instead of being baked into a stored number.
    const front = settings.designQueueFront;
    let designedBaseline = DESIGNED_BASELINE[location] ?? 0;
    if (front) {
      const intakeThroughFront = designableCohorts
        .filter(c => c.weekOf <= front.weekOf)
        .reduce((s, c) => s + c.count, 0);
      const loggedAtSet = Object.entries(designedByWeek)
        .filter(([w]) => w < front.setWeek)
        .reduce((s, [, n]) => s + n, 0) + front.setWeekLogged;
      designedBaseline = intakeThroughFront - front.remaining - loggedAtSet;
    }
    const alreadyDesigned = Math.max(0, Math.min(totalFromHistory, designedBaseline + designedActualsTotal));
    const remainingQueue = Math.max(0, totalFromHistory - alreadyDesigned);
    return { designableCohorts, inPreservationCohorts, totalFromHistory, alreadyDesigned, remainingQueue, designedBaseline, designedByWeek };
  }, [location, presActuals, teamActuals, settings.designQueueFront]);

  // ── Designed cohorts (orders that have left Design, waiting on Fulfillment) ──
  // Complement of cohortIntake's own trim: whichever cohorts (or partial
  // cohort, at the boundary) got consumed by cohortIntake.alreadyDesigned are
  // the ones that have actually left Design and are eligible for Fulfillment.
  // Same real received-bouquet cohorts throughout — an order's "intake week"
  // identity never changes as it moves through the pipeline.
  const designedCohorts = useMemo(() => {
    let trim = cohortIntake.alreadyDesigned;
    const pool: { weekOf: string; count: number }[] = [];
    for (const c of cohortIntake.designableCohorts) {
      if (trim >= c.count) { pool.push({ weekOf: c.weekOf, count: c.count }); trim -= c.count; }
      else if (trim > 0) { pool.push({ weekOf: c.weekOf, count: trim }); trim = 0; }
    }
    return pool;
  }, [cohortIntake]);

  // ── Fulfillment cohort intake — one stage downstream of cohortIntake ───────
  // Same FIFO-trim pattern: designedCohorts trimmed by what's actually been
  // fulfilled so far (FULFILLED_BASELINE + real logged Fulfillment output),
  // oldest cohort first, leaving each cohort's still-outstanding remainder.
  const ffCohortIntake = useMemo(() => {
    const totalDesigned = designedCohorts.reduce((s, c) => s + c.count, 0);
    const fulfilledActualsTotal = teamActuals
      .filter(r => r.department === 'fulfillment')
      .reduce((s, r) => s + (r.actual_orders ?? 0), 0);
    const alreadyFulfilled = Math.max(0, Math.min(totalDesigned,
      (FULFILLED_BASELINE[location] ?? 0) + fulfilledActualsTotal));
    let trim = alreadyFulfilled;
    const ffQueueCohorts = designedCohorts.map(c => {
      if (trim >= c.count) { trim -= c.count; return { weekOf: c.weekOf, count: c.count, remaining: 0 }; }
      const row = { weekOf: c.weekOf, count: c.count, remaining: c.count - trim };
      trim = 0;
      return row;
    });
    return { totalDesigned, alreadyFulfilled, ffQueueCohorts };
  }, [designedCohorts, teamActuals, location]);

  // ── Design capacity by week — actual where it's happened, scheduled where it
  // hasn't ───────────────────────────────────────────────────────────────────
  // Every turnaround estimate and the "Must design" pace check need one number
  // per week for how many frames Design produced/will produce. A week with
  // logged Historicals actuals has already happened (or is happening) — use
  // the real count, not the roster's hours/ratio estimate, so a designer
  // running behind (or ahead of) schedule shows up immediately instead of only
  // once someone edits the schedule to match. A week with no actuals yet
  // hasn't happened — fall back to the scheduled estimate.
  const designCapacityByWeek = useMemo(() => {
    const actualByWeek: Record<string, number> = {};
    teamActuals.filter(r => r.department === 'design').forEach(r => {
      actualByWeek[r.week_of] = (actualByWeek[r.week_of] ?? 0) + (r.actual_orders ?? 0);
    });
    return Array.from({ length: WEEKS }, (_, w) => actualByWeek[isoMonday(w)] ?? weeklyTotals[w]?.totalFrames ?? 0);
  }, [teamActuals, weeklyTotals]);

  // ── Hiring / what-if plan ────────────────────────────────────────────────────
  // Powers the Design hours columns on the Queue & Turnaround tab. The only
  // manager-editable lever is a hypothetical new hire's hours/wk, which carries
  // forward into every later week once they'd have started. "Planned" is always
  // exactly Scheduled + those hire hours — the same capacity that drives the
  // Planned turnaround bar — so the two views can never disagree.
  const hiringPlan = useMemo(() => {
    const baseHours    = weeklyTotals.map(t => t.totalHours);
    const baseCapacity = designCapacityByWeek;
    let ratioSumFrames = 0, ratioSumHours = 0;
    weeklyTotals.forEach(t => { if (t.totalFrames > 0) { ratioSumFrames += t.totalFrames; ratioSumHours += t.totalHours; } });
    const blendedRatio = ratioSumFrames > 0 ? ratioSumHours / ratioSumFrames
      : (designers.length > 0 ? designers.reduce((s, d) => s + d.ratio, 0) / designers.length : 1);
    const hoursPerFrame = weeklyTotals.map(t => t.totalFrames > 0 ? t.totalHours / t.totalFrames : (blendedRatio || 1));

    // New-hire hours carry forward: once someone starts, their hours count
    // toward every week from their start week on, not just the entry week.
    let cumulativeHireHours = 0;
    const hireHoursByWeek: number[] = [];
    for (let w = 0; w < WEEKS; w++) {
      cumulativeHireHours += settings.newHireHours[isoMonday(w)] ?? 0;
      hireHoursByWeek.push(cumulativeHireHours);
    }

    // "Scheduled" stays exactly what's in the Weekly Schedule tab — hires are a
    // planning tool, not something that should silently inflate it. A hire's
    // hours only ever show up on the Planned side, until someone actually goes
    // and enters them into the real schedule.
    const scheduledHours = baseHours;
    const plannedHours   = baseHours.map((h, w) => h + hireHoursByWeek[w]);
    const planCapacity   = baseCapacity.map((f, w) => f + hireHoursByWeek[w] / NEW_HIRE_RATIO);
    const planTurnaround = simulateDesignTurnarounds(cohortIntake.remainingQueue, graduatingCohorts, planCapacity);
    // Pure as-scheduled turnaround — no hypothetical hires, no overrides — so
    // "Scheduled" and "Planned" can be shown side by side as a true before/after.
    const scheduledTurnaround = simulateDesignTurnarounds(cohortIntake.remainingQueue, graduatingCohorts, baseCapacity);

    // Clocked-vs-scheduled trend: for weeks with both a schedule entered and
    // actual hours logged, how does real clocked time compare to what was
    // scheduled? Widens each bar's single number into a range (best case = at
    // full scheduled pace, worst case = if that trend continues) instead of a
    // separate row.
    const scheduledByWeek: Record<string, number> = {};
    Object.values(settings.designHours).forEach(perWeek => {
      Object.entries(perWeek ?? {}).forEach(([weekOf, hrs]) => {
        scheduledByWeek[weekOf] = (scheduledByWeek[weekOf] ?? 0) + (hrs ?? 0);
      });
    });
    const actualByWeek: Record<string, number> = {};
    teamActuals.filter(r => r.department === 'design').forEach(r => {
      actualByWeek[r.week_of] = (actualByWeek[r.week_of] ?? 0) + (r.actual_hours ?? 0);
    });
    const trendRatios = Object.keys(actualByWeek)
      .filter(w => (scheduledByWeek[w] ?? 0) > 0)
      .map(w => actualByWeek[w] / scheduledByWeek[w]);
    const trendRatio = trendRatios.length > 0 ? trendRatios.reduce((s, r) => s + r, 0) / trendRatios.length : null;

    const scheduledTurnaroundTrend = trendRatio !== null
      ? simulateDesignTurnarounds(cohortIntake.remainingQueue, graduatingCohorts, baseCapacity.map(f => f * trendRatio))
      : scheduledTurnaround;
    const planTurnaroundTrend = trendRatio !== null
      ? simulateDesignTurnarounds(cohortIntake.remainingQueue, graduatingCohorts, planCapacity.map(f => f * trendRatio))
      : planTurnaround;

    // Unclamped mirrors of the same four — see simulateDesignTurnaroundsUnclamped's
    // comment. Only consulted once a week has already hit the real
    // PRESERVATION_WEEKS floor, to size how overstaffed it is.
    const scheduledTurnaroundUnclamped = simulateDesignTurnaroundsUnclamped(cohortIntake.remainingQueue, graduatingCohorts, baseCapacity);
    const planTurnaroundUnclamped      = simulateDesignTurnaroundsUnclamped(cohortIntake.remainingQueue, graduatingCohorts, planCapacity);
    const scheduledTurnaroundTrendUnclamped = trendRatio !== null
      ? simulateDesignTurnaroundsUnclamped(cohortIntake.remainingQueue, graduatingCohorts, baseCapacity.map(f => f * trendRatio))
      : scheduledTurnaroundUnclamped;
    const planTurnaroundTrendUnclamped = trendRatio !== null
      ? simulateDesignTurnaroundsUnclamped(cohortIntake.remainingQueue, graduatingCohorts, planCapacity.map(f => f * trendRatio))
      : planTurnaroundUnclamped;

    return {
      scheduledHours, plannedHours, planTurnaround, scheduledTurnaround, hireHoursByWeek,
      scheduledTurnaroundTrend, planTurnaroundTrend, hoursPerFrame,
      scheduledTurnaroundUnclamped, planTurnaroundUnclamped,
      scheduledTurnaroundTrendUnclamped, planTurnaroundTrendUnclamped,
      baseCapacity, planCapacity,
    };
  }, [weeklyTotals, designCapacityByWeek, designers, settings.newHireHours, settings.designHours, teamActuals, cohortIntake.remainingQueue, graduatingCohorts]);

  function setNewHireHours(weekIso: string, hours: number) {
    const next = { ...settings.newHireHours };
    if (hours !== 0) next[weekIso] = hours; else delete next[weekIso];
    update('newHireHours', next);
  }


  // ── Historical remaining ─────────────────────────────────────────────────────
  const historicalRemaining = useMemo(() => {
    const { designableCohorts, inPreservationCohorts, alreadyDesigned } = cohortIntake;
    if (!designableCohorts.length && !inPreservationCohorts.length) return [];
    let trimRemaining = alreadyDesigned;
    const queueCohorts: { weekOf: string; remaining: number }[] = [];
    for (const c of designableCohorts) {
      if (trimRemaining >= c.count) {
        queueCohorts.push({ weekOf: c.weekOf, remaining: 0 });
        trimRemaining -= c.count;
      } else {
        queueCohorts.push({ weekOf: c.weekOf, remaining: c.count - trimRemaining });
        trimRemaining = 0;
      }
    }
    const results: { weekOf: string; weeksFromNow: number | null; alreadyDone: boolean; remaining: number }[] =
      queueCohorts.map(c => ({ weekOf: c.weekOf, weeksFromNow: null, alreadyDone: c.remaining === 0, remaining: c.remaining }));
    const presResults: { weekOf: string; weeksFromNow: number | null; alreadyDone: boolean; inPreservation: boolean; preservationWeeksLeft: number; remaining: number }[] =
      inPreservationCohorts.map(c => ({ weekOf: c.weekOf, weeksFromNow: null, alreadyDone: false, inPreservation: true, preservationWeeksLeft: c.weeksLeft, remaining: c.count }));
    // Single FIFO simulation across the already-graduated queue AND every
    // still-drying cohort together, in chronological order. A still-drying
    // cohort's preservationWeeksLeft only makes it ELIGIBLE to start
    // consuming capacity once it graduates — it does not give it its own
    // private copy of every future week's capacity. Simulating drying
    // cohorts independently (each assuming it alone gets full access to
    // capacity from its own join week onward) let multiple cohorts land on
    // the same "weeks until designed" even though only one of them can
    // actually be designed at a time — this keeps every cohort honestly
    // queued behind whichever ones (graduated or still drying) are ahead of
    // it, so promised dates line up with what the schedule can deliver.
    type Row = (typeof results)[number] | (typeof presResults)[number];
    const baseRows: Row[] = [...results, ...presResults];
    const joinWeekOf = (r: Row) => 'preservationWeeksLeft' in r ? r.preservationWeeksLeft : 0;
    // Run the walk once against a given capacity array, on a fresh copy of
    // baseRows each time, so the Scheduled and Planned (with hypothetical
    // hire) walks can't contaminate each other.
    function runWalk(capacityByWeek: number[]): Row[] {
      const rows = baseRows.map(r => ({ ...r, weeksFromNow: null as number | null }));
      let idx = rows.findIndex(r => r.remaining > 0);
      if (idx === -1) idx = rows.length;
      let remainingInRow = rows[idx]?.remaining ?? 0;
      for (let w = 0; w < WEEKS && idx < rows.length; w++) {
        let capacity = capacityByWeek[w];
        while (capacity > 0 && idx < rows.length && joinWeekOf(rows[idx]) <= w) {
          if (remainingInRow <= capacity) {
            rows[idx].weeksFromNow = w;
            capacity -= remainingInRow;
            idx++;
            remainingInRow = rows[idx]?.remaining ?? 0;
          } else {
            remainingInRow -= capacity;
            capacity = 0;
          }
        }
      }
      return rows;
    }
    const scheduledRows = runWalk(designCapacityByWeek);
    const plannedRows   = runWalk(hiringPlan.planCapacity);
    const merged = scheduledRows.map((r, i) => ({ ...r, weeksFromNowPlanned: plannedRows[i].weeksFromNow }));
    return merged.sort((a, b) => a.weekOf.localeCompare(b.weekOf));
  }, [cohortIntake, designCapacityByWeek, hiringPlan.planCapacity]);

  // ── Next-up cohort progress this week ────────────────────────────────────────
  // historicalRemaining's own FIFO walk already lets this week's capacity spill
  // from the current (partially-designed) cohort into whichever one is queued
  // right behind it — that's how a cohort's designCompleteWeek can land on week
  // 0 even when it isn't the front of the queue. But the walk only records which
  // week each cohort's row finally clears, not how much of a not-yet-touched
  // cohort this week's leftover capacity is projected to reach. Re-derive just
  // that one number for week 0 specifically, for display alongside the front
  // cohort's own "in design queue" status.
  const nextCohortProgress = useMemo(() => {
    const active = historicalRemaining
      .filter(r => !('alreadyDone' in r && r.alreadyDone) && r.remaining > 0)
      .sort((a, b) => a.weekOf.localeCompare(b.weekOf));
    if (active.length < 2) return null;
    const [front, next] = active;
    // Still-drying cohorts can't be reached by this week's capacity no matter
    // how much is left over — only relevant once "next" has already graduated.
    if ('inPreservation' in next && next.inPreservation) return null;
    const capacityThisWeek = weeklyTotals[0]?.totalFrames ?? 0;
    const leftover = capacityThisWeek - front.remaining;
    if (leftover <= 0) return null;
    return { weekOf: next.weekOf, expected: Math.min(leftover, next.remaining), remaining: next.remaining };
  }, [historicalRemaining, weeklyTotals]);

  // ── Fulfillment capacity + queue walk, computed here (not just inside
  // FulfillmentSection) so Design's own "Total w/ fulfillment" column and
  // Fulfillment's "Weeks remaining until fulfilled" table read from the
  // exact same numbers — previously Design's column was a flat +2wk guess
  // that couldn't possibly agree with Fulfillment's real per-cohort math. ──
  const ffTeamForPipeline = useMemo(() => {
    const defaultTeam = location === 'Utah' ? UTAH_FULFILLMENT_TEAM : GEORGIA_FULFILLMENT_TEAM;
    const base = defaultTeam
      .filter(m => !settings.ffRoster[m.id]?._removed)
      .map(m => {
        const roster = settings.ffRoster[m.id];
        return { ...m, ratio: roster?.ratio ?? m.ratio, defaultHrs: m.hours[0] ?? 0 };
      });
    const defaultIds = new Set(defaultTeam.map(m => m.id));
    Object.entries(settings.ffRoster).forEach(([id, r]) => {
      if (!defaultIds.has(id) && !r._removed) {
        base.push({ id, name: r.name ?? 'New Member', ratio: r.ratio ?? 1.0, pay: 'hourly' as const,
          payType: r.payType ?? 'hourly' as const, annualSalary: r.annualSalary ?? 0,
          rate: r.rate > 0 ? r.rate : 0, hours: [], defaultHrs: 0 });
      }
    });
    return base.filter(m => !isNonProductionStaff(m.name));
  }, [location, settings.ffRoster]);

  const ffWeekCapacityForPipeline = useMemo(() => Array.from({ length: WEEKS }, (_, w) => {
    const weekIso = isoMonday(w);
    let totalOrders = 0, totalHours = 0;
    ffTeamForPipeline.forEach(m => {
      const prodH = resolveWeekHours({
        dailyMap: settings.ffDailyHours, weekKey: `${weekIso}-${m.id}`,
        legacyWeeklyValue: settings.ffHours[m.id]?.[weekIso],
        standardWeeklyHours: settings.ffRoster[m.id]?.standardWeeklyHours,
        hardcodedDefault: m.defaultHrs,
        employment: { weekIso, startDate: settings.ffRoster[m.id]?.startDate, endDate: settings.ffRoster[m.id]?.endDate, rules: settings.ffRoster[m.id]?.scheduleRules, daysOff: settings.ffRoster[m.id]?.daysOff, hoursOff: settings.ffRoster[m.id]?.hoursOff }, holidays: paidHolidays,
      });
      if (m.ratio > 0) { totalOrders += prodH / m.ratio; totalHours += prodH; }
    });
    return { orders: totalOrders, hours: totalHours };
  }), [ffTeamForPipeline, settings.ffDailyHours, settings.ffHours, settings.ffRoster, paidHolidays]);
  const ffCapacityByWeekForPipeline = useMemo(() => ffWeekCapacityForPipeline.map(c => c.orders), [ffWeekCapacityForPipeline]);

  const ffDerivedBacklogForPipeline = ffCohortIntake.totalDesigned - ffCohortIntake.alreadyFulfilled;

  const ffStaffingByWeek = useMemo(() =>
    simulateFfStaffing(ffDerivedBacklogForPipeline, designCapacityByWeek, ffCapacityByWeekForPipeline, ffWeekCapacityForPipeline.map(c => c.hours)),
    [ffDerivedBacklogForPipeline, designCapacityByWeek, ffCapacityByWeekForPipeline, ffWeekCapacityForPipeline]);

  const ffScheduledTurnaroundForPipeline = useMemo(() =>
    simulateDesignTurnaroundsUnclamped(ffDerivedBacklogForPipeline, designCapacityByWeek, ffCapacityByWeekForPipeline),
    [ffDerivedBacklogForPipeline, designCapacityByWeek, ffCapacityByWeekForPipeline]);

  // "Planned" Fulfillment capacity — same hire-hours-carry-forward pattern as
  // Design's hiringPlan.planCapacity, but for Fulfillment's own hypothetical
  // new hire (settings.ffNewHireHours), lifted here so the merged pipeline
  // table's Planned column can reflect a Fulfillment hire without needing
  // FulfillmentSection's own local ffHiringPlan.
  const ffPlanCapacityByWeekForPipeline = useMemo(() => {
    let cumulativeHireHours = 0;
    return Array.from({ length: WEEKS }, (_, w) => {
      cumulativeHireHours += settings.ffNewHireHours[isoMonday(w)] ?? 0;
      return ffCapacityByWeekForPipeline[w] + cumulativeHireHours / FF_NEW_HIRE_RATIO;
    });
  }, [ffCapacityByWeekForPipeline, settings.ffNewHireHours]);

  const ffPlanTurnaroundForPipeline = useMemo(() =>
    simulateDesignTurnaroundsUnclamped(ffDerivedBacklogForPipeline, designCapacityByWeek, ffPlanCapacityByWeekForPipeline),
    [ffDerivedBacklogForPipeline, designCapacityByWeek, ffPlanCapacityByWeekForPipeline]);

  const ffHistoricalRemainingForPipeline = useMemo(() => {
    const baseResults = ffCohortIntake.ffQueueCohorts.map(c => ({
      weekOf: c.weekOf, count: c.count, alreadyDone: c.remaining === 0, remaining: c.remaining,
    }));
    function runWalk(capacityByWeek: number[]) {
      const results = baseResults.map(r => ({ ...r, weeksFromNow: null as number | null }));
      let idx = results.findIndex(r => r.remaining > 0);
      if (idx === -1) idx = results.length;
      let remainingInRow = results[idx]?.remaining ?? 0;
      for (let w = 0; w < WEEKS && idx < results.length; w++) {
        let capacity = capacityByWeek[w];
        while (capacity > 0 && idx < results.length) {
          if (remainingInRow <= capacity) {
            results[idx].weeksFromNow = w;
            capacity -= remainingInRow;
            idx++;
            remainingInRow = results[idx]?.remaining ?? 0;
          } else {
            remainingInRow -= capacity;
            capacity = 0;
          }
        }
      }
      return results;
    }
    const scheduledResults = runWalk(ffCapacityByWeekForPipeline);
    const plannedResults   = runWalk(ffPlanCapacityByWeekForPipeline);
    return scheduledResults.map((r, i) => ({ ...r, weeksFromNowPlanned: plannedResults[i].weeksFromNow }));
  }, [ffCohortIntake, ffCapacityByWeekForPipeline, ffPlanCapacityByWeekForPipeline]);

  // Retrospective: which week each already-designed cohort actually entered
  // Fulfillment, reconstructed from real historical design output — see
  // ffEntryWeekByCohort's original comment in FulfillmentSection for the
  // full reasoning (only meaningful within the actuals-tracked period).
  const ffEntryWeekByCohortForPipeline = useMemo(() => {
    const byWeek: Record<string, number> = {};
    teamActuals.filter(r => r.department === 'design').forEach(r => {
      byWeek[r.week_of] = (byWeek[r.week_of] ?? 0) + (r.actual_orders ?? 0);
    });
    const weeksSorted = Object.keys(byWeek).sort();
    let cumulative = cohortIntake.designedBaseline;
    const cumulativeAtWeek: { weekOf: string; cumulative: number }[] = [];
    for (const w of weeksSorted) {
      cumulative += byWeek[w];
      cumulativeAtWeek.push({ weekOf: w, cumulative });
    }
    let cumBefore = 0;
    const result: Record<string, string | null> = {};
    for (const c of ffCohortIntake.ffQueueCohorts) {
      const cumEnd = cumBefore + c.count;
      const match = cumulativeAtWeek.find(x => x.cumulative >= cumEnd);
      result[c.weekOf] = match ? match.weekOf : null;
      cumBefore += c.count;
    }
    return result;
  }, [teamActuals, ffCohortIntake, cohortIntake.designedBaseline]);

  // Single shared source for "how long, start to finish, will/did this
  // cohort spend in Fulfillment" — used by both Design's "Total w/
  // fulfillment" column and Fulfillment's own "Weeks remaining until
  // fulfilled" table, so the two can never disagree.
  const fullPipelineRemaining = useMemo(() => {
    type Row = {
      weekOf: string; count: number;
      stage: 'fulfilled' | 'in_fulfillment' | 'in_design_queue' | 'still_drying' | 'not_yet_received' | 'partially_designed';
      weeksFromNow: number | null;
      weeksFromNowPlanned: number | null;
      weeksInFulfillment: number | null;
      designCompleteWeek: number | null;
      designCompleteWeekPlanned: number | null;
      ffOnlyWeeks: number | null;
      totalFulfillmentWeeks: number | null;
      totalFulfillmentWeeksPlanned: number | null;
      preservationWeeksLeft: number | null;
      // Only set on a 'partially_designed' row — the single intake week that
      // currently sits mid-cohort at Design's FIFO boundary, where part of
      // that week's bouquets have already left Design (feeding Fulfillment's
      // own downstream cohort split) and the rest are still queued behind it
      // (from Design's own split of the same week). Without merging these,
      // that one week showed up as two separate rows with the same date and
      // the same full received count, which read as a duplicate.
      designedCount: number | null;
      queuedCount: number | null;
    };
    const rows: Row[] = [];
    const todayMs = getMondayDate(0).getTime();

    const ffRowsByWeek = new Map<string, Row>();
    for (const r of ffHistoricalRemainingForPipeline) {
      const entryWeekOf = ffEntryWeekByCohortForPipeline[r.weekOf];
      const weeksInFulfillment = !r.alreadyDone && entryWeekOf
        ? Math.round((todayMs - new Date(entryWeekOf + 'T00:00:00').getTime()) / (7 * 24 * 60 * 60 * 1000))
        : null;
      ffRowsByWeek.set(r.weekOf, {
        weekOf: r.weekOf, count: r.count,
        stage: r.alreadyDone ? 'fulfilled' : 'in_fulfillment',
        weeksFromNow: r.alreadyDone ? null : r.weeksFromNow,
        weeksFromNowPlanned: r.alreadyDone ? null : r.weeksFromNowPlanned,
        weeksInFulfillment,
        designCompleteWeek: r.alreadyDone ? null : 0,
        designCompleteWeekPlanned: r.alreadyDone ? null : 0,
        ffOnlyWeeks: r.alreadyDone ? null : r.weeksFromNow,
        totalFulfillmentWeeks: (!r.alreadyDone && r.weeksFromNow !== null) ? (weeksInFulfillment ?? 0) + r.weeksFromNow : null,
        totalFulfillmentWeeksPlanned: (!r.alreadyDone && r.weeksFromNowPlanned !== null) ? (weeksInFulfillment ?? 0) + r.weeksFromNowPlanned : null,
        preservationWeeksLeft: null,
        designedCount: null, queuedCount: null,
      });
    }

    // Weeks merged into a 'partially_designed' row below, so the loop over
    // ffRowsByWeek further down doesn't also push their (now-superseded)
    // already-designed-only version.
    const mergedWeeks = new Set<string>();

    for (const r of historicalRemaining) {
      if ('alreadyDone' in r && r.alreadyDone) continue;
      const designCompleteWeek = r.weeksFromNow;
      const ffWait = designCompleteWeek !== null && designCompleteWeek < WEEKS
        ? ffScheduledTurnaroundForPipeline[designCompleteWeek] : null;
      const weeksFromNow = (designCompleteWeek !== null && ffWait !== null) ? designCompleteWeek + ffWait : null;
      // Planned: a Fulfillment-only hire (holding Design at its current
      // schedule) — chains Design's Scheduled completion week into
      // Fulfillment's own Planned (with-hire) turnaround simulation.
      const ffWaitPlanned = designCompleteWeek !== null && designCompleteWeek < WEEKS
        ? ffPlanTurnaroundForPipeline[designCompleteWeek] : null;
      const weeksFromNowPlanned = (designCompleteWeek !== null && ffWaitPlanned !== null) ? designCompleteWeek + ffWaitPlanned : null;
      const designCompleteWeekPlanned = 'weeksFromNowPlanned' in r ? r.weeksFromNowPlanned : null;
      const preservationWeeksLeft = 'preservationWeeksLeft' in r ? (r as {preservationWeeksLeft: number}).preservationWeeksLeft : null;

      const ffMatch = ffRowsByWeek.get(r.weekOf);
      if (ffMatch) {
        mergedWeeks.add(r.weekOf);
        rows.push({
          weekOf: r.weekOf, count: ffMatch.count + r.remaining,
          stage: 'partially_designed',
          weeksFromNow, weeksFromNowPlanned, weeksInFulfillment: null,
          designCompleteWeek, designCompleteWeekPlanned,
          ffOnlyWeeks: ffWait, totalFulfillmentWeeks: ffWait, totalFulfillmentWeeksPlanned: ffWaitPlanned,
          preservationWeeksLeft,
          designedCount: ffMatch.count, queuedCount: r.remaining,
        });
        continue;
      }
      rows.push({
        weekOf: r.weekOf, count: r.remaining,
        stage: 'inPreservation' in r && r.inPreservation ? 'still_drying' : 'in_design_queue',
        weeksFromNow, weeksFromNowPlanned, weeksInFulfillment: null,
        designCompleteWeek, designCompleteWeekPlanned,
        ffOnlyWeeks: ffWait, totalFulfillmentWeeks: ffWait, totalFulfillmentWeeksPlanned: ffWaitPlanned,
        preservationWeeksLeft,
        designedCount: null, queuedCount: null,
      });
    }

    for (const [weekOf, row] of ffRowsByWeek) {
      if (!mergedWeeks.has(weekOf)) rows.push(row);
    }

    const knownWeeks = new Set([...ffHistoricalRemainingForPipeline.map(r => r.weekOf), ...historicalRemaining.map(r => r.weekOf)]);
    for (let w = 0; w < WEEKS; w++) {
      const weekIso = isoMonday(w);
      if (knownWeeks.has(weekIso)) continue;
      const designTotal = hiringPlan.scheduledTurnaround[w];
      const designCompleteWeek = designTotal !== null ? w + designTotal : null;
      const designTotalPlanned = hiringPlan.planTurnaround[w];
      const designCompleteWeekPlanned = designTotalPlanned !== null ? w + designTotalPlanned : null;
      const ffWait = designCompleteWeek !== null && designCompleteWeek < WEEKS
        ? ffScheduledTurnaroundForPipeline[designCompleteWeek] : null;
      const ffWaitPlanned = designCompleteWeek !== null && designCompleteWeek < WEEKS
        ? ffPlanTurnaroundForPipeline[designCompleteWeek] : null;
      rows.push({
        weekOf: weekIso, count: bouquetsReceivedByWeek[w],
        stage: 'not_yet_received',
        weeksFromNow: (designCompleteWeek !== null && ffWait !== null) ? designCompleteWeek + ffWait : null,
        weeksFromNowPlanned: (designCompleteWeek !== null && ffWaitPlanned !== null) ? designCompleteWeek + ffWaitPlanned : null,
        weeksInFulfillment: null,
        designCompleteWeek, designCompleteWeekPlanned,
        ffOnlyWeeks: ffWait,
        totalFulfillmentWeeks: ffWait,
        totalFulfillmentWeeksPlanned: ffWaitPlanned,
        preservationWeeksLeft: null,
        designedCount: null, queuedCount: null,
      });
    }

    return rows
      .map(r => ({ ...r, weeksElapsed: Math.round((todayMs - new Date(r.weekOf + 'T00:00:00').getTime()) / (7 * 24 * 60 * 60 * 1000)) }))
      .sort((a, b) => a.weekOf.localeCompare(b.weekOf));
  }, [ffHistoricalRemainingForPipeline, historicalRemaining, hiringPlan.scheduledTurnaround, hiringPlan.planTurnaround, bouquetsReceivedByWeek, ffScheduledTurnaroundForPipeline, ffPlanTurnaroundForPipeline, ffEntryWeekByCohortForPipeline]);

  // ── Must design ───────────────────────────────────────────────────────────────
  // Minimum output each schedule week needs so no client promise from the latest bloom update
  // (from designPromises) gets missed. Each active cohort's `remaining` count
  // becomes "due" in the earliest schedule week on/after its promised_by_date;
  // due amounts accumulate, and each week's minimum is whatever's needed on top
  // of what's already produced in prior weeks to keep cumulative pace. Weeks
  // with logged Historicals actuals count their real output here (so falling
  // behind pace shows up the moment it happens, not once the schedule is
  // edited to match); weeks without actuals yet fall back to what's scheduled.
  // Never below that week's own output, and a week that falls short simply
  // raises next week's requirement, so it self-corrects.
  const mustDesignByWeek = useMemo(() => {
    const cumulativeRequired = Array.from({ length: WEEKS }, () => 0);
    historicalRemaining
      .filter(row => !('alreadyDone' in row && row.alreadyDone) && row.remaining > 0)
      .forEach(row => {
        const promise = designPromises[row.weekOf];
        if (!promise) return;
        let dueWeek = WEEKS - 1;
        for (let w = 0; w < WEEKS; w++) {
          if (isoMonday(w) >= promise.promisedByDate) { dueWeek = w; break; }
        }
        cumulativeRequired[dueWeek] += row.remaining;
      });
    for (let w = 1; w < WEEKS; w++) cumulativeRequired[w] += cumulativeRequired[w - 1];

    const mustDesign: number[] = [];
    let cumulativeScheduled = 0;
    for (let w = 0; w < WEEKS; w++) {
      const produced = designCapacityByWeek[w];
      mustDesign.push(Math.max(produced, cumulativeRequired[w] - cumulativeScheduled));
      cumulativeScheduled += produced;
    }
    return mustDesign;
  }, [historicalRemaining, designPromises, designCapacityByWeek]);

  function handleDesignerTimeOff(id: string, next: TimeOffPatch) {
    const currentRoster = { ...settings.designRoster };
    const existing = currentRoster[id] ?? designers.find(d => d.id === id) ?? {};
    currentRoster[id] = { ...existing, ...next } as typeof currentRoster[string];
    update('designRoster', currentRoster);
  }

  function handleDesignerTimeOffBatch(patches: Record<string, TimeOffPatch>) {
    const currentRoster = { ...settings.designRoster };
    for (const [id, next] of Object.entries(patches)) {
      const existing = currentRoster[id] ?? designers.find(d => d.id === id) ?? {};
      currentRoster[id] = { ...existing, ...next } as typeof currentRoster[string];
    }
    update('designRoster', currentRoster);
  }

  const windowWeeks = Array.from({ length: WINDOW }, (_, i) => i + weekOffset).filter(i => i < WEEKS);
  const hasRates    = canViewCPO && designers.some(d =>
    (d.payType === 'hourly' && d.hourlyRate > 0) ||
    (d.payType === 'salary' && d.annualSalary > 0)
  );

  return (
    <div className="space-y-6">

      {/* ── Dept tabs + Location toggle + Save indicator ────────────────────── */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex gap-1 flex-wrap">
            {([
              ['design',       'Design'],
              ['preservation', 'Preservation'],
              ['fulfillment',  'Fulfillment'],
              ['master',       'Master Schedule'],
              ['payroll',      'Payroll Upload'],
              ['resin',        'Resin'],
              ['bloomstock',   'Bloom Stock Products'],
            ] as const).filter(([id]) => deptVisible(id)).map(([id, label]) => (
              <button key={id} onClick={() => setDept(id)}
                className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors ${
                  dept === id
                    ? 'bg-indigo-600 text-white'
                    : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}>
                <HelpTip id={`sched.dept.${id}`}>{label}</HelpTip>
              </button>
            ))}
          </div>
          {/* Save state indicator */}
          {settingsLoading && (
            <span className="text-xs text-slate-400 italic">Loading saved settings…</span>
          )}
          {settingsLoadError && (
            <span className="text-xs text-red-600 font-medium">
              {settingsLoadError}{' '}
              <button type="button" onClick={reloadSettings} className="underline hover:text-red-800">Retry</button>
            </span>
          )}
          {saveState === 'saving' && (
            <span className="text-xs text-slate-400">Saving…</span>
          )}
          {saveState === 'saved' && (
            <span className="text-xs text-green-600">✓ Saved</span>
          )}
          {saveState === 'error' && (
            <span className="text-xs text-red-500">{saveError ?? 'Save failed'}</span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <div className="flex rounded-lg border border-slate-200 overflow-hidden text-sm">
            {(['Utah', 'Georgia'] as const).map(loc => (
              <button key={loc} onClick={() => setLocation(loc)}
                className={`px-5 py-2 transition-colors ${
                  location === loc ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'
                }`}>
                {loc}
              </button>
            ))}
          </div>
          {!canEditCurrent && (
            <span className="text-xs bg-amber-50 text-amber-600 border border-amber-200 px-2 py-0.5 rounded-full">
              View only
            </span>
          )}
        </div>
      </div>

      {/* ── PRESERVATION dept ───────────────────────────────────────────────── */}
      {dept === 'preservation' && (
        <>
        <DeptKpiBars dept="preservation" location={location} kpiState={kpiMetrics} showCPO={hasAnyRates} plain />
        <PreservationSection
          readOnly={!canEditCurrent}
          location={location}
          unavailability={settings.unavailability ?? []}
          onUnavailabilityChange={(n) => update('unavailability', n)}
          paidHolidays={paidHolidays}
          preservationQueue={preservationQueue}
          countsLoading={countsLoading}
          teamActuals={teamActuals}
          canViewCPO={canViewCPO}
          canSeeManagerCPO={canSeeManagerCPO}
          presHours={settings.presHours}
          presDailyHours={presDailyHours}
          presCheckHours={presCheckHours}
          presCheckCounts={settings.presCheckCounts ?? {}}
          onPresCheckCountsChange={(n) => update('presCheckCounts', n)}
          onPresDailyHoursChange={(h) => { setPresDailyHours(h); update('presDailyHours', h); }}
          onPresCheckHoursChange={(h) => { setPresCheckHours(h); update('presCheckHours', h); }}
          presRoster={settings.presRoster}
          presSettings={settings.presSettings}
          mgrTotalHours={settings.mgrTotalHours}
          mgrTotalDailyHours={settings.mgrTotalDailyHours}
          onPresHoursChange={(h) => update('presHours', h)}
          onPresRosterChange={(r) => update('presRoster', r)}
          onPresSettingsChange={(s) => update('presSettings', s)}
          onMgrTotalHoursChange={(h) => update('mgrTotalHours', h)}
          onMgrTotalDailyHoursChange={(h) => update('mgrTotalDailyHours', h)}
          employeeRates={employeeRates}
          weeklyEstimates={weeklyEstimates}
          presActuals={presActuals}
          bouquetsReceivedByWeek={bouquetsReceivedByWeek}
          bouquetsEstimateSourceByWeek={bouquetsEstimateSourceByWeek}
          presNewHireHours={settings.presNewHireHours}
          onPresNewHireHoursChange={(h) => update('presNewHireHours', h)}
          onReceivedSaved={() => {
            fetch(`/api/actuals?location=${location}&type=preservation&weeks=52`)
              .then(r => r.json())
              .then((d: { preservationActuals?: { week_of: string; received: number }[] }) => {
                const map: Record<string, number> = {};
                (d.preservationActuals ?? []).forEach(row => { map[row.week_of] = row.received; });
                setPresActuals(map);
              })
              .catch(() => {});
          }}
          onActualsSaved={() => {
            fetch(`/api/actuals?location=${location}&type=all&weeks=52`)
              .then(r => r.json())
              .then((d: { preservationActuals?: { week_of: string; received: number }[]; teamActuals?: typeof teamActuals }) => {
                const map: Record<string, number> = {};
                (d.preservationActuals ?? []).forEach(row => { map[row.week_of] = row.received; });
                setPresActuals(map);
                setTeamActuals(d.teamActuals ?? []);
              })
              .catch(() => {});
          }}
        />
        </>
      )}

      {/* ── FULFILLMENT dept ────────────────────────────────────────────────── */}
      {dept === 'fulfillment' && (
        <>
        <DeptKpiBars dept="fulfillment" location={location} kpiState={kpiMetrics} showCPO={hasAnyRates} />
        <FulfillmentSection
          readOnly={!canEditCurrent}
          location={location}
          unavailability={settings.unavailability ?? []}
          onUnavailabilityChange={(n) => update('unavailability', n)}
          paidHolidays={paidHolidays}
          fulfillmentQueue={fulfillmentQueue}
          countsLoading={countsLoading}
          teamActuals={teamActuals}
          canViewCPO={canViewCPO}
          canSeeManagerCPO={canSeeManagerCPO}
          ffHours={settings.ffHours}
          ffRoster={settings.ffRoster}
          mgrTotalHours={settings.mgrTotalHours}
          mgrTotalDailyHours={settings.mgrTotalDailyHours}
          onFfHoursChange={(h) => update('ffHours', h)}
          onFfRosterChange={(r) => update('ffRoster', r)}
          onMgrTotalHoursChange={(h) => update('mgrTotalHours', h)}
          onMgrTotalDailyHoursChange={(h) => update('mgrTotalDailyHours', h)}
          ffDailyHoursProp={settings.ffDailyHours}
          onFfDailyHoursChange={(h) => update('ffDailyHours', h)}
          ffNewHireHours={settings.ffNewHireHours}
          onFfNewHireHoursChange={(h) => update('ffNewHireHours', h)}
          ffCohortIntake={ffCohortIntake}
          fullPipelineRemaining={fullPipelineRemaining}
          ffStaffingByWeek={ffStaffingByWeek}
          onActualsSaved={() => {
            fetch(`/api/actuals?location=${location}&type=team&weeks=52`)
              .then(r => r.json())
              .then((d: { teamActuals?: typeof teamActuals }) => setTeamActuals(d.teamActuals ?? []))
              .catch(() => {});
          }}
        />
        </>
      )}

      {/* ── DESIGN dept ─────────────────────────────────────────────────────── */}
      {dept === 'design' && (
        <>
          <DeptKpiBars dept="design" location={location} kpiState={kpiMetrics} showCPO={hasAnyRates} />

          {/* Roster editor */}
          <div>
            <button onClick={() => setShowRoster(r => !r)}
              className="text-sm text-indigo-600 hover:text-indigo-800 font-medium">
              {showRoster ? '▲ Hide' : !canEditCurrent ? '▼ View' : '▼ Edit'} designer roster, ratios &amp; pay rates
            </button>
            {showRoster && (
              <ReadOnlyGate isReadOnly={!canEditCurrent}>
              <div className="mt-3 bg-white border border-slate-100 rounded-xl p-5">
                <RosterEditor
                  designers={designers}
                  onChange={handleDesignerChange}
                  onAdd={handleAddDesigner}
                  onRemove={handleRemoveDesigner}
                  onReorder={handleDesignerReorder}
                  location={location}
                  standardWeeklyHoursById={Object.fromEntries(designers.map(d => [d.id, settings.designRoster[d.id]?.standardWeeklyHours]))}
                  onTemplateChange={handleDesignerTemplateChange}
                  onResetToTemplate={handleResetDesignerToTemplate}
                  standardTotalWeeklyHoursById={Object.fromEntries(designers.map(d => [d.id, settings.designRoster[d.id]?.standardTotalWeeklyHours]))}
                  onTotalTemplateChange={handleDesignerTotalTemplateChange}
                  employmentById={Object.fromEntries(designers.map(d => [d.id, { startDate: settings.designRoster[d.id]?.startDate, endDate: settings.designRoster[d.id]?.endDate, scheduleRules: settings.designRoster[d.id]?.scheduleRules }]))}
                  onEmploymentChange={handleDesignerEmploymentChange}
                  onRulesChange={handleDesignerRulesChange}
                />
                {deletedStack.length > 0 && (
                  <button onClick={handleUndo}
                    className="mt-3 text-xs px-3 py-1 border border-amber-200 rounded text-amber-600 hover:bg-amber-50 transition-colors">
                    ↩ Undo archive &quot;{deletedStack[deletedStack.length - 1].designer.name}&quot;
                  </button>
                )}
                <ArchivedMembers members={buildDesigners(true).filter(d => settings.designRoster[d.id]?._removed)} onRestore={handleRestoreDesigner} />
              </div>
              </ReadOnlyGate>
            )}
          </div>

          {/* Inner tabs */}
          <div className="flex border-b border-slate-200">
            {([
              ['thisweek',    'This Week'],
              ['schedule',    'Weekly Schedule'],
              ['queue',       'Queue & Turnaround'],
              ['monthly',     'Monthly Summary'],
              ['historicals', 'Historicals'],
            ] as const).filter(([id]) => {
              if (userRole === 'viewer') return ['thisweek', 'queue'].includes(id);
              return true;
            }).map(([id, label]) => (
              <button key={id} onClick={() => setActiveTab(id)}
                className={`px-5 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${
                  activeTab === id
                    ? 'border-indigo-600 text-indigo-600'
                    : 'border-transparent text-slate-500 hover:text-slate-700'
                }`}>
                <HelpTip id={`sched.tab.${id}`}>{label}</HelpTip>
              </button>
            ))}
          </div>

          {/* ── WEEKLY SCHEDULE TAB ─────────────────────────────────────────── */}
          {activeTab === 'thisweek' && (() => {
            const days = designActualDays;
            const todayIso = localTodayIso();
            function getDH(id: string, di: number) {
              const weekIso = isoMonday(designThisWeekOffset);
              return resolveDayHours(designDailyHours, `${weekIso}-${id}`, di, settings.designRoster[id]?.standardWeeklyHours,
                { weekIso, startDate: settings.designRoster[id]?.startDate, endDate: settings.designRoster[id]?.endDate, rules: settings.designRoster[id]?.scheduleRules, daysOff: settings.designRoster[id]?.daysOff, hoursOff: settings.designRoster[id]?.hoursOff }, paidHolidays).hours;
            }
            // Guaranteed-pay hours — same as getDH except on a paid holiday,
            // where production is 0 but the standard day is still paid.
            function getPayDH(id: string, di: number) {
              const weekIso = isoMonday(designThisWeekOffset);
              return resolveDayHours(designDailyHours, `${weekIso}-${id}`, di, settings.designRoster[id]?.standardWeeklyHours,
                { weekIso, startDate: settings.designRoster[id]?.startDate, endDate: settings.designRoster[id]?.endDate, rules: settings.designRoster[id]?.scheduleRules, daysOff: settings.designRoster[id]?.daysOff, hoursOff: settings.designRoster[id]?.hoursOff }, paidHolidays).payHours;
            }
            const isHolidayDay = (di: number) => paidHolidays.includes(days[di]?.iso ?? '');
            function isDHOverride(id: string, di: number) {
              const weekIso = isoMonday(designThisWeekOffset);
              return resolveDayHours(designDailyHours, `${weekIso}-${id}`, di, settings.designRoster[id]?.standardWeeklyHours,
                { weekIso, startDate: settings.designRoster[id]?.startDate, endDate: settings.designRoster[id]?.endDate, rules: settings.designRoster[id]?.scheduleRules, daysOff: settings.designRoster[id]?.daysOff, hoursOff: settings.designRoster[id]?.hoursOff }, paidHolidays).isOverride;
            }
            function setDHMany(vals: (SelectedCell & { val: number })[]) {
              const weekIso = isoMonday(designThisWeekOffset);
              const next = { ...designDailyHours };
              for (const { id, di, val } of vals) {
                const key = `${weekIso}-${id}`;
                const padded = [...baseDailyArray(next, key, settings.designHours[id]?.[weekIso], isoMonday(0))];
                padded[di] = val;
                next[key] = padded;
              }
              setDesignDailyHours(next);
              update('designDailyHours', next);
            }
            function setDH(id: string, di: number, val: number) { setDHMany([{ id, di, val }]); }
            const isDesignOff = (id: string, di: number) => !!settings.designRoster[id]?.daysOff?.includes(days[di]?.iso ?? '');
            // Row/column selection only picks days you can see (weekend may be hidden) that aren't days off.
            const designPickable = (id: string, di: number) => (view.weekend || di < 5) && !isDesignOff(id, di);
            const designBatchCtx: BatchContext = {
              name: id => designers.find(x => x.id === id)?.name ?? id,
              roster: id => settings.designRoster[id], ratio: id => designers.find(x => x.id === id)?.ratio,
              unavailability: settings.unavailability, holidays: paidHolidays,
            };
            function writeDesignBatch(writes: BatchWrite[]) {
              const next = applyWrites(designDailyHours, writes, (m, key, w) => baseDailyArray(m, key, settings.designHours[w.id]?.[w.weekIso], isoMonday(0)));
              setDesignDailyHours(next);
              update('designDailyHours', next);
            }
            function getMgrTotalDH(id: string, di: number) {
              const weekIso = isoMonday(designThisWeekOffset);
              const override = settings.mgrTotalDailyHours[`${weekIso}-${id}`]?.[di];
              if (override != null) return override;
              const totalTemplate = settings.designRoster[id]?.standardTotalWeeklyHours;
              if (totalTemplate) {
                const employment = { weekIso, startDate: settings.designRoster[id]?.startDate, endDate: settings.designRoster[id]?.endDate, rules: settings.designRoster[id]?.scheduleRules, daysOff: settings.designRoster[id]?.daysOff, hoursOff: settings.designRoster[id]?.hoursOff };
                return isWithinEmployment(di, employment) ? applyTimeOff(totalTemplate[di] ?? 0, di, employment) : 0;
              }
              return getPayDH(id, di);
            }
            function setMgrTotalDH(id: string, di: number, val: number) {
              const key = `${isoMonday(designThisWeekOffset)}-${id}`;
              const padded = [...(settings.mgrTotalDailyHours[key] ?? [null, null, null, null, null, null, null])];
              padded[di] = val;
              const next = { ...settings.mgrTotalDailyHours, [key]: padded };
              update('mgrTotalDailyHours', next);
            }
            function dDailyCost(d: Designer, di: number) {
              const isMgr = (d as {isManager?:boolean}).isManager;
              const h = isMgr ? getMgrTotalDH(d.id, di) : getPayDH(d.id, di);
              return d.payType === 'salary' ? d.annualSalary / 260 : h * d.hourlyRate;
            }
            const teamDailyFrames = (di: number) => designers.reduce((s, d) => {
              const h = getDH(d.id, di); return s + (d.ratio > 0 && h > 0 ? h / d.ratio : 0);
            }, 0);
            const teamDailyCost = (di: number) => designers.reduce((s, d) => s + dDailyCost(d, di), 0);
            const teamWeekFrames = days.reduce((s, _, di) => s + teamDailyFrames(di), 0);
            const plannedToDate = (perDay: (di: number) => number) => plannedThroughToday(days, todayIso, perDay);
            // Rows: everyone employed some day this week, scheduled or not.
            const isScheduledThisWeek = (d: Designer) => {
              const isMgr = !!((settings.designRoster[d.id] as {isManager?:boolean})?.isManager || (d as {isManager?:boolean}).isManager);
              return days.some((_, di) => getDH(d.id, di) > 0 || (isMgr && getMgrTotalDH(d.id, di) > 0));
            };
            // Scheduled people first, then the rest (sort is stable, so drag order holds within each group)
            const visibleDesigners = designers.filter(d => {
              if (isScheduledThisWeek(d)) return true;
              const r = settings.designRoster[d.id];
              const employment = { weekIso: isoMonday(designThisWeekOffset), startDate: r?.startDate, endDate: r?.endDate };
              return days.some((_, di) => isWithinEmployment(di, employment));
            }).sort((a, b) => Number(isScheduledThisWeek(b)) - Number(isScheduledThisWeek(a)));
            return (
              <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
                <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100">
                  <div>
                    <ProductionActualsStatus loading={designActuals.loading} error={designActuals.error} refreshedAt={designActuals.refreshedAt} />
                  </div>
                  <div className="flex items-center gap-2 flex-wrap justify-end">
                    <BatchGoalButton selection={designSel} disabled={!canEditCurrent} />
                    <GridViewMenu options={['times', 'hours', 'output', 'mgrTotal', 'actuals', 'weekend']} />
                    <AddUnavailabilityButton people={designers.map(d => ({ id: d.id, name: d.name }))} list={settings.unavailability ?? []}
                      onChange={n => update('unavailability', n)} defaultDate={days.find(day => day.iso >= todayIso)?.iso ?? days[0]?.iso} />
                    <AddTimeOffButton disabled={!canEditCurrent} defaultDate={days.find(day => day.iso >= todayIso)?.iso ?? days[0]?.iso}
                      people={designers.map(d => ({ id: d.id, name: d.name, daysOff: settings.designRoster[d.id]?.daysOff, hoursOff: settings.designRoster[d.id]?.hoursOff }))}
                      onSave={handleDesignerTimeOffBatch} />
                    <button onClick={() => setDesignThisWeekOffset(Math.max(0, designThisWeekOffset - 1))} disabled={designThisWeekOffset === 0} className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">← Prev</button>
                    <button onClick={() => setDesignThisWeekOffset(Math.min(maxDesignThisWeekOffset, designThisWeekOffset + 1))} disabled={designThisWeekOffset >= maxDesignThisWeekOffset} className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">Next →</button>
                  </div>
                </div>
                <BatchGoalBar selection={designSel} unit="frames" weekIso={isoMonday(designThisWeekOffset)} ctx={designBatchCtx} onWrite={writeDesignBatch} />
                <div className="overflow-x-auto">
                  <table className={`min-w-full text-xs ${view.weekend ? '' : HIDE_WEEKEND}`}>
                    <thead>
                      <tr className="border-b border-slate-100">
                        <th className="sticky left-0 z-10 bg-white px-4 py-3 text-left text-[13px] font-medium text-slate-500 min-w-[190px]">Designer</th>
                        {days.map((d, i) => (
                          <th key={i} className="relative px-1.5 py-3 min-w-[104px]">
                            {designSel.active && <SelectOverlay selected={visibleDesigners.some(dd => designPickable(dd.id, i)) && visibleDesigners.every(dd => !designPickable(dd.id, i) || designSel.has(dd.id, i))}
                              onClick={() => designSel.toggle(visibleDesigners.filter(dd => designPickable(dd.id, i)).map(dd => ({ id: dd.id, di: i })))} title="Select everyone on this day" />}
                            <DayHead label={d.label} iso={d.iso} today={d.iso === todayIso} holiday={isHolidayDay(i)} />
                          </th>
                        ))}
                        <th className="px-3 py-3 text-center text-[13px] font-medium text-slate-500 whitespace-nowrap">Week total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleDesigners.length === 0 && (
                        <tr><td colSpan={days.length + 2} className="px-4 py-6 text-center text-xs text-slate-400">
                          No one is on the roster this week.
                        </td></tr>
                      )}
                      {visibleDesigners.map((d) => {
                        const isMgr = !!((settings.designRoster[d.id] as {isManager?:boolean})?.isManager || (d as {isManager?:boolean}).isManager);
                        const weekFrames = days.reduce((s, _, dayIdx) => { const h = getDH(d.id, dayIdx); return s + (d.ratio > 0 && h > 0 ? h / d.ratio : 0); }, 0);
                        const weekHrs = days.reduce((s, _, dayIdx) => s + (isMgr ? getMgrTotalDH(d.id, dayIdx) : getDH(d.id, dayIdx)), 0);
                        return (
                          <tr key={d.id} {...designRowDrag.rowProps(d.id)} className={`border-b border-slate-100 ${designRowDrag.isOver(d.id) ? 'bg-sky-50' : ''}`}>
                            <td {...designRowDrag.handleProps(d.id)} className={`sticky left-0 z-10 cursor-grab ${designRowDrag.isOver(d.id) ? 'bg-sky-50' : 'bg-white'} px-4 py-2 whitespace-nowrap`}>
                              {designSel.active && <SelectOverlay selected={days.some((_, di) => designPickable(d.id, di)) && days.every((_, di) => !designPickable(d.id, di) || designSel.has(d.id, di))}
                                onClick={() => designSel.toggle(days.map((_, di) => ({ id: d.id, di })).filter(c => designPickable(c.id, c.di)))} title={`Select ${d.name}'s whole week`} />}
                              <PersonCell name={d.name} grip>
                                <MemberTierBadges name={d.name} location={location} dept="Design" fallbackRole={(d as {role?:string}).role} fallbackIsManager={isMgr} />
                                {d.payType === 'salary' && <div className="text-[10px] text-amber-600">salary</div>}
                                {designActuals.unmatched.has(d.name.trim()) && <div className="text-[9px] font-medium text-red-500">MT staff not linked</div>}
                              </PersonCell>
                            </td>
                            {days.map((_, dayIdx) => {
                              const h = getDH(d.id, dayIdx);
                              const isOverride = isDHOverride(d.id, dayIdx);
                              const totalH = isMgr ? getMgrTotalDH(d.id, dayIdx) : h;
                              const frames = d.ratio > 0 && h > 0 ? h / d.ratio : 0;
                              const cost = dDailyCost(d, dayIdx);
                              const holiday = isHolidayDay(dayIdx);
                              const hoursOff = settings.designRoster[d.id]?.hoursOff?.[days[dayIdx].iso] ?? 0;
                              const dayEntries = dayAvailability({ list: settings.unavailability, roster: settings.designRoster[d.id], personId: d.id, personName: d.name, iso: days[dayIdx].iso, weekIso: isoMonday(designThisWeekOffset), di: dayIdx });
                              const avail = showAvail ? dayEntries : [];
                              const unav = avail.some(e => e.kind === 'unavailable');
                              const working = h > 0 || (isMgr && totalH > 0);
                              // With hours and output hidden, a working day's block would only say
                              // "Scheduled" — skip it unless something else in it is turned on.
                              const hideBlock = working && !view.hours && !view.output && !((isMgr && view.mgrTotal) || view.actuals || avail.length > 0 || holiday || hoursOff > 0);
                              const actual = <ProductionActual value={designActuals.getCount(d.name, days[dayIdx].iso, 'design')} loading={designActuals.loading} unit="f" drill={{ name: d.name, start: days[dayIdx].iso, end: days[dayIdx].iso, department: 'design' }} goal={days[dayIdx].iso <= todayIso ? frames : null} />;
                              if (settings.designRoster[d.id]?.daysOff?.includes(days[dayIdx].iso)) {
                                return <td key={dayIdx} className="p-1 align-top"><OffBlock sub={holiday ? 'Holiday' : 'Time off'} /></td>;
                              }
                              return (
                                <td key={dayIdx} className="group relative p-1 align-top">
                                  {designSel.active && <SelectOverlay selected={designSel.has(d.id, dayIdx)} onClick={() => designSel.toggle([{ id: d.id, di: dayIdx }])} title="Select this day" />}
                                  {view.times && <ScheduledTimeBox entries={dayEntries} hours={isMgr ? totalH : h} tone="design" />}
                                  {!hideBlock && (
                                  <ShiftBlock tone={working ? 'design' : holiday ? 'holiday' : unav ? 'unavailable' : avail.length ? 'preferred' : null} edited={isOverride && h > 0}>
                                    {h > 0 ? (
                                      <HoursGoalLines hours={h} ratio={d.ratio} unit="frames" showHours={view.hours} showOutput={view.output}
                                        hoursText={`${round2(h)}h`} onHours={raw => setDH(d.id, dayIdx, raw)}
                                        hoursTitle={holiday
                                          ? (isOverride ? 'Paid holiday — worked hours, paid on top of guaranteed holiday pay' : 'Paid holiday — no production expected, staff still paid. Click to enter hours if someone worked.')
                                          : isOverride ? 'Changed for this day only — click to edit' : 'Following the standard weekly schedule — click to override just this day'} />
                                    ) : (
                                    <InlineNumber
                                      value=""
                                      step="0.5"
                                      title={holiday
                                        ? 'Paid holiday — no production expected, staff still paid. Click to enter hours if someone worked.'
                                        : 'Click to enter hours for this day'}
                                      onChange={raw => setDH(d.id, dayIdx, raw)}
                                      className="block w-full">
                                        <span className="block py-1">{holiday ? 'Holiday' : isMgr && totalH > 0 ? (view.hours ? 'No production' : '') : unav ? 'Unavailable' : 'Available'}</span>
                                    </InlineNumber>
                                    )}
                                    {isMgr && view.mgrTotal && (
                                      <InlineNumber value={totalH || ''} onChange={v => setMgrTotalDH(d.id, dayIdx, v)} placeholder="total h"
                                        title="Total hours (production + managerial) — click to edit"
                                        className="mt-0.5 block text-[10px] font-medium text-violet-700">
                                        {totalH > 0 ? `${round2(totalH)}h total` : '+ total'}
                                      </InlineNumber>
                                    )}
                                    {view.actuals && actual}
                                    <AvailabilityChips entries={avail} iso={days[dayIdx].iso} scheduled={working} list={settings.unavailability ?? []} onChange={n => update('unavailability', n)} />
                                    {holiday && <div className="text-[10px] text-amber-700">holiday pay{hasRates && cost > 0 ? ` ${fmt$(cost)}` : ''}</div>}
                                    {hoursOff > 0 && <div className="text-[10px] font-semibold text-red-500" title="Hours off on the Days off calendar">{hoursOff}h off</div>}
                                  </ShiftBlock>
                                  )}
                                </td>
                              );
                            })}
                            <td className="px-3 py-2 text-center">
                              <div className="font-medium text-indigo-700">{Math.round(weekFrames * 100) / 100}f</div>
                              <div className="text-slate-400 text-[10px]">{round2(weekHrs)}h</div>
                              <ProductionActual
                                value={sumActuals(days.map(day => designActuals.getCount(d.name, day.iso, 'design')))}
                                loading={designActuals.loading}
                                unit="f"
                                drill={{ name: d.name, start: days[0].iso, end: days[days.length - 1].iso, department: 'design' }}
                              />
                              <AheadBehind
                                actual={sumActuals(days.map(day => designActuals.getCount(d.name, day.iso, 'design')))}
                                goal={plannedToDate(dayIdx => { const h = getDH(d.id, dayIdx); return d.ratio > 0 && h > 0 ? h / d.ratio : 0; })}
                                unit="f"
                              />
                            </td>
                          </tr>
                        );
                      })}
                      <tr className="border-t-2 border-slate-200 bg-slate-50 font-semibold">
                        <td className="sticky left-0 bg-slate-50 px-4 py-2 text-xs text-slate-600">Planned total</td>
                        {days.map((_, di) => {
                          const f = Math.round(teamDailyFrames(di) * 100) / 100; const cc = teamDailyCost(di);
                          // h/f ratio excludes managers entirely — neither their hours nor
                          // their frame output count toward it — while `f` above stays the
                          // full team frame total.
                          let designDayRatioHours = 0, designDayRatioFrames = 0;
                          designers.forEach(d => {
                            const isMgr = !!((settings.designRoster[d.id] as {isManager?:boolean})?.isManager || (d as {isManager?:boolean}).isManager);
                            if (isMgr) return;
                            const h = getDH(d.id, di);
                            designDayRatioHours += h;
                            designDayRatioFrames += d.ratio > 0 && h > 0 ? h / d.ratio : 0;
                          });
                          const designDayRatio = designDayRatioFrames > 0 ? designDayRatioHours / designDayRatioFrames : null;
                          return (
                            <td key={di} className={`px-2 py-2 text-center ${isHolidayDay(di) ? 'bg-amber-50/50' : di === 0 ? 'bg-indigo-50/50' : ''}`}>
                              <div className="text-indigo-700">{f}f</div>
                              {designDayRatio !== null && <div className="text-[10px] text-slate-500">{Math.round(designDayRatio * 100) / 100} h/f</div>}
                              {hasRates && isHolidayDay(di) && cc > 0 && <div className="text-[10px] text-amber-600">{fmt$(cc)} paid</div>}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2 text-center font-semibold text-indigo-700">{Math.round(teamWeekFrames * 100) / 100}f</td>
                      </tr>
                      <tr className="border-t-2 border-sky-200 bg-sky-50/60 font-semibold">
                        <td className="sticky left-0 bg-sky-50 px-4 py-2 text-xs text-sky-800">
                          <div>Actual total</div>
                          <div className="text-[9px] font-normal text-sky-600">MT production</div>
                        </td>
                        {days.map((day, di) => (
                          <td key={day.iso} className="px-2 py-2 text-center">
                            <ProductionActual
                              value={sumActuals(designers.map(designer => designActuals.getCount(designer.name, day.iso, 'design')))}
                              loading={designActuals.loading}
                              unit="f"
                              goal={day.iso <= todayIso ? teamDailyFrames(di) : null}
                            />
                          </td>
                        ))}
                        <td className="px-3 py-2 text-center">
                          <ProductionActual
                            value={sumActuals(designers.flatMap(designer => days.map(day => designActuals.getCount(designer.name, day.iso, 'design'))))}
                            loading={designActuals.loading}
                            unit="f"
                          />
                          <AheadBehind
                            actual={sumActuals(designers.flatMap(designer => days.map(day => designActuals.getCount(designer.name, day.iso, 'design'))))}
                            goal={plannedToDate(teamDailyFrames)}
                            unit="f"
                          />
                        </td>
                      </tr>
                      {hasRates && (
                        <PlannedActualCpoRow
                          days={days}
                          dayCost={teamDailyCost}
                          plannedOutput={teamDailyFrames}
                          actualOutput={di => sumActuals(designers.map(designer => designActuals.getCount(designer.name, days[di].iso, 'design')))}
                          dayCellClass={di => isHolidayDay(di) ? 'bg-amber-50/50' : di === 0 ? 'bg-indigo-50/30' : ''}
                        />
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {activeTab === 'schedule' && (
            <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
              <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 flex-wrap gap-2">
                <div className="flex items-center gap-4">
                  <h2 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.hoursPerMember">Hours per designer per week</HelpTip></h2>
                  {hasRates && (
                    <label className="flex items-center gap-1.5 text-xs text-slate-500 cursor-pointer">
                      <input type="checkbox" checked={showCPO} onChange={e => setShowCPO(e.target.checked)} className="rounded" />
                      Show CPO
                    </label>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <InputModeToggle mode={designInputMode} onChange={setDesignInputMode} unitLabel="Frames" />
                  <button onClick={() => setWeekOffset(Math.max(0, weekOffset - WINDOW))} disabled={weekOffset === 0}
                    className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">← Prev</button>
                  <span className="text-xs text-slate-400">
                    {getWeekLabel(weekOffset)} – {getWeekLabel(weekOffset + WINDOW - 1)}
                  </span>
                  <button onClick={() => setWeekOffset(Math.min(WEEKS - WINDOW, weekOffset + WINDOW))} disabled={weekOffset + WINDOW >= WEEKS}
                    className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30">Next →</button>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-100">
                      <th className="sticky left-0 bg-slate-50 px-4 py-2 text-left font-medium text-slate-500 whitespace-nowrap min-w-[140px]">Designer</th>
                      {windowWeeks.map(w => (
                        <th key={w} className="px-1 py-2 text-center font-medium text-slate-500 whitespace-nowrap min-w-[110px]">
                          <WeekHead label={getWeekLabel(w)} now={w === 0} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {designers.map((d, di) => (
                      <tr key={d.id} {...designRowDrag.rowProps(d.id)} className={`border-b border-slate-50 ${designRowDrag.isOver(d.id) ? 'bg-sky-50' : di % 2 === 0 ? '' : 'bg-slate-50/40'}`}>
                        <td {...designRowDrag.handleProps(d.id)} className={`sticky left-0 z-10 cursor-grab ${designRowDrag.isOver(d.id) ? 'bg-sky-50' : di % 2 === 0 ? 'bg-white' : 'bg-slate-50'} px-4 py-2 whitespace-nowrap`}>
                          <PersonCell name={d.name} grip>
                            <MemberTierBadges name={d.name} location={location} dept="Design" fallbackRole={(d as {role?:string}).role} fallbackIsManager={!!((settings.designRoster[d.id] as {isManager?:boolean})?.isManager || (d as {isManager?:boolean}).isManager)} />
                            {d.payType === 'salary' && <div className="text-[10px] text-amber-600">salary</div>}
                          </PersonCell>
                        </td>
                        {windowWeeks.map(w => {
                          const { hrs, frames, cpo, totalHrs } = weekStats(w, d);
                          const isDesignMgr = !!((settings.designRoster[d.id] as {isManager?:boolean})?.isManager || (d as {isManager?:boolean}).isManager);
                          return (
                            <td key={w} className="p-1 align-top">
                              <WeekCell tone="design" mode={designInputMode} hours={hrs} output={frames} outputUnit="frames"
                                totalHours={isDesignMgr ? totalHrs : undefined}
                                cpo={showCPO && (!isDesignMgr || canSeeManagerCPO(d.name)) && cpo !== null ? fmt$(cpo) : null} />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                    {/* Totals row */}
                    <tr className="border-t-2 border-slate-200 bg-slate-50 font-semibold">
                      <td className="sticky left-0 bg-slate-50 px-4 py-2 text-xs text-slate-600">Week total</td>
                      {windowWeeks.map(w => {
                        const t = weeklyTotals[w];
                        return (
                          <td key={w} className={`px-2 py-2 text-center ${w === 0 ? 'bg-indigo-50/50' : ''}`}>
                            <div className="text-indigo-700">{Math.round(t.totalFrames)}f</div>
                            {hasRates && t.totalCPO !== null && (
                              <div className="text-amber-600 text-[10px]">{fmt$(t.totalCPO)}</div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                    {/* Must design row — the minimum this week needs to hit so no client
                        promise in the most recent "Send biweekly bloom update" email (Queue & Turnaround
                        tab) gets missed. Compares against actual output for weeks that have
                        Historicals actuals logged, scheduled capacity otherwise (see
                        designCapacityByWeek) — never below that; a short week just raises
                        next week's minimum, so it self-corrects. */}
                    <tr className="border-t border-slate-100 bg-red-50/40">
                      <td className="sticky left-0 bg-red-50/40 px-4 py-2 text-xs text-slate-500 whitespace-nowrap">Must design</td>
                      {windowWeeks.map(w => {
                        const must      = mustDesignByWeek[w];
                        const scheduled = designCapacityByWeek[w];
                        const short     = must - scheduled;
                        const hpf       = hiringPlan.hoursPerFrame[w] || 1;
                        return (
                          <td key={w} className={`px-2 py-2 text-center ${w === 0 ? 'bg-indigo-50/30' : ''}`}>
                            {short > 0.5 ? (
                              <>
                                <div className="font-semibold text-red-700">{Math.round(must)}f</div>
                                <div className="text-[10px] text-red-400">short {Math.round(short)}f / {Math.round(short * hpf)}h</div>
                              </>
                            ) : (
                              <div className="text-green-600 text-[10px]">on pace</div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── QUEUE & TURNAROUND TAB ──────────────────────────────────────── */}
          {activeTab === 'queue' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-100 rounded-xl p-5">
                <div className="flex items-start justify-between gap-2 flex-wrap mb-1">
                  <h2 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.hiring">Hiring plan — hypothetical new hires</HelpTip></h2>
                </div>
                <p className="text-xs text-slate-400 mb-3">
                  Hours/wk a hypothetical new hire starting that week would average. Affects the Planned column below for that
                  cohort&apos;s own row and for every already-in-shop cohort still waiting in the queue — a hire made now can pull
                  in turnaround for orders already on the shelf, not just future ones.
                </p>
                <div className="overflow-x-auto -mx-1 pb-1">
                  <div className="flex gap-1.5" style={{ width: 'max-content' }}>
                    {Array.from({ length: WEEKS }, (_, w) => w).map(w => {
                      const weekIso = isoMonday(w);
                      const hireCum = hiringPlan.hireHoursByWeek[w];
                      return (
                        <div key={w} className={`flex flex-col items-center gap-0.5 px-1 py-1 rounded ${w === 0 ? 'bg-indigo-50/60' : ''}`}>
                          <span className="text-[9px] text-slate-400 whitespace-nowrap">{getWeekLabel(w)}</span>
                          <input
                            type="number" step="1" placeholder="0"
                            value={settings.newHireHours[weekIso] ?? ''}
                            onChange={e => setNewHireHours(weekIso, parseFloat(e.target.value) || 0)}
                            className="w-12 border border-slate-200 rounded px-1 py-0.5 text-center text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-emerald-300"
                            title={`Hours/wk a hypothetical new hire starting ${fmtDate(weekIso)} would average (negative to remove hours)`}
                          />
                          {hireCum !== 0 && (
                            <span className={`text-[9px] whitespace-nowrap ${hireCum > 0 ? 'text-emerald-600' : 'text-rose-500'}`}>
                              {hireCum > 0 ? '+' : ''}{Math.round(hireCum)}h
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-100 flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.queueTurnaround">Queue &amp; turnaround — every intake week, oldest first</HelpTip></h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      One flow from oldest intake to newest, mixing actual (already-received) cohorts with estimated (not-yet-received)
                      weeks — the underlying math is the same either way. Based on {location} design backlog of{' '}
                      {cohortIntake.remainingQueue.toLocaleString()} orders (from actual bouquets received) and scheduled capacity.
                    </p>
                    {(() => {
                      // Where the FIFO trim currently lands — shown so a drifted
                      // model is obvious at a glance, and as the starting value
                      // when someone corrects it.
                      let trim = cohortIntake.alreadyDesigned;
                      let modeled: { weekOf: string; remaining: number } | null = null;
                      for (const c of cohortIntake.designableCohorts) {
                        if (trim >= c.count) { trim -= c.count; continue; }
                        modeled = { weekOf: c.weekOf, remaining: Math.round(c.count - trim) };
                        break;
                      }
                      const front = settings.designQueueFront;
                      const setFront = (weekOf: string, remaining: number) => update('designQueueFront', {
                        weekOf, remaining: Math.max(0, remaining),
                        setWeek: isoMonday(0),
                        setWeekLogged: cohortIntake.designedByWeek[isoMonday(0)] ?? 0,
                      });
                      return (
                        <div className="flex items-center gap-1.5 flex-wrap mt-2 text-xs text-slate-500">
                          <span>Currently designing intake week of</span>
                          <input
                            type="date"
                            value={front?.weekOf ?? modeled?.weekOf ?? ''}
                            onChange={e => {
                              if (!e.target.value) return;
                              setFront(isoMondayFromDate(new Date(e.target.value + 'T12:00:00')), front?.remaining ?? modeled?.remaining ?? 0);
                            }}
                            title="Any date in the intake week Design is actually working — rounded to that week's Monday"
                            className="border border-slate-200 rounded px-2 py-0.5 text-xs text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300"
                          />
                          <span>with</span>
                          <input
                            type="number" min={0} step={1}
                            value={front?.remaining ?? modeled?.remaining ?? ''}
                            onChange={e => {
                              const weekOf = front?.weekOf ?? modeled?.weekOf;
                              if (weekOf) setFront(weekOf, parseInt(e.target.value) || 0);
                            }}
                            title="How many of that week's bouquets are still undesigned right now"
                            className="w-16 border border-slate-200 rounded px-1 py-0.5 text-center text-xs text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300"
                          />
                          <span>left</span>
                          {front ? (
                            <>
                              <span className="text-[10px] text-slate-400">
                                · confirmed wk of {fmtDate(front.setWeek)}, advancing with logged design output since
                              </span>
                              <button onClick={() => update('designQueueFront', null)}
                                className="text-[10px] text-slate-400 underline hover:text-slate-600">
                                use calibrated estimate
                              </button>
                            </>
                          ) : (
                            <span className="text-[10px] text-slate-400">· estimated from logged design output — correct it if Design is elsewhere</span>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {(() => {
                      const lastSentAt = Object.values(designPromises)
                        .map(p => p.lastConfirmedAt)
                        .sort()
                        .pop();
                      return lastSentAt ? (
                        <span className="text-[10px] text-slate-400 whitespace-nowrap" title="Most recent biweekly bloom update emailed to clients — turnaround goals follow this one">
                          Last sent: {new Date(lastSentAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                        </span>
                      ) : null;
                    })()}
                    <button onClick={() => { loadBloomHistory(); setBloomHistoryOpen(true); }}
                      className="text-xs px-2.5 py-1 border border-slate-200 rounded text-slate-500 hover:bg-slate-50 whitespace-nowrap">
                      Past bloom updates
                    </button>
                    <button onClick={() => setBloomModalOpen(true)}
                      className="text-xs px-2.5 py-1 border border-indigo-200 bg-indigo-50 rounded text-indigo-700 hover:bg-indigo-100 whitespace-nowrap"
                      title="Preview today's biweekly bloom update — locking it in makes it the client-facing promise, and the newest one sent is what turnaround goals follow.">
                      Send biweekly bloom update
                    </button>
                    {(() => {
                      const doneCount = fullPipelineRemaining.filter(r => r.stage === 'fulfilled' || r.stage === 'in_fulfillment').length;
                      return doneCount > 0 ? (
                        <button onClick={() => setShowDoneCohorts(v => !v)}
                          className="text-xs px-2.5 py-1 border border-slate-200 rounded text-slate-500 hover:bg-slate-50 whitespace-nowrap">
                          {showDoneCohorts ? `Hide ${doneCount} completed ▲` : `Show ${doneCount} completed ▼`}
                        </button>
                      ) : null;
                    })()}
                  </div>
                </div>
                <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
                    <table className="min-w-full text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-100 sticky top-0">
                          <th className="px-4 py-2 text-left font-medium text-slate-500 whitespace-nowrap">Intake week</th>
                          <th className="px-3 py-2 text-right font-medium text-slate-500">Bouquets received</th>
                          <th className="px-3 py-2 text-right font-medium text-slate-500">Status</th>
                          <th className="px-3 py-2 text-left font-medium text-slate-500 min-w-[160px]"><HelpTip id="sched.weeksUntilDesigned">Weeks until designed</HelpTip></th>
                          <th className="px-3 py-2 text-center font-medium text-slate-500 whitespace-nowrap">Total to design</th>
                          <th className="px-3 py-2 text-center font-medium text-slate-500 whitespace-nowrap">Total w/ fulfillment</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fullPipelineRemaining
                          .filter(row => showDoneCohorts || !(row.stage === 'fulfilled' || row.stage === 'in_fulfillment'))
                          .map((row, i) => {
                          const done       = row.stage === 'fulfilled' || row.stage === 'in_fulfillment';
                          const inPres     = row.stage === 'still_drying';
                          const notYetIn   = row.stage === 'not_yet_received';
                          const partial    = row.stage === 'partially_designed';
                          const weeksLeft  = done ? null : row.designCompleteWeek;
                          const weeksLeftPlanned = done ? null : row.designCompleteWeekPlanned;
                          const totalToDesign        = (!done && weeksLeft !== null) ? row.weeksElapsed + weeksLeft : null;
                          const totalToDesignPlanned = (!done && weeksLeftPlanned !== null) ? row.weeksElapsed + weeksLeftPlanned : null;
                          // Not-yet-received weeks route through the aggregate simulation,
                          // which floors at PRESERVATION_WEEKS — a bouquet genuinely can't be
                          // designed before it finishes drying, so the real number can never
                          // read below that. But hitting the floor exactly means capacity isn't
                          // the constraint at all, which is worth surfacing as a real "how
                          // overstaffed" number instead of just repeating the floor with no
                          // sense of degree — swap in the unclamped (drying-wait-free) figure
                          // whenever the floor is hit.
                          const futureWeekIdx = notYetIn ? -row.weeksElapsed : null;
                          // The floor is a from-INTAKE concept (a bouquet needs 8 weeks from
                          // ITS OWN receipt before it can be designed) — comparing weeksLeft
                          // (from TODAY, which for a week w row is w + designTotal, always
                          // >= w) against the floor meant this could only ever fire for rows
                          // within the first 8 weeks, structurally never for anything further
                          // out. totalToDesign/-Planned already collapse to the from-intake
                          // total for these rows (weeksElapsed + weeksLeft = -w + w + designTotal
                          // = designTotal), so that's the right thing to floor-check instead.
                          const schedOverstaffed = totalToDesign        !== null && totalToDesign        <= PRESERVATION_WEEKS;
                          const planOverstaffed  = totalToDesignPlanned !== null && totalToDesignPlanned <= PRESERVATION_WEEKS;
                          const schedUnclampedTotal = (futureWeekIdx !== null && schedOverstaffed) ? hiringPlan.scheduledTurnaroundUnclamped[futureWeekIdx] : null;
                          const planUnclampedTotal  = (futureWeekIdx !== null && planOverstaffed)  ? hiringPlan.planTurnaroundUnclamped[futureWeekIdx]      : null;
                          const schedDisplayWeeks = schedUnclampedTotal !== null ? futureWeekIdx! + schedUnclampedTotal : weeksLeft;
                          const planDisplayWeeks  = planUnclampedTotal  !== null ? futureWeekIdx! + planUnclampedTotal  : weeksLeftPlanned;
                          const totalToDesignDisplay        = schedUnclampedTotal !== null ? schedUnclampedTotal : totalToDesign;
                          const totalToDesignPlannedDisplay = planUnclampedTotal  !== null ? planUnclampedTotal  : totalToDesignPlanned;
                          // For received cohorts, the bar below is "weeks until designed" —
                          // how much longer THIS cohort, already in the shop, has to wait.
                          // For not-yet-received weeks that hasn't happened yet, so the
                          // meaningful visual is the total scheduled/planned turnaround
                          // (intake to design-complete) instead — same total the "Total to
                          // design" column shows, matching what the old Future Turnaround
                          // table's single Turnaround column used to visualize.
                          const barWeeks        = notYetIn ? totalToDesignDisplay        : schedDisplayWeeks;
                          const barWeeksPlanned = notYetIn ? totalToDesignPlannedDisplay : planDisplayWeeks;
                          // Real per-cohort Fulfillment queue math (same data Fulfillment's
                          // "Weeks remaining until fulfilled" table shows) — replaces the old
                          // flat +2wk guess. Scheduled-only for now; doesn't yet reflect the
                          // hiring lever above (that only moves Design's own numbers here).
                          const totalWithFulfillment = row.weeksFromNow !== null ? row.weeksElapsed + row.weeksFromNow : null;
                          // Received: same merged source as the "Bouquets received" row on the
                          // preservation Historicals tab — explicit presActuals override, else
                          // the team's logged order totals for that week, else hardcoded history.
                          // Not-yet-received weeks instead get an editable estimate input.
                          const receivedVal = actualIntakeByWeek[row.weekOf] || null;
                          const receivedIsOverride = presActuals[row.weekOf] !== undefined;
                          const _weVal = weeklyEstimates[row.weekOf];
                          const hasOverride = _weVal !== undefined;
                          const overrideVal = hasOverride ? (location === 'Utah' ? _weVal.ut : _weVal.ga) : undefined;
                          const lastYearIso = addDays(row.weekOf, -364);
                          const lastYearActual = actualIntakeByWeek[lastYearIso];
                          // Company-wide multiplier + this location's % share, both set on
                          // the Growth & Distribution tab — see getProjectedIntake above.
                          const companyLastYearActual = companyActualIntakeByWeek[lastYearIso];
                          const multiplier = getCompanyMultiplier(row.weekOf);
                          const locationPct = getLocationPct(row.weekOf);
                          const projected = getProjectedIntake(row.weekOf);
                          const estVal = hasOverride ? overrideVal : (projected !== undefined ? projected : '');
                          // Realized growth multiplier for already-received weeks — same
                          // last-year comparison the not-yet-received rows project forward
                          // with, but computed backward from what actually came in, so you
                          // can see how this year's growth is actually tracking vs. the
                          // multiplier you're planning future weeks around.
                          const actualMultiplier = (receivedVal !== null && lastYearActual !== undefined && lastYearActual > 0)
                            ? receivedVal / lastYearActual : null;
                          // At risk: the live calc now points past a date we already promised
                          // a client. The live numbers above still show the true estimate —
                          // this is purely a flag that the promise needs attention.
                          const promise = designPromises[row.weekOf];
                          const atRisk = !done && weeksLeft !== null && !!promise
                            && addDays(isoMonday(0), weeksLeft * 7) > promise.promisedByDate;
                          return (
                            <tr key={i} className={`border-b border-slate-50 ${
                              done ? 'bg-slate-50 opacity-50' : partial ? 'bg-amber-50/30' : inPres ? 'bg-green-50/30' : weeksLeft === 0 ? 'bg-indigo-50/40' : notYetIn ? 'bg-slate-50/40' : 'hover:bg-slate-50'
                            }`}>
                              <td className="px-4 py-2 font-medium text-slate-700 whitespace-nowrap">
                                {fmtDate(row.weekOf)} <span className="font-normal text-slate-300">wk{getISOWeekNumber(row.weekOf)}</span>
                                {done && <span className="ml-2 text-[10px] bg-slate-200 text-slate-500 rounded px-1 py-px">✓ designed</span>}
                                {partial && <span className="ml-2 text-[10px] bg-amber-100 text-amber-700 rounded px-1 py-px">partially designed</span>}
                                {notYetIn && <span className="ml-2 text-[10px] bg-slate-100 text-slate-400 rounded px-1 py-px">est.</span>}
                                {atRisk && (
                                  <span className="ml-2 text-[10px] bg-red-100 text-red-700 rounded px-1 py-px"
                                    title={`Promised by ${fmtDate(promise!.promisedByDate)} (~${promise!.promisedWeeks} wks in the last bloom update) — currently trending later than that.`}>
                                    behind promise
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right text-slate-600">
                                {notYetIn ? (
                                  <div className="flex flex-col items-end gap-0.5">
                                    <div className="flex items-center gap-1">
                                      <input
                                        type="number"
                                        value={estVal}
                                        placeholder={String(avgIntake)}
                                        min="0"
                                        onChange={e => setWeeklyEstimate(row.weekOf, parseInt(e.target.value) || 0)}
                                        className="w-14 border border-slate-200 rounded px-1.5 py-0.5 text-center text-slate-600 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300"
                                        title="Est. bouquets delivered this week"
                                      />
                                      <span className="text-[10px] text-slate-300">bq</span>
                                    </div>
                                    {hasOverride ? (
                                      <div className="flex items-center gap-1" title="This week's bq value is a manual override — the Growth & Distribution formula is NOT being applied here.">
                                        <span className="text-[10px] text-amber-600 whitespace-nowrap">manual override</span>
                                        <button
                                          onClick={() => clearWeeklyEstimate(row.weekOf)}
                                          className="text-[10px] text-slate-400 hover:text-red-500"
                                          title="Clear override — use the Growth & Distribution formula instead"
                                        >
                                          ✕
                                        </button>
                                      </div>
                                    ) : companyLastYearActual !== undefined && (
                                      <div className="flex items-center gap-1"
                                        title={`Company LY ${companyLastYearActual} × ×${multiplier.toFixed(2)} growth multiplier × ${locationPct.toFixed(0)}% to ${location} — set on the Growth & Distribution tab`}>
                                        <span className="text-[10px] text-slate-400 whitespace-nowrap">
                                          ×{multiplier.toFixed(2)} co. · {locationPct.toFixed(0)}% {location === 'Utah' ? 'UT' : 'GA'}
                                        </span>
                                      </div>
                                    )}
                                  </div>
                                ) : partial ? (
                                  <div className="flex flex-col items-end">
                                    <span className="text-slate-600 font-medium">{row.count}</span>
                                    <span className="text-[10px] text-slate-400 whitespace-nowrap">{row.designedCount} designed / {row.queuedCount} queued</span>
                                    {actualMultiplier !== null && (
                                      <span className="text-[10px] text-slate-400 whitespace-nowrap" title={`${row.count} received vs ${lastYearActual} same week last year`}>
                                        ×{actualMultiplier.toFixed(2)} LY {lastYearActual}
                                      </span>
                                    )}
                                  </div>
                                ) : receivedVal === null ? '—' : (
                                  <div className="flex flex-col items-end">
                                    <span className={receivedIsOverride ? 'text-green-700 font-medium' : 'text-indigo-400'}>{receivedVal}</span>
                                    {actualMultiplier !== null && (
                                      <span className="text-[10px] text-slate-400 whitespace-nowrap" title={`${receivedVal} received vs ${lastYearActual} same week last year`}>
                                        ×{actualMultiplier.toFixed(2)} LY {lastYearActual}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right">
                                <div className="flex flex-col items-end gap-0.5">
                                  {done ? (
                                    <span className="text-slate-400 text-[10px]">complete</span>
                                  ) : partial ? (
                                    <span className="text-amber-700 text-[10px] bg-amber-100 rounded px-1.5 py-0.5">
                                      {row.queuedCount} still in design queue
                                    </span>
                                  ) : inPres ? (
                                    <span className="text-green-700 text-[10px] bg-green-100 rounded px-1.5 py-0.5">
                                      still drying — {row.preservationWeeksLeft ?? 0} wks left
                                    </span>
                                  ) : weeksLeft === 0 ? (
                                    <span className="text-indigo-700 text-[10px] bg-indigo-100 rounded px-1.5 py-0.5">designing now</span>
                                  ) : notYetIn ? (
                                    <span className="text-slate-400 text-[10px] bg-slate-100 rounded px-1.5 py-0.5">not yet received</span>
                                  ) : (
                                    <span className="text-slate-500 text-[10px]">in design queue</span>
                                  )}
                                  {nextCohortProgress?.weekOf === row.weekOf && (
                                    <span className="text-sky-700 text-[10px] bg-sky-50 rounded px-1.5 py-0.5 whitespace-nowrap"
                                      title="Projected from this week's scheduled capacity, not yet actual — the current front-of-queue cohort only needs part of this week's capacity to clear, so the rest is expected to spill into this cohort.">
                                      ~{Math.round(nextCohortProgress.expected)} of {nextCohortProgress.remaining} expected this week
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2">
                                {done ? (
                                  <span className="text-xs text-slate-400 italic">already designed</span>
                                ) : inPres ? (
                                  <span className="text-xs text-slate-400 italic">
                                    enters queue in ~{row.preservationWeeksLeft ?? 0} wks,
                                    then ~{weeksLeft !== null ? weeksLeft - (row.preservationWeeksLeft ?? 0) : '?'} wks in design queue
                                  </span>
                                ) : barWeeks === null ? (
                                  <span className="text-xs text-red-400 italic">not cleared in 104 wks</span>
                                ) : (
                                  <div className="space-y-1">
                                    <div className="flex items-center gap-2">
                                      <span className="text-[10px] text-slate-400 w-14 shrink-0">Scheduled</span>
                                      {barWeeks === 0 ? (
                                        <span className="text-xs font-semibold text-indigo-700">this week</span>
                                      ) : (
                                        <>
                                          <div className="flex-1 bg-slate-100 rounded-full h-1.5 max-w-24">
                                            <div className={`h-1.5 rounded-full ${schedUnclampedTotal !== null ? 'bg-orange-400' : barWeeks <= 4 ? 'bg-green-400' : barWeeks <= 8 ? 'bg-amber-400' : barWeeks <= 14 ? 'bg-orange-400' : 'bg-red-500'}`}
                                              style={{ width: `${Math.min(100, (barWeeks / (notYetIn ? 20 : 16)) * 100)}%` }} />
                                          </div>
                                          <span className={`text-[10px] font-medium whitespace-nowrap ${schedUnclampedTotal !== null ? 'text-orange-700' : barWeeks <= 4 ? 'text-green-700' : barWeeks <= 8 ? 'text-amber-700' : barWeeks <= 14 ? 'text-orange-700' : 'text-red-700'}`}>
                                            ~{barWeeks} wk{barWeeks !== 1 ? 's' : ''}
                                          </span>
                                        </>
                                      )}
                                      {schedUnclampedTotal !== null && (
                                        <span className="text-[9px] text-orange-500 whitespace-nowrap">overstaffed</span>
                                      )}
                                    </div>
                                    {barWeeksPlanned !== null && barWeeksPlanned !== barWeeks && (
                                      <div className="flex items-center gap-2">
                                        <span className="text-[10px] text-emerald-600 w-14 shrink-0">Planned</span>
                                        {barWeeksPlanned === 0 ? (
                                          <span className="text-xs font-semibold text-indigo-700">this week</span>
                                        ) : (
                                          <>
                                            <div className="flex-1 bg-slate-100 rounded-full h-1.5 max-w-24">
                                              <div className={`h-1.5 rounded-full ${planUnclampedTotal !== null ? 'bg-orange-400' : barWeeksPlanned <= 4 ? 'bg-green-400' : barWeeksPlanned <= 8 ? 'bg-amber-400' : barWeeksPlanned <= 14 ? 'bg-orange-400' : 'bg-red-500'}`}
                                                style={{ width: `${Math.min(100, (barWeeksPlanned / (notYetIn ? 20 : 16)) * 100)}%` }} />
                                            </div>
                                            <span className={`text-[10px] font-semibold whitespace-nowrap ${planUnclampedTotal !== null ? 'text-orange-700' : barWeeksPlanned <= 4 ? 'text-green-700' : barWeeksPlanned <= 8 ? 'text-amber-700' : barWeeksPlanned <= 14 ? 'text-orange-700' : 'text-red-700'}`}>
                                              ~{barWeeksPlanned} wk{barWeeksPlanned !== 1 ? 's' : ''}
                                            </span>
                                          </>
                                        )}
                                        {planUnclampedTotal !== null && (
                                          <span className="text-[9px] text-orange-500 whitespace-nowrap">overstaffed</span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 text-center">
                                {totalToDesignDisplay !== null ? (
                                  <div className="space-y-0.5">
                                    <div className={`text-xs font-semibold ${schedUnclampedTotal !== null ? 'text-orange-700' : totalToDesignDisplay <= 10 ? 'text-green-700' : totalToDesignDisplay <= 18 ? 'text-amber-700' : 'text-red-700'}`}>
                                      ~{totalToDesignDisplay} wks <span className="font-normal text-slate-400">· {fmtShortDate(addDays(row.weekOf, totalToDesignDisplay * 7))}</span>
                                    </div>
                                    {totalToDesignPlannedDisplay !== null && totalToDesignPlannedDisplay !== totalToDesignDisplay && (
                                      <div className={`text-[10px] font-medium ${planUnclampedTotal !== null ? 'text-orange-600' : totalToDesignPlannedDisplay <= 10 ? 'text-emerald-600' : totalToDesignPlannedDisplay <= 18 ? 'text-amber-600' : 'text-red-600'}`}>
                                        planned ~{totalToDesignPlannedDisplay} wks · {fmtShortDate(addDays(row.weekOf, totalToDesignPlannedDisplay * 7))}
                                      </div>
                                    )}
                                  </div>
                                ) : done ? <span className="text-xs text-slate-300">—</span>
                                         : <span className="text-xs text-slate-400">TBD</span>}
                              </td>
                              <td className="px-3 py-2 text-center">
                                {totalWithFulfillment !== null ? (
                                  <span className={`text-xs font-semibold ${totalWithFulfillment <= 12 ? 'text-green-700' : totalWithFulfillment <= 20 ? 'text-amber-700' : 'text-red-700'}`}>
                                    ~{totalWithFulfillment} wks <span className="font-normal text-slate-400">· {fmtShortDate(addDays(row.weekOf, totalWithFulfillment * 7))}</span>
                                  </span>
                                ) : done ? <span className="text-xs text-slate-300">—</span>
                                         : <span className="text-xs text-slate-400">TBD</span>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
              </div>
            </div>
          )}

          {bloomModalOpen && (() => {
            const bloomRows: BloomUpdateRow[] = historicalRemaining
              .filter(r => !('alreadyDone' in r && r.alreadyDone) && r.weeksFromNow !== null)
              .map(r => ({ weekOf: r.weekOf, weeksUntilDesigned: r.weeksFromNow as number }));
            return (
              <BloomUpdateModal
                rows={bloomRows}
                location={location}
                onClose={() => setBloomModalOpen(false)}
                onConfirmed={loadDesignPromises}
              />
            );
          })()}
          {bloomHistoryOpen && (
            <BloomHistoryModal
              updates={bloomHistory}
              loading={bloomHistoryLoading}
              location={location}
              onClose={() => setBloomHistoryOpen(false)}
              onDeleted={loadDesignPromises}
            />
          )}

          {/* ── MONTHLY SUMMARY TAB ─────────────────────────────────────────── */}
          {activeTab === 'monthly' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-100">
                  <h2 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.monthlySummary">Monthly summary</HelpTip></h2>
                  <p className="text-xs text-slate-400 mt-0.5">Each week attributed to the month of its Monday. Monthly ratio = total hours ÷ total frames.</p>
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-full text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-100">
                        <th className="px-4 py-2 text-left font-medium text-slate-500">Month</th>
                        <th className="px-3 py-2 text-right font-medium text-slate-500">Weeks</th>
                        <th className="px-3 py-2 text-right font-medium text-slate-500">Total frames</th>
                        <th className="px-3 py-2 text-right font-medium text-slate-500">Total hours</th>
                        <th className="px-3 py-2 text-right font-medium text-slate-500">Monthly ratio</th>
                        {hasRates && <th className="px-3 py-2 text-right font-medium text-slate-500">Total labor</th>}
                        {hasRates && <th className="px-3 py-2 text-right font-medium text-slate-500">Monthly CPO</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {monthlyData.map((m, i) => (
                        <tr key={m.monthKey} className={`border-b border-slate-50 ${i === 0 ? 'bg-indigo-50/40' : 'hover:bg-slate-50'}`}>
                          <td className="px-4 py-2 font-medium text-slate-700 whitespace-nowrap">
                            {m.monthKey}
                            {i === 0 && <span className="ml-2 text-[10px] bg-indigo-100 text-indigo-600 rounded px-1 py-px">current</span>}
                          </td>
                          <td className="px-3 py-2 text-right text-slate-500">{m.weeks}</td>
                          <td className="px-3 py-2 text-right font-medium text-indigo-700">{Math.round(m.totalFrames)}</td>
                          <td className="px-3 py-2 text-right text-slate-500">{Math.round(m.totalHours)}</td>
                          <td className="px-3 py-2 text-right font-medium text-slate-700">
                            {m.monthlyRatio !== null ? `${Math.round(m.monthlyRatio * 100) / 100} hrs/frame` : '—'}
                          </td>
                          {hasRates && <td className="px-3 py-2 text-right text-slate-500">{m.totalCost > 0 ? fmt$(m.totalCost) : '—'}</td>}
                          {hasRates && <td className="px-3 py-2 text-right font-medium text-amber-700">{m.monthlyCPO !== null ? fmt$(m.monthlyCPO) : '—'}</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-100">
                  <h2 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.perDesigner">Per-designer monthly breakdown</HelpTip></h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-full text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-100">
                        <th className="sticky left-0 bg-slate-50 px-4 py-2 text-left font-medium text-slate-500 whitespace-nowrap">Designer</th>
                        {monthlyData.slice(0, 6).map(m => (
                          <th key={m.monthKey} className="px-3 py-2 text-center font-medium text-slate-500 whitespace-nowrap min-w-[120px]">
                            {m.monthKey.split(' ')[0]}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {designers.map((d, di) => (
                        <tr key={d.id} className={di % 2 === 0 ? '' : 'bg-slate-50/40'}>
                          <td className={`sticky left-0 z-10 ${di % 2 === 0 ? 'bg-white' : 'bg-slate-50'} px-4 py-2 whitespace-nowrap`}>
                            <div className="font-medium text-slate-700">
                              {d.name}
                              {d.payType === 'salary' && <span className="ml-1.5 text-[10px] bg-amber-100 text-amber-700 rounded px-1 py-px">salary</span>}
                            </div>
                            <MemberTierBadges name={d.name} location={location} dept="Design" fallbackRole={(d as {role?:string}).role} fallbackIsManager={(d as {isManager?:boolean}).isManager} />
                          </td>
                          {monthlyData.slice(0, 6).map(m => {
                            const s = m.byDesigner[d.id];
                            if (!s || s.frames === 0) return <td key={m.monthKey} className="px-3 py-2 text-center text-slate-200">—</td>;
                            const mCPO = s.cost > 0 && s.frames > 0 ? s.cost / s.frames : null;
                            return (
                              <td key={m.monthKey} className="px-3 py-2 text-center">
                                <div className="font-medium text-indigo-700">{Math.round(s.frames)}f</div>
                                <div className="text-slate-400">{Math.round(s.hrs)}h</div>
                                {hasRates && mCPO !== null && <div className="text-amber-600">{fmt$(mCPO)}</div>}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ── HISTORICALS TAB ─────────────────────────────────────────────── */}
          {activeTab === 'historicals' && (
            <>
              <HistoricalsSection
                department="design"
                location={location}
                members={designers.map(d => ({ id: d.id, name: d.name, payType: d.payType, hourlyRate: d.hourlyRate, annualSalary: d.annualSalary, isManager: (d as {isManager?:boolean}).isManager, excludeFromCPO: (d as {excludeFromCPO?:boolean}).excludeFromCPO }))}
                ordersLabel="frames"
                canSeeManagerCPO={canSeeManagerCPO}
              />
              <DisapprovalRateSection
                location={location}
                memberNames={designers.map(d => d.name)}
              />
            </>
          )}

        </>
      )}

      {/* ── MASTER SCHEDULE ─────────────────────────────────────────────────── */}
      {dept === 'payroll' && (
        <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100">
            <h3 className="text-sm font-semibold text-slate-700"><HelpTip id="sched.rippling">Rippling Payroll Upload</HelpTip></h3>
            <p className="text-xs text-slate-400 mt-0.5">Upload the &quot;Payroll Cost by Location and Department&quot; report from Rippling every two weeks. Data is stored securely and used only for accurate CPO calculations — pay details are never shown to team members.</p>
          </div>
          <div className="p-5">
            <RipplingUpload />
          </div>
        </div>
      )}

      {dept === 'resin' && (
        <>
        <DeptKpiBars dept="resin" location="Utah" kpiState={kpiMetrics} showCPO={hasAnyRates} />
        <ResinPage canEdit={canEditUtah} canViewCPO={canViewCPO} canSeeManagerCPO={canSeeManagerCPO} userRole={userRole}
          // Resin is Utah-only; share this page's list only while it holds Utah's.
          {...(location === 'Utah' && settingsLocation === 'Utah'
            ? { unavailability: settings.unavailability ?? [], onUnavailabilityChange: (n: UnavailabilityEntry[]) => update('unavailability', n) }
            : {})} />
        </>
      )}
      {/* Utah-only, like Resin — shows regardless of the location toggle */}
      {dept === 'bloomstock' && <BloomStockPage canEdit={canEditUtah} canViewCPO={canViewCPO} />}
      {dept === 'master' && (
        <>
        <div className="bg-white border border-slate-100 rounded-xl p-4">
          <div className="flex items-center gap-2 flex-wrap mb-3">
            <span className="text-xs font-medium text-slate-500">Paid holidays</span>
            <span className="text-[11px] text-slate-400">Shared across Utah &amp; Georgia — staff paid, zero production expected</span>
          </div>
          <div className="flex items-center gap-2 flex-wrap mb-3">
            <input type="date" value={pendingHolidayDate} onChange={e => setPendingHolidayDate(e.target.value)}
              className="border border-slate-200 rounded px-2 py-1.5 text-sm text-slate-700 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300" />
            <button onClick={() => { if (pendingHolidayDate) { addHoliday(pendingHolidayDate); setPendingHolidayDate(''); } }}
              disabled={!pendingHolidayDate}
              className="px-4 py-1.5 text-xs font-medium bg-indigo-600 text-white rounded hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
              Add
            </button>
          </div>
          {paidHolidays.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {paidHolidays.map(d => (
                <span key={d} className="inline-flex items-center gap-1.5 text-xs bg-slate-50 border border-slate-200 text-slate-600 px-2.5 py-1 rounded-full">
                  {new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                  <button onClick={() => removeHoliday(d)} className="text-slate-400 hover:text-red-500 transition-colors">×</button>
                </span>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-400">No paid holidays set.</p>
          )}
        </div>
        <MasterScheduleSection
          location={location}
          unavailability={settings.unavailability ?? []}
          onUnavailabilityChange={(n) => update('unavailability', n)}
          paidHolidays={paidHolidays}
          masterAvailability={settings.masterAvailability}
          onAvailabilityChange={(a) => update('masterAvailability', a)}
          designHours={settings.designHours}
          designSchedule={schedule}
          presHours={settings.presHours}
          ffHours={settings.ffHours}
          resinHours={settings.resinHours}
          designRoster={settings.designRoster}
          presRoster={settings.presRoster}
          ffRoster={settings.ffRoster}
          designDailyHours={designDailyHours}
          ffDailyHours={settings.ffDailyHours}
          presDailyHours={settings.presDailyHours}
          resinRoster={Array.isArray(settings.resinRoster) ? settings.resinRoster as ResinMember[] : DEFAULT_RESIN_ROSTER}
          resinDailyHours={settings.resinDailyHours}
          bloomRoster={Array.isArray(settings.bloomStockRoster) ? settings.bloomStockRoster as BloomStockMember[] : DEFAULT_BLOOM_STOCK_ROSTER}
          bloomDailyHours={settings.bloomStockDailyHours ?? {}}
        />
        </>
      )}

    </div>
  );
}

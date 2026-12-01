// Batch goals across a date range.
//
// The This Week grids let a manager select person-days and set one goal (or
// hours) on all of them. This turns that selection into concrete dated
// writes: the selected people × weekdays are repeated over every week in
// [start, end], and each day is checked against the person's employment
// window, time off, paid holidays and (optionally) their availability before
// any hours are written. Pure — no React, so it's unit-testable.

export interface BatchCell { id: string; di: number }          // di: 0=Mon … 6=Sun
export interface BatchTarget { id: string; iso: string; weekIso: string; di: number }
export interface BatchWrite extends BatchTarget { val: number }

export type BatchSkipReason = 'unavailable' | 'timeOff' | 'holiday' | 'notEmployed' | 'noRatio';
export interface BatchResult { applied: number; skipped: Partial<Record<BatchSkipReason, number>> }
export interface BatchOptions { start: string; end: string; respectAvailability: boolean }

export const MAX_BATCH_DAYS = 366;

const DAY_MS = 86400000;
const toUtc  = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fromUtc = (t: number) => new Date(t).toISOString().slice(0, 10);

export function addIsoDays(iso: string, n: number): string { return fromUtc(toUtc(iso) + n * DAY_MS); }
export function weekdayIdx(iso: string): number { return (new Date(toUtc(iso)).getUTCDay() + 6) % 7; }
export function mondayOf(iso: string): string { return addIsoDays(iso, -weekdayIdx(iso)); }
const isIso = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && fromUtc(toUtc(s)) === s;

// Number of days in [start, end] inclusive, or 0 if the range is invalid.
export function rangeDays(start: string, end: string): number {
  if (!isIso(start) || !isIso(end) || end < start) return 0;
  return Math.round((toUtc(end) - toUtc(start)) / DAY_MS) + 1;
}

// Every dated person-day the selection covers in [start, end]: each selected
// (person, weekday) pair lands on every date in the range with that weekday.
export function expandBatch(cells: BatchCell[], start: string, end: string): BatchTarget[] {
  const n = rangeDays(start, end);
  if (n === 0 || n > MAX_BATCH_DAYS) return [];
  const byWeekday = new Map<number, string[]>();
  for (const c of cells) {
    const ids = byWeekday.get(c.di) ?? [];
    if (!ids.includes(c.id)) ids.push(c.id);
    byWeekday.set(c.di, ids);
  }
  const out: BatchTarget[] = [];
  for (let i = 0; i < n; i++) {
    const iso = addIsoDays(start, i);
    const di = weekdayIdx(iso);
    for (const id of byWeekday.get(di) ?? []) out.push({ id, iso, weekIso: mondayOf(iso), di });
  }
  return out;
}

export interface BatchPersonRules {
  // Why this person can't be scheduled on this day, or null if they can.
  // Checked in this order so the reason shown is the most specific one.
  employed:   (t: BatchTarget) => boolean;
  dayOff:     (t: BatchTarget) => boolean;
  holiday:    (t: BatchTarget) => boolean;
  available:  (t: BatchTarget) => boolean;
  ratio:      (id: string) => number | undefined;   // undefined → not on this roster
}

export function planBatch(
  cells: BatchCell[],
  value: { goal: number } | { hours: number },
  opts: BatchOptions,
  rules: BatchPersonRules,
): { writes: BatchWrite[]; result: BatchResult } {
  const skipped: Partial<Record<BatchSkipReason, number>> = {};
  const skip = (r: BatchSkipReason) => { skipped[r] = (skipped[r] ?? 0) + 1; };
  const writes: BatchWrite[] = [];
  for (const t of expandBatch(cells, opts.start, opts.end)) {
    const ratio = rules.ratio(t.id);
    if (ratio === undefined || !rules.employed(t)) { skip('notEmployed'); continue; }
    if (rules.dayOff(t))  { skip('timeOff'); continue; }
    if (rules.holiday(t)) { skip('holiday'); continue; }
    if (opts.respectAvailability && !rules.available(t)) { skip('unavailable'); continue; }
    if ('goal' in value) {
      if (!(ratio > 0)) { skip('noRatio'); continue; }
      writes.push({ ...t, val: Math.round(value.goal * ratio * 100) / 100 });
    } else writes.push({ ...t, val: value.hours });
  }
  return { writes, result: { applied: writes.length, skipped } };
}

const SKIP_LABEL: Record<BatchSkipReason, [string, string]> = {
  unavailable: ['unavailable', 'unavailable'],
  timeOff:     ['time off', 'time off'],
  holiday:     ['holiday', 'holidays'],
  notEmployed: ['not employed', 'not employed'],
  noRatio:     ['no ratio', 'no ratio'],
};

// "skipped 3 unavailable, 1 holiday"
export function describeSkips(skipped: BatchResult['skipped']): string {
  const parts = (Object.keys(SKIP_LABEL) as BatchSkipReason[])
    .filter(r => (skipped[r] ?? 0) > 0)
    .map(r => `${skipped[r]} ${SKIP_LABEL[r][skipped[r] === 1 ? 0 : 1]}`);
  return parts.length ? `skipped ${parts.join(', ')}` : '';
}

// Applies dated writes to a `${weekIso}-${id}` → 7-day hours map. `base`
// returns the array to start from for a key (see baseDailyArray).
export function applyWrites<T extends Record<string, (number | null)[]>>(
  map: T, writes: BatchWrite[], base: (next: T, key: string, w: BatchWrite) => (number | null)[],
): T {
  const next = { ...map } as T;
  for (const w of writes) {
    const key = `${w.weekIso}-${w.id}`;
    const padded = [...base(next, key, w)];
    padded[w.di] = w.val;
    (next as Record<string, (number | null)[]>)[key] = padded;
  }
  return next;
}

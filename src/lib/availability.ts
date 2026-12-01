// Availability rules — pure helpers behind the Unavailability markers on the
// schedule grids and the batch-goal checks. Kept free of React so the rules
// can be unit-tested against real saved entries.

import { activeRuleForDay, isWithinEmployment, type ScheduleRule } from './scheduleResolution.ts';
import type { BatchPersonRules } from './batchGoals.ts';

export interface UnavailabilityEntry {
  id:         string;
  personId:   string;
  personName: string;
  kind:       'unavailable' | 'preferred';   // 'preferred' is shown as Available
  date:       string;                // ISO; first occurrence when repeating
  repeat:     'none' | 'weekly';
  weekdays?:  number[];              // weekly only: 0=Mon … 6=Sun; unset = weekday of `date`
  until?:     string;                // inclusive last date for weekly; blank = no end
  skip?:      string[];              // weekly dates removed individually
  allDay:     boolean;
  start?:     string;                // 'HH:MM' when !allDay
  end?:       string;
  note?:      string;
  createdAt:  string;
  fromStandard?: boolean;            // derived from the roster's standard schedule, never saved
  fromDefault?:  boolean;            // derived "unavailable" for a day with no available time, never saved
  fromFixed?:    boolean;            // derived "unavailable" for a day off in the roster's fixed schedule, never saved
}

export interface AvailabilityPerson { id: string; name: string; group?: string }

// 0=Mon … 6=Sun, matching WEEKDAY_LABELS and the roster rules
function weekdayOf(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  return (new Date(y, m - 1, d).getDay() + 6) % 7;
}

export function weekdaysOf(e: UnavailabilityEntry): number[] {
  return e.weekdays?.length ? e.weekdays : [weekdayOf(e.date)];
}

// Every saved entry that covers this date, before conflicts are resolved.
export function rawEntriesOn(list: UnavailabilityEntry[] | undefined, personId: string, iso: string): UnavailabilityEntry[] {
  if (!list?.length) return [];
  return list.filter(e => {
    if (e.personId !== personId) return false;
    if (e.repeat === 'none') return e.date === iso;
    if (iso < e.date || (e.until && iso > e.until) || e.skip?.includes(iso)) return false;
    return weekdaysOf(e).includes(weekdayOf(iso));
  });
}

const isFullDayOff = (e: UnavailabilityEntry) => e.kind === 'unavailable' && e.allDay;
const newest = (es: UnavailabilityEntry[]) => es.reduce((m, e) => (e.createdAt > m ? e.createdAt : m), '');

// When a day has both "available" and "unavailable all day" entries, the most
// recently added rule wins and the other kind is dropped for that day (a tie
// goes to unavailable). Partial-day unavailability never conflicts — it just
// carves time out of an available day.
export function resolveConflicts(es: UnavailabilityEntry[]): UnavailabilityEntry[] {
  const off = es.filter(isFullDayOff), avail = es.filter(e => e.kind === 'preferred');
  if (!off.length || !avail.length) return es;
  return newest(avail) > newest(off) ? es.filter(e => !isFullDayOff(e)) : es.filter(e => e.kind !== 'preferred');
}

// Entries in effect on this date: newest rule wins on conflicts (see above).
export function entriesOn(list: UnavailabilityEntry[] | undefined, personId: string, iso: string): UnavailabilityEntry[] {
  return resolveConflicts(rawEntriesOn(list, personId, iso));
}

// The roster's standard schedule counts as the preferred schedule: a day with
// standard hours and no hand-entered preference becomes "prefers 9am + those hours".
export function withStandardPreferred(entries: UnavailabilityEntry[], personId: string, personName: string, iso: string, standardHours: number): UnavailabilityEntry[] {
  if (!(standardHours > 0) || entries.some(e => e.kind === 'preferred')) return entries;
  const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
  const start = 9 * 60;
  return [...entries, {
    id: `std-${personId}-${iso}`, personId, personName, kind: 'preferred', date: iso, repeat: 'none',
    allDay: false, start: hhmm(start), end: hhmm(start + Math.round(standardHours * 4) * 15), createdAt: '', fromStandard: true,
  }];
}

// A day with no available time (none entered, no standard-schedule hours) is
// unavailable. Derived only — it never moves a shift (see fitShift).
export function withDefaultUnavailable(entries: UnavailabilityEntry[], personId: string, personName: string, iso: string): UnavailabilityEntry[] {
  if (entries.some(e => e.kind === 'preferred' || (e.kind === 'unavailable' && e.allDay))) return entries;
  return [...entries, {
    id: `none-${personId}-${iso}`, personId, personName, kind: 'unavailable', date: iso, repeat: 'none',
    allDay: true, createdAt: '', fromDefault: true,
  }];
}

// Standard-schedule hours for one day (schedule rule first, then the plain
// template), 0 outside the employment window — the basis for preferred hours.
export function standardHoursOn(r: { standardWeeklyHours?: number[]; startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> } | undefined, weekIso: string, di: number): number {
  const employment = { weekIso, startDate: r?.startDate, endDate: r?.endDate, rules: r?.scheduleRules, daysOff: r?.daysOff, hoursOff: r?.hoursOff };
  if (!isWithinEmployment(di, employment)) return 0;
  return activeRuleForDay(di, employment)?.hours[di] ?? r?.standardWeeklyHours?.[di] ?? 0;
}

// Available that day: has available time (entered, or standard-schedule
// hours) and isn't marked unavailable all day.
export function availableOn(list: UnavailabilityEntry[] | undefined, personId: string, iso: string, standardHours: number) {
  const es = entriesOn(list, personId, iso);
  if (es.some(e => e.kind === 'unavailable' && e.allDay)) return false;
  return standardHours > 0 || es.some(e => e.kind === 'preferred');
}

// The roster's fixed (standard) schedule for one week, as resolved hours per
// day (schedule rule first, then the template; 0 outside employment).
export function fixedWeekHours(r: BatchRosterLike | undefined, weekIso: string): number[] {
  return [0, 1, 2, 3, 4, 5, 6].map(di => standardHoursOn(r, weekIso, di));
}

// Availability for one person-day, with the fixed schedule in charge when
// it's filled in (any day that week has hours):
// - a day with fixed hours is Available (saved availability can still give
//   the time of day, and date-specific "unavailable" still applies);
// - a day with no fixed hours is Unavailable — repeating "available" rules
//   are ignored there, but a one-off "available" for that date still counts.
// With no fixed schedule, saved availability decides, as before.
export function dayAvailability({ list, roster, personId, personName, iso, weekIso, di }: {
  list:       UnavailabilityEntry[] | undefined;
  roster:     BatchRosterLike | undefined;
  personId:   string;
  personName: string;
  iso:        string;
  weekIso:    string;
  di:         number;
}): UnavailabilityEntry[] {
  const week = fixedWeekHours(roster, weekIso);
  const hours = week[di] ?? 0;
  const fixedSet = week.some(h => h > 0);
  let raw = rawEntriesOn(list, personId, iso);
  if (fixedSet && !(hours > 0)) raw = raw.filter(e => !(e.kind === 'preferred' && e.repeat === 'weekly'));
  const es = withStandardPreferred(resolveConflicts(raw), personId, personName, iso, hours);
  if (fixedSet && !(hours > 0) && !es.some(e => e.kind === 'preferred' || (e.kind === 'unavailable' && e.allDay))) {
    return [...es, {
      id: `fixed-${personId}-${iso}`, personId, personName, kind: 'unavailable', date: iso, repeat: 'none',
      allDay: true, createdAt: '', fromDefault: true, fromFixed: true,
    }];
  }
  return withDefaultUnavailable(es, personId, personName, iso);
}

// Rules a batch goal checks per dated person-day (see lib/batchGoals): the
// employment window, Time Off, paid holidays and availability, all read from
// the same roster fields the grids use.
export interface BatchRosterLike { standardWeeklyHours?: number[]; startDate?: string; endDate?: string; scheduleRules?: ScheduleRule[]; daysOff?: string[]; hoursOff?: Record<string, number> }
export function batchRules({ roster, ratio, unavailability, holidays }: {
  roster:         (id: string) => BatchRosterLike | undefined;
  ratio:          (id: string) => number | undefined;
  unavailability: UnavailabilityEntry[] | undefined;
  holidays:       string[];
}): BatchPersonRules {
  return {
    ratio,
    employed:  t => isWithinEmployment(t.di, { weekIso: t.weekIso, startDate: roster(t.id)?.startDate, endDate: roster(t.id)?.endDate }),
    dayOff:    t => !!roster(t.id)?.daysOff?.includes(t.iso),
    holiday:   t => holidays.includes(t.iso),
    available: t => {
      const es = dayAvailability({ list: unavailability, roster: roster(t.id), personId: t.id, personName: '', iso: t.iso, weekIso: t.weekIso, di: t.di });
      return !es.some(e => e.kind === 'unavailable' && e.allDay) && es.some(e => e.kind === 'preferred');
    },
  };
}

export function isUnavailableAllDay(list: UnavailabilityEntry[] | undefined, personId: string, iso: string) {
  return entriesOn(list, personId, iso).some(e => e.kind === 'unavailable' && e.allDay);
}

// ── Rules shown in the batch-goal bar ───────────────────────────────────────
// For a selected person, the rules that affect the days a batch would touch:
// their start/end dates, standard schedule, saved availability (newest first,
// flagged when a newer rule overrides it on some weekdays) and time off.

export interface RuleLine {
  tone: 'available' | 'unavailable' | 'off' | 'info';
  text: string;
  note?: string;          // e.g. "overridden on Thu by a newer rule"
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
function fmtDay(iso: string, refYear: number) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}${y !== refYear ? `, ${y}` : ''}`;
}
function fmtClock(t?: string) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h >= 12 ? 'pm' : 'am'}`;
}
function addDays(iso: string, n: number) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const dayList = (ds: number[]) => [...ds].sort((a, b) => a - b).map(d => DAY[d]).join(', ');

export function describePersonRules({ id, roster, unavailability, start, end, weekdays }: {
  id:             string;
  roster:         BatchRosterLike | undefined;
  unavailability: UnavailabilityEntry[] | undefined;
  start:          string;
  end:            string;
  weekdays:       number[];    // the weekdays selected for this person
}): RuleLine[] {
  const year = Number(start.slice(0, 4));
  const out: RuleLine[] = [];
  const wd = new Set(weekdays);

  // Dates the batch would touch for this person
  const dates: string[] = [];
  for (let iso = start, i = 0; iso <= end && i < 400; iso = addDays(iso, 1), i++) if (wd.has(weekdayOf(iso))) dates.push(iso);

  if (roster?.startDate && roster.startDate > start) out.push({ tone: 'info', text: `Starts ${fmtDay(roster.startDate, year)}`, note: 'earlier days are skipped' });
  if (roster?.endDate && roster.endDate < end) out.push({ tone: 'info', text: `Last day ${fmtDay(roster.endDate, year)}`, note: 'later days are skipped' });

  const std = (roster?.standardWeeklyHours ?? []).map((h, d) => ({ h: h ?? 0, d })).filter(x => x.h > 0 && wd.has(x.d));
  if (std.length) out.push({ tone: 'available', text: `Fixed schedule: ${std.map(x => `${DAY[x.d]} ${x.h}h`).join(', ')}`, note: 'sets which days are available' });
  for (const r of roster?.scheduleRules ?? []) {
    if (!r.enabled || (r.endDate && r.endDate < start) || (r.startDate && r.startDate > end)) continue;
    const days = r.hours.map((h, d) => ({ h, d })).filter(x => x.h != null && wd.has(x.d));
    if (!days.length) continue;
    out.push({ tone: 'available', text: `${r.label || 'Schedule rule'}: ${days.map(x => `${DAY[x.d]} ${x.h}h`).join(', ')}`,
      note: `${r.startDate ? fmtDay(r.startDate, year) : 'any time'} → ${r.endDate ? fmtDay(r.endDate, year) : 'no end'}` });
  }

  // Saved availability that lands on at least one of those dates
  const mine = (unavailability ?? []).filter(e => e.personId === id);
  const hits = new Map<string, { e: UnavailabilityEntry; overriddenOn: Set<number> }>();
  for (const iso of dates) {
    const raw = rawEntriesOn(mine, id, iso);
    const kept = new Set(resolveConflicts(raw).map(e => e.id));
    for (const e of raw) {
      const h = hits.get(e.id) ?? { e, overriddenOn: new Set<number>() };
      if (!kept.has(e.id)) h.overriddenOn.add(weekdayOf(iso));
      hits.set(e.id, h);
    }
  }
  [...hits.values()]
    .sort((a, b) => (a.e.createdAt < b.e.createdAt ? 1 : -1))
    .forEach(({ e, overriddenOn }) => {
      const what = e.kind === 'unavailable' ? 'Unavailable' : 'Available';
      const when = e.allDay ? 'all day' : `${fmtClock(e.start)}–${fmtClock(e.end)}`;
      const span = e.repeat === 'weekly'
        ? `every ${dayList(weekdaysOf(e))} · ${fmtDay(e.date, year)} → ${e.until ? fmtDay(e.until, year) : 'no end'}`
        : fmtDay(e.date, year);
      const overridden = overriddenOn.size
        ? (overriddenOn.size === weekdaysOf(e).length && e.repeat === 'weekly' ? 'overridden by a newer rule' : `overridden on ${dayList([...overriddenOn])} by a newer rule`)
        : undefined;
      out.push({ tone: e.kind === 'unavailable' ? 'unavailable' : 'available', text: `${what} ${when} · ${span}${e.note ? ` · ${e.note}` : ''}`, note: overridden });
    });

  const off = dates.filter(iso => roster?.daysOff?.includes(iso));
  if (off.length) out.push({ tone: 'off', text: `Time off: ${off.slice(0, 4).map(d => fmtDay(d, year)).join(', ')}${off.length > 4 ? ` +${off.length - 4} more` : ''}` });
  return out;
}

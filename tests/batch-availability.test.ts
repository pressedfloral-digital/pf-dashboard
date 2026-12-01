import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planBatch } from '../src/lib/batchGoals.ts';
import { batchRules, entriesOn, describePersonRules, type UnavailabilityEntry } from '../src/lib/availability.ts';

// A Design specialist with no standard schedule: available Mon/Thu (entered
// as preferred), unavailable all day Tue/Thu/Fri/Sat/Sun, starting Dec 1.
const id = 'p1';
const roster = { standardWeeklyHours: [0, 0, 0, 0, 0, 0, 0], startDate: '2026-12-01' };
const base = { personId: id, personName: 'Test', createdAt: '' };
const entries: UnavailabilityEntry[] = [
  { ...base, id: 'a', kind: 'preferred', date: '2026-12-01', repeat: 'weekly', weekdays: [0, 3], until: '2027-06-30', allDay: true },
  { ...base, id: 'b', kind: 'preferred', date: '2026-12-01', repeat: 'weekly', weekdays: [0, 3], allDay: false, start: '09:00', end: '14:00' },
  { ...base, id: 'c', kind: 'unavailable', date: '2026-11-30', repeat: 'weekly', weekdays: [1, 3, 4, 5, 6], until: '2027-11-30', allDay: true },
];
const rules = (list: UnavailabilityEntry[]) => batchRules({ roster: () => roster, ratio: () => 1.33, unavailability: list, holidays: [] });
const wholeWeek = [0, 1, 2, 3, 4, 5, 6].map(di => ({ id, di }));

test('whole-week batch lands only on available days, never before the start date', () => {
  const { writes, result } = planBatch(wholeWeek, { hours: 5 }, { start: '2026-11-30', end: '2026-12-13', respectAvailability: true }, rules(entries));
  // Only Mondays are available: Thu is marked unavailable all day (it wins
  // over the "available" entry), Wed has no available time.
  assert.deepEqual(writes.map(w => w.iso), ['2026-12-07']);
  assert.equal(result.skipped.notEmployed, 1);   // Mon Nov 30, before Dec 1
  assert.equal(result.skipped.unavailable, 12);
});

test('without the unavailable rule, Mon and Thu are the available days', () => {
  const { writes } = planBatch(wholeWeek, { hours: 5 }, { start: '2026-12-07', end: '2026-12-13', respectAvailability: true }, rules(entries.slice(0, 2)));
  assert.deepEqual(writes.map(w => w.iso), ['2026-12-07', '2026-12-10']);
});

// Real createdAt order: available Mon/Thu (16:11, 16:53), then unavailable
// Tue/Thu–Sun (16:55) — so Thursday ends up unavailable.
const dated: UnavailabilityEntry[] = [
  { ...entries[0], createdAt: '2026-12-01T16:11:45Z' },
  { ...entries[1], createdAt: '2026-12-01T16:53:48Z' },
  { ...entries[2], createdAt: '2026-12-01T16:55:58Z' },
];

test('newest rule wins: a later "unavailable" beats earlier "available" on Thursday', () => {
  const { writes } = planBatch([{ id, di: 3 }], { hours: 5 }, { start: '2026-12-07', end: '2026-12-13', respectAvailability: true }, rules(dated));
  assert.equal(writes.length, 0);
});

test('newest rule wins: a later "available" beats an earlier "unavailable"', () => {
  const later: UnavailabilityEntry = { ...base, id: 'd', kind: 'preferred', date: '2026-12-01', repeat: 'weekly', weekdays: [3], allDay: true, createdAt: '2026-12-02T09:00:00Z' };
  const { writes } = planBatch([{ id, di: 3 }], { hours: 5 }, { start: '2026-12-07', end: '2026-12-13', respectAvailability: true }, rules([...dated, later]));
  assert.deepEqual(writes.map(w => w.iso), ['2026-12-10']);
});

test('partial-day unavailability never overrides an available day', () => {
  const partial: UnavailabilityEntry = { ...base, id: 'e', kind: 'unavailable', date: '2026-12-07', repeat: 'none', allDay: false, start: '15:00', end: '18:00', createdAt: '2026-12-03T00:00:00Z' };
  assert.equal(entriesOn([dated[0], partial], id, '2026-12-07').length, 2);
});

test('rules list shows start date, newest-first entries and what was overridden', () => {
  const lines = describePersonRules({ id, roster, unavailability: dated, start: '2026-11-30', end: '2026-12-13', weekdays: [0, 3] });
  assert.equal(lines[0].text, 'Starts Dec 1');
  assert.match(lines[1].text, /^Unavailable all day · every Tue, Thu, Fri, Sat, Sun/);
  assert.equal(lines[1].note, undefined);
  assert.match(lines[2].text, /^Available 9am–2pm · every Mon, Thu/);
  assert.equal(lines[2].note, 'overridden on Thu by a newer rule');
});

// ── Fixed schedule decides availability when it's filled in ────────────────
import { dayAvailability } from '../src/lib/availability.ts';

const fixed = { standardWeeklyHours: [0, 5, 5, 0, 5, 0, 0] };   // Tue, Wed, Fri
const weekIso = '2026-11-30';                                  // Mon
const DAYS = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'];
const day = (list: UnavailabilityEntry[], di: number, r: typeof fixed | undefined = fixed) =>
  dayAvailability({ list, roster: r, personId: 'p', personName: 'P', iso: DAYS[di], weekIso, di });
const isAvail = (es: UnavailabilityEntry[]) => !es.some(e => e.kind === 'unavailable' && e.allDay) && es.some(e => e.kind === 'preferred');
const weeklyMonFri: UnavailabilityEntry = { id: 'w', personId: 'p', personName: 'P', kind: 'preferred', date: '2026-10-28', repeat: 'weekly', weekdays: [0, 1, 2, 3, 4], allDay: false, start: '08:00', end: '16:00', createdAt: '2026-10-28T00:00:00Z' };

test('fixed schedule: days with hours are available, days without are unavailable', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(di => isAvail(day([], di))), [false, true, true, false, true, false, false]);
  assert.ok(day([], 0).some(e => e.fromFixed));
});

test('fixed schedule beats an old weekly "available" rule on its days off, but keeps its time of day', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(di => isAvail(day([weeklyMonFri], di))), [false, true, true, false, true]);
  const tue = day([weeklyMonFri], 1).filter(e => e.kind === 'preferred');
  assert.equal(tue.length, 1);
  assert.equal(tue[0].start, '08:00');
});

test('fixed schedule: one-off dates still count both ways', () => {
  const offTue: UnavailabilityEntry = { id: 'u', personId: 'p', personName: 'P', kind: 'unavailable', date: DAYS[1], repeat: 'none', allDay: true, createdAt: '2026-11-20T00:00:00Z' };
  const inMon: UnavailabilityEntry = { id: 'a', personId: 'p', personName: 'P', kind: 'preferred', date: DAYS[0], repeat: 'none', allDay: true, createdAt: '2026-11-20T00:00:00Z' };
  assert.equal(isAvail(day([offTue], 1)), false);
  assert.equal(isAvail(day([inMon], 0)), true);
});

test('no fixed schedule (all zeros): saved availability decides, as before', () => {
  const empty = { standardWeeklyHours: [0, 0, 0, 0, 0, 0, 0] };
  assert.deepEqual([0, 3, 5].map(di => isAvail(day([weeklyMonFri], di, empty))), [true, true, false]);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandBatch, planBatch, rangeDays, mondayOf, describeSkips, applyWrites, type BatchPersonRules } from '../src/lib/batchGoals.ts';

const always: BatchPersonRules = {
  employed: () => true, dayOff: () => false, holiday: () => false, available: () => true, ratio: () => 0.5,
};

test('default range is one week: cells map to that week only', () => {
  const t = expandBatch([{ id: 'a', di: 0 }, { id: 'a', di: 2 }], '2026-11-30', '2026-12-06');
  assert.deepEqual(t.map(x => x.iso), ['2026-11-30', '2026-12-02']);
  assert.ok(t.every(x => x.weekIso === '2026-11-30'));
});

test('a multi-week range repeats the selected weekdays every week', () => {
  const t = expandBatch([{ id: 'a', di: 0 }, { id: 'b', di: 4 }], '2026-12-01', '2026-12-31');
  // Mondays after Dec 1: 7, 14, 21, 28 · Fridays: 4, 11, 18, 25
  assert.deepEqual(t.filter(x => x.id === 'a').map(x => x.iso), ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']);
  assert.deepEqual(t.filter(x => x.id === 'b').map(x => x.iso), ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25']);
  assert.equal(t.find(x => x.iso === '2026-12-25')!.weekIso, '2026-12-21');
});

test('invalid or oversized ranges produce nothing', () => {
  assert.equal(rangeDays('2026-12-10', '2026-12-01'), 0);
  assert.equal(rangeDays('2026-02-30', '2026-03-01'), 0);
  assert.equal(expandBatch([{ id: 'a', di: 0 }], '2026-01-01', '2028-01-01').length, 0);
  assert.equal(mondayOf('2026-12-06'), '2026-11-30');
});

test('goals skip unavailable days, time off and holidays, with reasons', () => {
  const rules: BatchPersonRules = {
    ...always,
    available: t => t.iso !== '2026-12-14',
    dayOff:    t => t.iso === '2026-12-21',
    holiday:   t => t.iso === '2026-12-28',
  };
  const { writes, result } = planBatch([{ id: 'a', di: 0 }], { goal: 10 }, { start: '2026-12-07', end: '2026-12-28', respectAvailability: true }, rules);
  assert.deepEqual(writes.map(w => [w.iso, w.val]), [['2026-12-07', 5]]);
  assert.deepEqual(result.skipped, { unavailable: 1, timeOff: 1, holiday: 1 });
  assert.equal(describeSkips(result.skipped), 'skipped 1 unavailable, 1 time off, 1 holiday');
});

test('turning availability off schedules over unavailable days but never time off', () => {
  const rules: BatchPersonRules = { ...always, available: () => false, dayOff: t => t.di === 1 };
  const { writes, result } = planBatch([{ id: 'a', di: 0 }, { id: 'a', di: 1 }], { hours: 6 }, { start: '2026-11-30', end: '2026-12-06', respectAvailability: false }, rules);
  assert.deepEqual(writes.map(w => w.iso), ['2026-11-30']);
  assert.deepEqual(result.skipped, { timeOff: 1 });
});

test('people with no ratio are skipped for goals, and off-roster people never written', () => {
  const rules: BatchPersonRules = { ...always, ratio: id => (id === 'a' ? 0 : undefined) };
  const r = planBatch([{ id: 'a', di: 0 }, { id: 'gone', di: 0 }], { goal: 4 }, { start: '2026-11-30', end: '2026-12-06', respectAvailability: true }, rules);
  assert.deepEqual(r.result.skipped, { noRatio: 1, notEmployed: 1 });
});

test('applyWrites writes into each week key and keeps other days', () => {
  const map = { '2026-11-30-a': [8, 8, 8, 8, 8, null, null] };
  const next = applyWrites(map, [
    { id: 'a', iso: '2026-11-30', weekIso: '2026-11-30', di: 0, val: 4 },
    { id: 'a', iso: '2026-12-07', weekIso: '2026-12-07', di: 0, val: 4 },
  ], (m, key) => m[key as keyof typeof m] ?? [null, null, null, null, null, null, null]);
  assert.deepEqual(next['2026-11-30-a'], [4, 8, 8, 8, 8, null, null]);
  assert.deepEqual((next as Record<string, unknown>)['2026-12-07-a'], [4, null, null, null, null, null, null]);
  assert.deepEqual(map['2026-11-30-a'][0], 8); // original untouched
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexRosterHistory, rosterAsOf, buildManagerLookup, type RosterHistoryRow } from '../src/lib/rosterHistory.ts';

function row(p: Partial<RosterHistoryRow>): RosterHistoryRow {
  return {
    location: 'Utah', roster_key: 'designRoster', member_id: 'd1', effective_week: '2026-11-30',
    name: 'Pat Example', ratio: 1.6, role: 'senior', is_manager: false, pay_type: 'hourly',
    hourly_rate: 18, annual_salary: 0, removed: false, source: 'change', ...p,
  };
}

const liveDesign = { d1: { name: 'Pat Example', ratio: 1.2, role: 'master', isManager: false, payType: 'hourly', hourlyRate: 20, standardWeeklyHours: [6, 6, 6, 6, 6, 0, 0] } };

test('a backfill row is not history: the live roster stays', () => {
  const h = indexRosterHistory([row({ effective_week: '2000-01-03', source: 'backfill', ratio: 9 })]);
  assert.equal(rosterAsOf(liveDesign, h, 'Utah', 'designRoster', '2026-10-05'), liveDesign);
});

test('a change counts from its week on; earlier weeks keep what they had', () => {
  const h = indexRosterHistory([
    row({ effective_week: '2000-01-03', source: 'backfill', ratio: 1.2, role: 'master', hourly_rate: 20 }),
    row({ effective_week: '2026-10-05', ratio: 1.6, role: 'senior', hourly_rate: 18 }),
    row({ effective_week: '2026-12-14', ratio: 1.2, role: 'master', hourly_rate: 20 }),
  ]);
  const oct = rosterAsOf(liveDesign, h, 'Utah', 'designRoster', '2026-10-19') as typeof liveDesign;
  assert.equal(oct.d1.ratio, 1.6);
  assert.equal(oct.d1.role, 'senior');
  assert.equal(oct.d1.hourlyRate, 18);
  // Schedule templates are never touched.
  assert.deepEqual(oct.d1.standardWeeklyHours, [6, 6, 6, 6, 6, 0, 0]);
  const dec = rosterAsOf(liveDesign, h, 'Utah', 'designRoster', '2026-12-14') as typeof liveDesign;
  assert.equal(dec.d1.role, 'master');
  // Before the first change: backfill only, so live.
  assert.equal(rosterAsOf(liveDesign, h, 'Utah', 'designRoster', '2026-09-28'), liveDesign);
});

test('Preservation/Fulfillment rate field and Resin array rosters', () => {
  const h = indexRosterHistory([
    row({ roster_key: 'presRoster', member_id: 'p1', hourly_rate: '17.5', ratio: '0.95' }),
    row({ roster_key: 'resinRoster', member_id: 'r1', hourly_rate: 19 }),
  ]);
  const pres = rosterAsOf({ p1: { name: 'Pat Example', ratio: 0.7, rate: 21 } }, h, 'Utah', 'presRoster', '2026-12-07') as Record<string, { rate: number; ratio: number }>;
  assert.equal(pres.p1.rate, 17.5);
  assert.equal(pres.p1.ratio, 0.95);
  const resin = rosterAsOf([{ id: 'r1', name: 'Pat Example', ratio: 0.5, hourlyRate: 25 }], h, 'Utah', 'resinRoster', '2026-12-07') as { hourlyRate: number }[];
  assert.equal(resin[0].hourlyRate, 19);
});

test('someone removed from the roster since is back for weeks they were on it', () => {
  const h = indexRosterHistory([
    row({ effective_week: '2026-10-05', removed: false }),
    row({ effective_week: '2026-11-30', removed: true }),
  ]);
  const live = { d1: { ...liveDesign.d1, _removed: true } };
  assert.equal((rosterAsOf(live, h, 'Utah', 'designRoster', '2026-11-02') as Record<string, { _removed: boolean }>).d1._removed, false);
  assert.equal((rosterAsOf(live, h, 'Utah', 'designRoster', '2026-11-30') as Record<string, { _removed: boolean }>).d1._removed, true);
});

test('manager flag is read for the row\'s own week', () => {
  const rosterRows = [
    { location: 'Utah', key: 'ffRoster', value: { f1: { name: 'Pat Example', isManager: true } } },
    { location: 'Utah', key: 'resinRoster', value: [{ id: 'r1', name: 'Pat Example', isManager: true }] },
  ];
  const h = indexRosterHistory([
    row({ roster_key: 'ffRoster', member_id: 'f1', effective_week: '2000-01-03', source: 'backfill', is_manager: true }),
    row({ roster_key: 'ffRoster', member_id: 'f1', effective_week: '2026-10-05', is_manager: false }),
    row({ roster_key: 'ffRoster', member_id: 'f1', effective_week: '2026-11-30', is_manager: true }),
  ]);
  const isMgr = buildManagerLookup(rosterRows, h);
  assert.equal(isMgr('Utah', 'Fulfillment', ' pat example ', '2026-11-02'), false);
  assert.equal(isMgr('Utah', 'Fulfillment', 'Pat Example', '2026-11-30'), true);
  // No real history that far back: live flag, as before.
  assert.equal(isMgr('Utah', 'Fulfillment', 'Pat Example', '2026-08-03'), true);
  // Resin's ratio has never left managers out.
  assert.equal(isMgr('Utah', 'Resin', 'Pat Example', '2026-11-30'), false);
  // Without any history at all it's the live flag everywhere.
  assert.equal(buildManagerLookup(rosterRows, new Map())('Utah', 'Fulfillment', 'Pat Example', '2026-01-05'), true);
});

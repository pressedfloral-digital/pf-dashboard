import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isHistoricalsWeekLocked } from '../src/lib/historicalsLock.ts';

const locked = (weekOf: string, now: string, dept?: string) => isHistoricalsWeekLocked(weekOf, dept, new Date(now));

test('a month stays open through the 7th of the next month, Mountain time', () => {
  assert.equal(locked('2026-11-02', '2026-12-04T18:00:00Z'), false);
  assert.equal(locked('2026-11-02', '2026-12-08T06:59:00Z'), false); // Dec 7, 11:59pm
  assert.equal(locked('2026-11-02', '2026-12-08T07:01:00Z'), true);  // Dec 8, 12:01am
  assert.equal(locked('2026-10-26', '2026-12-04T18:00:00Z'), true);
});

test('every week of a month locks together, by its Monday', () => {
  assert.equal(locked('2026-11-30', '2026-12-07T18:00:00Z'), false);
  assert.equal(locked('2026-11-30', '2026-12-08T18:00:00Z'), true);
  assert.equal(locked('2026-12-07', '2026-12-08T18:00:00Z'), false);
});

test('December rolls into the next year', () => {
  assert.equal(locked('2026-12-28', '2027-01-07T18:00:00Z'), false);
  assert.equal(locked('2026-12-28', '2027-01-08T18:00:00Z'), true);
});

test('Resin keeps its 62-day window', () => {
  assert.equal(locked('2026-10-12', '2026-12-08T18:00:00Z', 'Resin'), false);
  assert.equal(locked('2026-10-05', '2026-12-08T18:00:00Z', 'resin'), true);
});

test('a malformed week is locked', () => {
  assert.equal(locked('', '2026-12-04T18:00:00Z'), true);
});

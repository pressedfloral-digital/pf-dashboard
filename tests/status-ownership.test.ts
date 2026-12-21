import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATUS_LOG_START, daysSince, enteredStatus, inScope, scopeForProfile, summarize, staffForStatus, usualDays, type StatusItem, type StatusLog } from '../src/lib/statusOwnership.ts';

const now = Date.parse('2026-12-10T00:00:00Z');
const item = (status: string, since: string | null, location = 'Utah'): StatusItem => ({
  key: `${status}|${since}|${location}`, num: '1001', name: 'A', variant: '', status, location,
  orderDate: '', eventDate: '', since, sinceIsAtLeast: false, product: '', flag: null, decision: null, shopifyId: null, uuid: null,
});

test('daysSince handles missing, invalid and future dates', () => {
  assert.equal(daysSince('2026-12-08T00:00:00Z', now), 2);
  assert.equal(daysSince(null, now), null);
  assert.equal(daysSince('not a date', now), null);
  assert.equal(daysSince('2026-12-11T00:00:00Z', now), 0);
});

test('summarize averages only known dates and keeps empty statuses', () => {
  const items = [
    item('readyToFrame', '2026-12-09T00:00:00Z'),
    item('readyToFrame', '2026-12-05T00:00:00Z'),
    item('readyToFrame', null),
    item('approved', '2026-12-01T00:00:00Z'),
  ];
  const [rtf, nr] = summarize(items, ['readyToFrame', 'frameCompleted'], now);
  assert.deepEqual(rtf, { status: 'readyToFrame', count: 3, avgDays: 3, maxDays: 5, atLeast: false, unknown: 1 });
  assert.deepEqual(nr, { status: 'frameCompleted', count: 0, avgDays: null, maxDays: null, atLeast: false, unknown: 0 });
});

test('managers own their department at their location; GMs own all; admins both locations', () => {
  const dm = scopeForProfile({ role: 'manager', location: 'Georgia', department: 'design' });
  assert.deepEqual(dm, { location: 'Georgia', departments: ['Design'] });
  assert.equal(inScope(item('readyToFrame', null, 'Georgia'), dm), true);
  assert.equal(inScope(item('readyToFrame', null, 'Utah'), dm), false);
  assert.equal(inScope(item('glued', null, 'Georgia'), dm), true);
  assert.equal(inScope(item('readyToSeal', null, 'Georgia'), dm), false);

  const gm = scopeForProfile({ role: 'general_manager', location: 'Utah', department: null });
  assert.equal(gm.departments.length, 3);
  assert.equal(gm.location, 'Utah');
  assert.equal(scopeForProfile({ role: 'admin', location: 'Utah', department: null }).location, null);
  // A manager with no recognised department falls back to every department.
  assert.equal(scopeForProfile({ role: 'manager', location: 'Utah', department: null }).departments.length, 3);
});

test('staff comes from the department that owns the status', () => {
  const s = { assignedToUserFirstName: 'Des', preservationUserFirstName: 'Pres', fulfillmentUserFirstName: 'Ful', fulfillmentUserLastName: 'Fill' };
  assert.equal(staffForStatus(s, 'checkedOn'), 'Pres');
  assert.equal(staffForStatus(s, 'approved'), 'Des');
  assert.equal(staffForStatus(s, 'glued'), 'Des');
  assert.equal(staffForStatus(s, 'readyToSeal'), 'Ful Fill');
});

test('enteredStatus uses the logged date and never guesses', () => {
  const log: StatusLog = {
    syncedThrough: '2026-12-09T23:30:00.000Z', caughtUp: true,
    latest: { a: { status: 'approved', entered_at: '2026-12-01T00:00:00+00:00' } },
  };
  const old = '2025-11-01T00:00:00Z', recent = '2026-06-01T00:00:00Z';
  // Logged in this status.
  assert.deepEqual(enteredStatus({ orderProductUuid: 'a', status: 'approved', orderedAt: recent }, log),
    { since: '2026-12-01T00:00:00+00:00', sinceIsAtLeast: false });
  // Moved on since the copy last ran.
  assert.deepEqual(enteredStatus({ orderProductUuid: 'a', status: 'readyToSeal', orderedAt: recent }, log),
    { since: log.syncedThrough, sinceIsAtLeast: false });
  // Not logged: before the log began if the order is that old, otherwise unknown.
  assert.deepEqual(enteredStatus({ orderProductUuid: 'b', status: 'approved', orderedAt: old }, log),
    { since: STATUS_LOG_START, sinceIsAtLeast: true });
  assert.equal(enteredStatus({ orderProductUuid: 'b', status: 'approved', orderedAt: recent }, log).since, null);
  // Half-copied log: a missing or older entry proves nothing.
  const partial = { ...log, caughtUp: false };
  assert.equal(enteredStatus({ orderProductUuid: 'b', status: 'approved', orderedAt: old }, partial).since, null);
  assert.equal(enteredStatus({ orderProductUuid: 'a', status: 'readyToSeal', orderedAt: recent }, partial).since, null);
});

test('usualDays matches location and needs enough finished stays', () => {
  const usual = [
    { status: 'glued', location: null, medianDays: 3, stays: 40 },
    { status: 'glued', location: 'Utah', medianDays: 2, stays: 36 },
    { status: 'glued', location: 'Georgia', medianDays: 9, stays: 4 },
  ];
  assert.equal(usualDays(usual, 'glued', null), 3);
  assert.equal(usualDays(usual, 'glued', 'Utah'), 2);
  assert.equal(usualDays(usual, 'glued', 'Georgia'), null);
  assert.equal(usualDays(usual, 'approved', null), null);
});

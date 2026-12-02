import { test } from 'node:test';
import assert from 'node:assert/strict';
import { daysSince, inScope, scopeForProfile, summarize, staffForStatus, type StatusItem } from '../src/lib/statusOwnership.ts';

const now = Date.parse('2026-12-10T00:00:00Z');
const item = (status: string, since: string | null, location = 'Utah'): StatusItem => ({
  key: `${status}|${since}|${location}`, num: '1001', name: 'A', variant: '', status, location,
  orderDate: '', eventDate: '', since, sinceIsOrderDate: false,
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
  assert.deepEqual(rtf, { status: 'readyToFrame', count: 3, avgDays: 3, maxDays: 5 });
  assert.deepEqual(nr, { status: 'frameCompleted', count: 0, avgDays: null, maxDays: null });
});

test('managers own their department at their location; GMs own all; admins both locations', () => {
  const dm = scopeForProfile({ role: 'manager', location: 'Georgia', department: 'design' });
  assert.deepEqual(dm, { location: 'Georgia', departments: ['Design'] });
  assert.equal(inScope(item('readyToFrame', null, 'Georgia'), dm), true);
  assert.equal(inScope(item('readyToFrame', null, 'Utah'), dm), false);
  assert.equal(inScope(item('glued', null, 'Georgia'), dm), false);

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
  assert.equal(staffForStatus(s, 'glued'), 'Ful Fill');
});

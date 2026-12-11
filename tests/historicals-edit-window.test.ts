import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HISTORICALS_EDIT_WINDOW_DAYS, RESIN_EDIT_WINDOW_DAYS, editWindowDaysFor, isWithinEditWindow,
} from '../src/lib/historicalsEditWindow.ts';

const DAY = 86_400_000;
const monday = '2026-10-05';
const mondayNoon = new Date(`${monday}T12:00:00`).getTime();

test('hours, typed counts and order adjustments share a 31-day window', () => {
  assert.equal(HISTORICALS_EDIT_WINDOW_DAYS, 31);
  for (const dept of ['design', 'preservation', 'fulfillment', undefined]) assert.equal(editWindowDaysFor(dept), 31, String(dept));
});

test('Resin hours and typed counts keep 62 days', () => {
  assert.equal(RESIN_EDIT_WINDOW_DAYS, 62);
  assert.equal(editWindowDaysFor('Resin'), 62);
  assert.equal(editWindowDaysFor('resin'), 62);
});

test('a week stays editable through day 31 and locks after it', () => {
  assert.equal(isWithinEditWindow(monday, mondayNoon), true);
  assert.equal(isWithinEditWindow(monday, mondayNoon + 31 * DAY), true);
  assert.equal(isWithinEditWindow(monday, mondayNoon + 31 * DAY + 1), false);
  assert.equal(isWithinEditWindow(monday, mondayNoon + 62 * DAY), false);
});

test('a Resin week stays editable through day 62', () => {
  assert.equal(isWithinEditWindow(monday, mondayNoon + 62 * DAY, RESIN_EDIT_WINDOW_DAYS), true);
  assert.equal(isWithinEditWindow(monday, mondayNoon + 62 * DAY + 1, RESIN_EDIT_WINDOW_DAYS), false);
});

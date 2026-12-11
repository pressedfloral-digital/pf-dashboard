import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HISTORICALS_EDIT_WINDOW_DAYS, isWithinEditWindow } from '../src/lib/historicalsEditWindow.ts';

const DAY = 86_400_000;
const monday = '2026-10-05';
const mondayNoon = new Date(`${monday}T12:00:00`).getTime();

test('the edit window is about two months', () => {
  assert.equal(HISTORICALS_EDIT_WINDOW_DAYS, 62);
});

test('a week stays editable through day 62 after its Monday', () => {
  assert.equal(isWithinEditWindow(monday, mondayNoon), true);
  assert.equal(isWithinEditWindow(monday, mondayNoon + 31 * DAY + 1), true, 'past the old 31-day limit');
  assert.equal(isWithinEditWindow(monday, mondayNoon + 62 * DAY), true);
});

test('a week locks once it is more than 62 days old', () => {
  assert.equal(isWithinEditWindow(monday, mondayNoon + 62 * DAY + 1), false);
  assert.equal(isWithinEditWindow(monday, mondayNoon + 90 * DAY), false);
});

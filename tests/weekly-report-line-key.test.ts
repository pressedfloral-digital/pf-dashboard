import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weeklyReportLineKeyer } from '../src/lib/weeklyReportLineKey.ts';

const frame = { variantTitle: 'Rectangle / 16x20 / Walnut', status: 'readyToFrame' };

test('identical lines on one order each get their own key, numbered like status-snapshot', () => {
  const key = weeklyReportLineKeyer();
  assert.equal(key('46157', { ...frame, orderProductUuid: 'a' }), '46157|Rectangle / 16x20 / Walnut');
  assert.equal(key('46157', { ...frame, orderProductUuid: 'b' }), '46157|Rectangle / 16x20 / Walnut|1');
  assert.equal(key('46157', { ...frame, orderProductUuid: 'c' }), '46157|Rectangle / 16x20 / Walnut|2');
});

test('numbering is per status, so a line in another status starts again at the plain key', () => {
  const key = weeklyReportLineKeyer();
  key('1', { ...frame, orderProductUuid: 'a' });
  assert.equal(key('1', { ...frame, status: 'glued', orderProductUuid: 'b' }), '1|Rectangle / 16x20 / Walnut');
  assert.equal(key('2', { ...frame, orderProductUuid: 'c' }), '2|Rectangle / 16x20 / Walnut');
});

test('a row repeated with the same orderProductUuid is skipped', () => {
  const key = weeklyReportLineKeyer();
  assert.notEqual(key('1', { ...frame, orderProductUuid: 'a' }), null);
  assert.equal(key('1', { ...frame, orderProductUuid: 'a' }), null);
});

test('rows without an orderProductUuid still get numbered keys', () => {
  const key = weeklyReportLineKeyer();
  assert.equal(key('1', frame), '1|Rectangle / 16x20 / Walnut');
  assert.equal(key('1', frame), '1|Rectangle / 16x20 / Walnut|1');
});

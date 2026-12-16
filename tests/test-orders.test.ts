import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPreviewTestOrderName, isTestOrderName } from '../src/lib/testOrders.ts';

test('known test-order names match regardless of case, spacing and punctuation', () => {
  for (const name of ['Emma Zag', 'emma zagg', '  Taylor   Miller ', 'ANDREW TIRPOK', 'Sarah Ferrill.', 'Hailey Hill', 'test', ' TEST '])
    assert.equal(isTestOrderName(name), true, name);
});

test('real customers who share part of a test name are kept', () => {
  for (const name of ['Emma Zagger', 'Taylor Millers', 'Sarah', 'Miller', 'Emma Zag Smith', 'Test Customer', 'Hailey Testa', 'Hailey', '', null, undefined])
    assert.equal(isTestOrderName(name), false, String(name));
});

test('some names are hidden only on the Preview tab', () => {
  assert.equal(isPreviewTestOrderName('sarah  ebert'), true);
  assert.equal(isPreviewTestOrderName('Emma Zag'), true);
  assert.equal(isPreviewTestOrderName('Sarah Smith'), false);
  assert.equal(isTestOrderName('Sarah Ebert'), false);
});

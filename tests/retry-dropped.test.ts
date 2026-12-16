import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryDropped } from '../src/lib/retryDropped.ts';

test('a dropped connection is tried again; Supabase errors are plain objects', async () => {
  let calls = 0;
  const value = await retryDropped(async () => {
    if (++calls < 3) throw { message: 'TypeError: fetch failed', code: '' };
    return 'ok';
  });
  assert.equal(value, 'ok');
  assert.equal(calls, 3);
});

test('gives up after three drops, and never repeats other errors', async () => {
  let drops = 0, others = 0;
  await assert.rejects(retryDropped(async () => { drops++; throw new TypeError('fetch failed'); }));
  await assert.rejects(retryDropped(async () => { others++; throw { message: 'permission denied' }; }));
  assert.equal(drops, 3);
  assert.equal(others, 1);
});

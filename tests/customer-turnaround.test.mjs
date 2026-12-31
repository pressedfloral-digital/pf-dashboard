import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@/lib/')) {
    return { url: new URL(`../src/lib/${specifier.slice(6)}.ts`, import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier === 'next/server' ? 'next/server.js' : specifier, context);
} });

test('private route serves only the latest exact published cohort for the studio', async t => {
  const secret = 'fixture-turnaround-secret';
  const lineItemId = '9007199254740993';
  const intakeMonday = '2025-12-22';
  const updateSentAt = '2026-01-05T05:30:00+00:00'; // Sunday in Utah, Monday in Georgia
  const row = (weekOf, weeksUntilDesigned) => ({ weekOf, weeksUntilDesigned });
  const update = (sent_at, rows) => ({ sent_at, rows });
  const fixture = {
    Utah: [update(updateSentAt, [row(intakeMonday, 2), row('2025-12-29', 3)]),
      update('2025-12-29T15:00:00Z', [row('2025-12-15', 8)])],
    Georgia: [update(updateSentAt, [row(intakeMonday, 4)])],
  };
  const reads = [];
  let switchedToBloomStock = false;
  let failedTable = null;

  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-only';
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://fixture.invalid');
    const table = url.pathname.split('/').pop();
    reads.push(table);
    if (table === failedTable) return Response.json({ message: 'fixture unavailable' }, { status: 503 });
    if (table === 'bloom_stock_order_tracking') {
      assert.equal(url.searchParams.get('line_item_id'), `eq.${lineItemId}`);
      return Response.json(switchedToBloomStock ? [{ line_item_id: lineItemId }] : []);
    }
    assert.equal(table, 'biweekly_bloom_updates');
    assert.equal(url.searchParams.get('select'), 'sent_at,rows');
    assert.equal(url.searchParams.get('sent_at'), 'not.is.null');
    assert.equal(url.searchParams.get('order'), 'sent_at.desc,id.desc');
    assert.equal(url.searchParams.get('limit'), '1');
    const location = url.searchParams.get('location')?.slice(3);
    return Response.json(fixture[location].slice(0, 1));
  });

  const { NextRequest } = await import('next/server');
  const { GET } = await import('../src/app/api/internal/customer-turnaround/route.ts');
  const lookup = (location, week = intakeMonday, authorization = `Bearer ${secret}`) =>
    GET(new NextRequest(`https://ops.invalid/api/internal/customer-turnaround?${new URLSearchParams({
      location, intakeMonday: week, lineItemId,
    })}`, { headers: { authorization } }));

  delete process.env.CUSTOMER_TURNAROUND_READ_SECRET;
  assert.equal((await lookup('Utah', intakeMonday, 'Bearer undefined')).status, 204);
  process.env.CUSTOMER_TURNAROUND_READ_SECRET = secret;
  assert.equal((await lookup('Utah', intakeMonday, '')).status, 401);
  assert.equal((await lookup('Utah', intakeMonday, 'Bearer staff-fixture')).status, 401);
  assert.equal((await lookup('Unknown')).status, 400);
  assert.equal((await lookup('Utah', '2025-12-23')).status, 400);
  assert.equal((await lookup('Utah', '2026-02-30')).status, 400); // JS can normalize this to a Monday
  assert.deepEqual(reads, []);

  for (const [location, expected] of [['Utah', '2026-01-12'], ['Georgia', '2026-02-02']]) {
    const response = await lookup(location);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { estimatedDesignDate: expected, updateSentAt });
  }
  assert.equal((await lookup('Utah', '2025-12-15')).status, 204);
  assert.equal((await lookup('Georgia', '2025-12-29')).status, 204);

  switchedToBloomStock = true;
  assert.equal((await lookup('Utah')).status, 204);
  switchedToBloomStock = false;
  for (const table of ['biweekly_bloom_updates', 'bloom_stock_order_tracking']) {
    failedTable = table;
    assert.equal((await lookup('Utah')).status, 503);
  }
  failedTable = null;

  fixture.Utah[0].rows = [row(intakeMonday, 2), row(intakeMonday, 3)];
  assert.equal((await lookup('Utah')).status, 204);
  fixture.Utah[0].rows = [row(intakeMonday, '3')];
  assert.equal((await lookup('Utah')).status, 204);
  fixture.Utah[0].rows = [row(intakeMonday, 0)];
  assert.equal((await (await lookup('Utah')).json()).estimatedDesignDate, '2025-12-29');
  fixture.Utah = [];
  assert.equal((await lookup('Utah')).status, 204);
});

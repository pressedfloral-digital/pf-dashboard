import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

Object.assign(process.env, {
  TZ: 'UTC',
  PF_API_URL: 'https://pf.invalid', PF_API_EMAIL: 'test@example.com', PF_API_PASSWORD: 'test-only',
  NEXT_PUBLIC_SUPABASE_URL: 'https://db.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-only',
});

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@/lib/')) {
    return { url: new URL(`../src/lib/${specifier.slice(6)}.ts`, import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
} });

const months = Array.from({ length: 12 }, (_, index) => `2026-${String(12 - index).padStart(2, '0')}`);
const firstItem = {
  orderNumber: 42, uuid: 'line-a', variantTitle: 'Frame', status: 'Design', location: 'Utah',
  orderDateUpdated: '2026-12-04T12:00:00Z',
};
const lastItem = { orderNumber: 99, uuid: 'line-b', status: 'ReadyToPackage' };
const savedRows = [
  { id: 'live', order_product_key: '99|line-b', status: 'ReadyToPackage' },
  { id: 'stale', order_product_key: '42|line-a', status: 'Preservation' },
];

let fixture;
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.href === 'https://pf.invalid/Authentication/Login') return Response.json({ jwt: 'test-only' });
  if (url.origin === 'https://db.invalid' && url.pathname === '/rest/v1/order_status_history') {
    const method = init.method;
    fixture.database.push({
      method,
      params: url.searchParams,
      monthCount: fixture.requests.length,
      prefer: new Headers(init.headers).get('prefer'),
      rows: init.body ? JSON.parse(init.body) : undefined,
    });
    return Response.json(method === 'GET' ? savedRows : []);
  }

  assert.equal(url.origin + url.pathname, 'https://pf.invalid/OrderProducts/WeeklyReport');
  fixture.requests.push(url.searchParams);
  const month = url.searchParams.get('startDate').slice(0, 7);
  fixture.active++;
  fixture.peak = Math.max(fixture.peak, fixture.active);
  try {
    await new Promise(resolve => setImmediate(resolve));
    return fixture.report(month);
  } finally {
    fixture.active--;
  }
};

const { runStatusSnapshot } = await import('../src/lib/status-snapshot.ts');

function setUp(t, report) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-17T12:00:00Z') });
  fixture = { report, requests: [], database: [], active: 0, peak: 0 };
  return fixture;
}

for (const [label, failedIndex, response, maxAttempts = 1] of [
  ['first month exhausts the PF client retries', 0, () => new Response(null, { status: 503 }), 4],
  ['last month exhausts the PF client retries', 11, () => new Response(null, { status: 503 }), 4],
  ['a report request rejects', 3, () => { throw new Error('private upstream detail'); }],
  ['a report is null', 11, () => Response.json(null)],
  ['a report body is missing', 2, () => new Response(null, { status: 204 })],
  ['a report is not an array', 5, () => Response.json({ items: [] })],
  ['a report contains a malformed row', 6, () => Response.json([firstItem, null])],
  ['a row has no status', 9, () => Response.json([{ orderNumber: 44 }])],
  ['a row has a blank status', 10, () => Response.json([{ ...firstItem, status: ' ' }])],
  ['a row has no order number', 11, () => Response.json([{ status: 'Design' }])],
  ['a row has a blank order number', 6, () => Response.json([{ orderNumber: ' ', status: 'Design' }])],
  ['a report contains a malformed status', 7, () => Response.json([{ ...firstItem, status: {} }])],
  ['a report contains a malformed timestamp', 8, () => Response.json([{ ...firstItem, orderDateUpdated: 'invalid' }])],
]) {
  test(`snapshot leaves history alone when ${label}`, async t => {
    const setTimeoutOriginal = globalThis.setTimeout;
    t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) =>
      setTimeoutOriginal(callback, Math.min(delay, 1), ...args));
    const state = setUp(t, month => {
      if (month === months[failedIndex]) return response();
      return Response.json(month === months[0] ? [firstItem] : []);
    });

    const { error, ...counts } = await runStatusSnapshot();
    assert.deepEqual(counts, { scanned: 0, inserted: 0, deleted: 0 });
    assert.match(error, /monthly report/i);
    assert.doesNotMatch(error, /private upstream detail/);
    assert.deepEqual(state.database, []);
    const requested = state.requests.map(params => params.get('startDate').slice(0, 7));
    assert.deepEqual(requested.slice(0, failedIndex + 1), months.slice(0, failedIndex + 1));
    assert.ok(requested.slice(failedIndex + 1).every(month => month === months[failedIndex]));
    assert.ok(requested.length <= failedIndex + maxAttempts, 'only the PF client may retry the failed month');
    assert.equal(state.peak, 1);
  });
}

test('snapshot reads all 12 reports serially before reconciling history', async t => {
  const secondItem = { ...firstItem, uuid: 'line-c', location: null, orderDateUpdated: null };
  const fallback = { shopifyOrderNumber: '43', variantTitle: 'Frame', status: 'Design' };
  const state = setUp(t, month => {
    if (month === months[0]) return Response.json([firstItem, secondItem, fallback, fallback]);
    if (month === months[11]) return Response.json([lastItem, { ...firstItem, location: 'Georgia' }]);
    return Response.json([]);
  });

  assert.deepEqual(await runStatusSnapshot(), { scanned: 5, inserted: 5, deleted: 1 });
  assert.equal(state.peak, 1);
  assert.deepEqual(state.requests.map(params => params.get('startDate')), months.map(month => `${month}-01`));
  assert.deepEqual(state.requests.map(params => params.get('endDate')), [
    '2026-12-17', '2026-11-30', '2026-10-31', '2026-09-30', '2026-08-31', '2026-07-31',
    '2026-06-30', '2026-05-31', '2026-04-30', '2026-03-31', '2026-02-28', '2026-01-31',
  ]);
  assert.ok(state.requests.every(params => params.get('pageSize') === '1000'));
  assert.ok(state.database.every(call => call.monthCount === 12));
  assert.deepEqual(state.database.map(call => call.method), ['GET', 'DELETE', 'POST', 'POST']);
  const [, deletion, insert, locations] = state.database;
  assert.equal(deletion.params.get('id'), 'in.(stale)');
  assert.equal(insert.params.get('on_conflict'), 'order_product_key,status');
  assert.match(insert.prefer, /resolution=ignore-duplicates/);
  assert.deepEqual(insert.rows.map(row => row.order_product_key), ['42|line-a', '42|line-c', '43|Frame', '43|Frame|1', '99|line-b']);
  assert.equal(insert.rows[0].entered_at, firstItem.orderDateUpdated);
  assert.match(locations.prefer, /resolution=merge-duplicates/);
  assert.deepEqual(locations.rows, [
    { order_product_key: '42|line-a', status: 'Design', location: 'Utah', staff_name: null },
  ]);
});

test('12 empty reports succeed without touching saved history', async t => {
  const state = setUp(t, () => Response.json([]));
  assert.deepEqual(await runStatusSnapshot(), { scanned: 0, inserted: 0, deleted: 0 });
  assert.equal(state.requests.length, 12);
  assert.deepEqual(state.database, []);
});

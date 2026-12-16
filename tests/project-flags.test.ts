import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearedBy, closestOrder, flagProject, type FlagInput, type ShopifyOrderFacts } from '../src/lib/projectFlags.ts';

const now = Date.parse('2026-12-16T00:00:00Z');
const project = (o: Partial<FlagInput> = {}): FlagInput => ({
  notAProject: false, orderedAt: '2026-06-01T00:00:00Z', variantId: '1', productTitle: 'Pressed Frame', variantTitle: '16x20',
  since: '2026-12-10T00:00:00Z', sinceIsAtLeast: false, ...o,
});
const line = { variantId: '1', title: 'Pressed Frame', variant: '16x20', quantity: 1, unshipped: 1, shippedAt: null as string | null };
const order = (o: Partial<ShopifyOrderFacts> = {}): ShopifyOrderFacts => ({
  id: '9', createdAt: '2026-06-01T00:00:00Z', cancelled: false, refunded: false, archived: false, staffEmail: false, lines: [line], ...o,
});
const OLD = '2026-10-20T00:00:00Z'; // 57 days: past "active", not yet stale

test('a normal open order is not flagged', () => {
  assert.equal(flagProject(project(), [order()], now), null);
  // Another line shipping (a bloom box) says nothing about this one.
  const box = { ...line, variantId: '2', title: 'Bloom box', unshipped: 0, shippedAt: '2026-07-01T00:00:00Z' };
  assert.equal(flagProject(project(), [order({ lines: [box, line] })], now), null);
});

test('labels, deposits and gift cards are hidden whatever Shopify says', () => {
  assert.equal(flagProject(project({ notAProject: true }), undefined, now), 'notAProject');
});

test('refunds hide old projects but ask about ones that could still be in production', () => {
  for (const o of [order({ cancelled: true }), order({ refunded: true }), order({ lines: [{ ...line, quantity: 0, unshipped: 0 }] })]) {
    assert.equal(flagProject(project({ since: OLD }), [o], now), 'refunded');
    assert.equal(flagProject(project(), [o], now), 'refundedActive');
    assert.equal(flagProject(project({ since: null }), [o], now), 'refundedActive');
  }
});

test('shipped needs a real shipment with no movement since', () => {
  const shipped = (shippedAt: string) => [order({ lines: [{ ...line, unshipped: 0, shippedAt }] })];
  assert.equal(flagProject(project({ since: OLD }), shipped('2026-10-25T00:00:00Z'), now), 'shipped');
  assert.equal(flagProject(project({ since: '2026-12-10T00:00:00Z' }), shipped('2026-10-25T00:00:00Z'), now), 'shippedActive');
  // Shipped before the status log begins and never moved since it did.
  const old = [order({ createdAt: '2025-03-01T00:00:00Z', lines: [{ ...line, unshipped: 0, shippedAt: '2025-08-01T00:00:00Z' }] })];
  assert.equal(flagProject(project({ orderedAt: '2025-03-01T00:00:00Z', since: '2026-01-01T00:00:00Z', sinceIsAtLeast: true }), old, now), 'shipped');
  // Fulfilled at checkout (in-person sale): not a shipment.
  assert.equal(flagProject(project(), shipped('2026-06-01T00:05:00Z'), now), null);
});

test('missing, archived, staff and stale projects go to review', () => {
  assert.equal(flagProject(project(), [], now), 'notInShopify');
  assert.equal(flagProject(project(), [order({ archived: true })], now), 'archived');
  assert.equal(flagProject(project(), [order({ staffEmail: true })], now), 'staff');
  assert.equal(flagProject(project({ since: '2026-09-01T00:00:00Z' }), [order()], now), 'stale90');
  assert.equal(flagProject(project({ since: '2026-01-01T00:00:00Z' }), [order()], now), 'stale180');
});

test('an order not checked yet is never called missing', () => {
  assert.equal(flagProject(project(), undefined, now), null);
});

test('a reused order number takes the order closest in date', () => {
  const a = order({ id: 'a', createdAt: '2022-01-01T00:00:00Z' }), b = order({ id: 'b' });
  assert.equal(closestOrder([a, b], '2026-06-02T00:00:00Z')?.id, 'b');
});

test('a review holds only for the same reason and status', () => {
  const review = { flag: 'stale90', status: 'readyToFrame', by: 'Sam', at: '2026-12-16T00:00:00Z' };
  assert.deepEqual(clearedBy(review, 'stale90', 'readyToFrame'), { by: 'Sam', at: '2026-12-16T00:00:00Z' });
  assert.equal(clearedBy(review, 'refundedActive', 'readyToFrame'), null);
  assert.equal(clearedBy(review, 'stale90', 'frameCompleted'), null);
  assert.equal(clearedBy(review, null, 'readyToFrame'), null);
  assert.equal(clearedBy(undefined, 'stale90', 'readyToFrame'), null);
  // Clearly-not-work projects can't be cleared back into the counts.
  assert.equal(clearedBy({ ...review, flag: 'refunded' }, 'refunded', 'readyToFrame'), null);
});

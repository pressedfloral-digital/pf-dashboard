import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planOrdersSource } from '../src/lib/actualsOrdersSource.ts';

const base = { actualOrders: 0, ordersEdited: false, isAdmin: false };

test('typing an order count locks the row so the sync never overwrites it', () => {
  const plan = planOrdersSource({ ...base, department: 'design', existing: null, actualOrders: 12, ordersEdited: true });
  assert.deepEqual(plan, { needsAdmin: false, ordersSource: 'manual' });
});

test('retyping the same count on an unsynced row still locks it', () => {
  const existing = { actual_orders: 0, orders_source: 'auto', synced_orders: null };
  const plan = planOrdersSource({ ...base, department: 'design', existing, actualOrders: 0, ordersEdited: true });
  assert.equal(plan.ordersSource, 'manual');
});

test('a manager can enter orders on a Resin row an hours-only edit labelled auto', () => {
  // The Nov 16 2026 Resin rows: created by an hours-only save, never synced.
  const existing = { actual_orders: 0, orders_source: 'auto', synced_orders: null };
  const plan = planOrdersSource({ ...base, department: 'Resin', existing, actualOrders: 40, ordersEdited: true });
  assert.deepEqual(plan, { needsAdmin: false, ordersSource: 'manual' });
});

test('a new row from an hours-only edit stays auto so the sync fills orders — Resin same as Design', () => {
  for (const department of ['preservation', 'design', 'fulfillment', 'Resin']) {
    assert.equal(planOrdersSource({ ...base, department, existing: null }).ordersSource, 'auto', department);
  }
});

test('a department the sync never covers keeps hours-only rows manual', () => {
  assert.equal(planOrdersSource({ ...base, department: 'bloom_stock', existing: null }).ordersSource, 'manual');
});

test('only an admin can change a synced Resin count, same as Design', () => {
  const existing = { actual_orders: 30, orders_source: 'auto', synced_orders: 30 };
  const args = { ...base, department: 'Resin', existing, actualOrders: 35, ordersEdited: true };
  assert.equal(planOrdersSource(args).needsAdmin, true);
  assert.equal(planOrdersSource({ ...args, isAdmin: true }).ordersSource, 'manual');
});

test('an hours-only edit keeps a manual row manual', () => {
  const existing = { actual_orders: 9, orders_source: 'manual', synced_orders: 7 };
  const plan = planOrdersSource({ ...base, department: 'design', existing, actualOrders: 9 });
  assert.equal(plan.ordersSource, 'manual');
});

test('only an admin can change a count the sync wrote', () => {
  const existing = { actual_orders: 20, orders_source: 'auto', synced_orders: 20 };
  const args = { ...base, department: 'design', existing, actualOrders: 25, ordersEdited: true };
  assert.equal(planOrdersSource(args).needsAdmin, true);
  assert.deepEqual(planOrdersSource({ ...args, isAdmin: true }), { needsAdmin: false, ordersSource: 'manual' });
});

test('a non-admin retyping a synced count leaves it sync-owned', () => {
  const existing = { actual_orders: 20, orders_source: 'auto', synced_orders: 20 };
  const plan = planOrdersSource({ ...base, department: 'design', existing, actualOrders: 20, ordersEdited: true });
  assert.deepEqual(plan, { needsAdmin: false, ordersSource: 'auto' });
});

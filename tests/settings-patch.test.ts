import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffOps, applyOps, deepEqual } from '../src/lib/settingsPatch.ts';

const roster = {
  a: { name: 'Ann', ratio: 1.5, hourlyRate: 20, standardWeeklyHours: [8, 8, 8, 8, 8, 0, 0] },
  b: { name: 'Bo',  ratio: 2,   hourlyRate: 18 },
};

test('diff of equal values is empty', () => {
  assert.deepEqual(diffOps(roster, structuredClone(roster)), []);
});

test('field edits become field-level ops; arrays are replaced whole', () => {
  const next = structuredClone(roster);
  next.a.hourlyRate = 22;
  next.a.standardWeeklyHours[0] = 6;
  assert.deepEqual(diffOps(roster, next), [
    { op: 'set', path: ['a', 'hourlyRate'], value: 22 },
    { op: 'set', path: ['a', 'standardWeeklyHours'], value: [6, 8, 8, 8, 8, 0, 0] },
  ]);
});

test('added and removed members', () => {
  const next: Record<string, unknown> = structuredClone(roster);
  delete next.b;
  next.c = { name: 'Cy', ratio: 1 };
  assert.deepEqual(diffOps(roster, next), [
    { op: 'set', path: ['c'], value: { name: 'Cy', ratio: 1 } },
    { op: 'delete', path: ['b'] },
  ]);
});

test('undefined fields count as absent', () => {
  assert.deepEqual(diffOps({ a: 1 }, { a: 1, b: undefined }), []);
  assert.deepEqual(diffOps({ a: 1, b: 2 }, { a: 1, b: undefined }), [{ op: 'delete', path: ['b'] }]);
});

test('scalars, nulls and lists are replaced at the root', () => {
  assert.deepEqual(diffOps(45, 50), [{ op: 'set', path: [], value: 50 }]);
  assert.deepEqual(diffOps(null, { weekOf: 'x' }), [{ op: 'set', path: [], value: { weekOf: 'x' } }]);
  assert.deepEqual(diffOps([{ id: 1 }], [{ id: 2 }]), [{ op: 'set', path: [], value: [{ id: 2 }] }]);
  assert.deepEqual(diffOps(undefined, {}), [{ op: 'set', path: [], value: {} }]);
});

test('apply(diff(a, b)) on a gives b, without mutating a', () => {
  const next: Record<string, unknown> = structuredClone(roster);
  (next.a as Record<string, unknown>).ratio = 3;
  delete next.b;
  next.d = { name: 'Di', hoursOff: { '2026-12-01': 4 } };
  const before = structuredClone(roster);
  assert.ok(deepEqual(applyOps(roster, diffOps(roster, next)), next));
  assert.deepEqual(roster, before);
});

test("two people's edits to different members both survive", () => {
  const mine = structuredClone(roster);   mine.a.hourlyRate = 25;
  const theirs = structuredClone(roster); theirs.b.ratio = 2.5;
  const server = applyOps(roster, diffOps(roster, theirs));
  const merged = applyOps(server, diffOps(roster, mine)) as typeof roster;
  assert.equal(merged.a.hourlyRate, 25);
  assert.equal(merged.b.ratio, 2.5);
});

test('set creates missing parents; delete of a missing path is a no-op', () => {
  assert.deepEqual(applyOps(null, [{ op: 'set', path: ['m', '2026-11-30'], value: 8 }]), { m: { '2026-11-30': 8 } });
  assert.deepEqual(applyOps({ m: 5 }, [{ op: 'set', path: ['m', 'x'], value: 1 }]), { m: { x: 1 } });
  assert.deepEqual(applyOps({ a: 1 }, [{ op: 'delete', path: ['z', 'y'] }]), { a: 1 });
  assert.equal(applyOps(null, [{ op: 'delete', path: ['z'] }]), null);
});

test('array paths index into existing arrays (resinRoster role sync)', () => {
  const list = [{ name: 'A', role: 'specialist' }, { name: 'B' }];
  assert.deepEqual(applyOps(list, [{ op: 'set', path: ['1', 'role'], value: 'senior' }]),
    [{ name: 'A', role: 'specialist' }, { name: 'B', role: 'senior' }]);
  assert.deepEqual(list[1], { name: 'B' });
});

test('rebasing local edits onto a newer server value', () => {
  // base = what we last got from the server; local = base + our unsaved edit;
  // server = base + someone else's edit. Result keeps both.
  const base = { w1: { a: 8, b: 8 } };
  const local = { w1: { a: 6, b: 8 } };
  const server = { w1: { a: 8, b: 4 }, w2: { a: 8 } };
  assert.deepEqual(applyOps(server, diffOps(base, local)), { w1: { a: 6, b: 4 }, w2: { a: 8 } });
});

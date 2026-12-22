import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESERVATION_WEEKS, simulateDesignTurnarounds, simulateStaffedTurnarounds } from '../src/lib/designTurnaround.ts';

const WEEKS = 52;
const flat = (n: number) => Array.from({ length: WEEKS }, () => n);
const finishWeeks = (t: (number | null)[]) => t.flatMap((v, w) => v === null ? [] : [w + v]);

test('staffed-for matches the real turnaround while there is a backlog', () => {
  const args = [1000, flat(100), flat(100)] as const;
  assert.deepEqual(simulateStaffedTurnarounds(...args), simulateDesignTurnarounds(...args));
});

test('when Design outpaces intake, the real turnaround stops at drying time and staffed-for keeps falling', () => {
  const real = simulateDesignTurnarounds(600, flat(50), flat(100));
  const staffed = simulateStaffedTurnarounds(600, flat(50), flat(100));
  assert.equal(Math.min(...real as number[]), PRESERVATION_WEEKS);
  assert.equal(staffed[40], 0);
  // No sudden drop when the real number reaches the floor.
  staffed.slice(1).forEach((v, i) => assert.ok(staffed[i]! - v! <= 1, `week ${i + 1}`));
});

test('real dates never go backward or beat drying time, and staffed-for never exceeds real', () => {
  let seed = 7;
  const rand = (n: number) => { seed = (seed * 16807) % 2147483647; return seed % n; };
  for (let run = 0; run < 2000; run++) {
    const intake = flat(0).map(() => rand(230)), capacity = flat(0).map(() => rand(200)), queue = rand(900);
    const real = simulateDesignTurnarounds(queue, intake, capacity);
    const staffed = simulateStaffedTurnarounds(queue, intake, capacity);
    const finish = finishWeeks(real);
    finish.slice(1).forEach((f, i) => assert.ok(f >= finish[i]));
    real.forEach((r, w) => {
      if (r === null) return;
      assert.ok(r >= PRESERVATION_WEEKS);
      assert.ok(staffed[w] !== null && staffed[w]! <= r);
    });
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESERVATION_WEEKS, projectDesignOutput, simulateDesignTurnarounds, simulateFulfillmentTurnarounds, simulateStaffedTurnarounds } from '../src/lib/designTurnaround.ts';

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

test('design output is capacity while there is a backlog, then falls to intake', () => {
  // 300 waiting, 50 more a week, 100 capacity: week 0 leaves 200, and each later
  // week nets -50, so the queue runs out in week 4.
  const output = projectDesignOutput(300, flat(50), flat(100));
  assert.equal(output.length, WEEKS * 2);
  assert.deepEqual(output.slice(0, 7), [100, 100, 100, 100, 100, 50, 50]);
  assert.ok(output.slice(5).every(o => o === 50));
});

test('design output stays at capacity when the backlog never empties', () => {
  assert.ok(projectDesignOutput(500, flat(120), flat(100)).every(o => o === 100));
});

test('a backlog that clears after the last tracked week still drops to intake', () => {
  // 690 left after week 0, then -10 a week, so it runs out around week 69.
  const output = projectDesignOutput(790, flat(90), flat(100));
  assert.equal(output[WEEKS], 100);
  assert.equal(output.at(-1), 90);
});

test("this week's cohort is not added twice, and output already logged is not handed over again", () => {
  assert.equal(projectDesignOutput(30, flat(50), flat(100))[0], 30);
  const logged = projectDesignOutput(300, flat(50), flat(80), 80);
  assert.equal(logged[0], 0);
  assert.equal(logged[1], 80);
});

test("this week's Design output stays in Fulfillment's line for later weeks", () => {
  // 300 waiting + 100 this week - 100 done leaves 300, so next week's 100 make 400.
  const turnaround = simulateFulfillmentTurnarounds(300, flat(100), flat(100));
  assert.deepEqual(turnaround.slice(0, 3), [3, 3, 3]);
});

test("Fulfillment's estimate for this week is the same before and after Design logs it", () => {
  const before = projectDesignOutput(500, flat(80), flat(100));
  const after = projectDesignOutput(400, flat(80), flat(100), 100);
  assert.equal(
    simulateFulfillmentTurnarounds(300, before, flat(90))[0],
    simulateFulfillmentTurnarounds(300 + 100, after, flat(90))[0]);
});

test('design output never exceeds capacity, or the starting queue plus arrivals', () => {
  let seed = 11;
  const rand = (n: number) => { seed = (seed * 16807) % 2147483647; return seed % n; };
  for (let run = 0; run < 2000; run++) {
    const intake = flat(0).map(() => rand(230)), capacity = flat(0).map(() => rand(200)), queue = rand(900);
    let supply = queue, produced = 0;
    projectDesignOutput(queue, intake, capacity).forEach((o, w) => {
      const tracked = Math.min(w, WEEKS - 1);
      if (w > 0) supply += intake[tracked];
      produced += o;
      assert.ok(o >= 0 && o <= capacity[tracked]);
      assert.ok(produced <= supply);
    });
  }
});

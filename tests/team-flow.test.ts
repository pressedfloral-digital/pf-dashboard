import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FLOW_FIRST_PLANNED, FLOW_GOAL_WEEKS, FLOW_MAX_WEEKS, FLOW_TEAMS, flowGoals, flowTurnarounds, noEdits, receivedToFulfilled, recommendFlow, runFlow, type FlowInputs } from '../src/lib/teamFlow.ts';
import { projectDesignOutput, simulateDesignTurnarounds, simulateFulfillmentTurnarounds, simulateStaffedTurnarounds } from '../src/lib/designTurnaround.ts';
import { canViewTeamFlow } from '../src/lib/teamFlowAccess.ts';

const WEEKS = 52;
const season = (w: number, low: number, high: number) => Math.round(low + (high - low) * (1 - Math.cos((w - 12) / 52 * 2 * Math.PI)) / 2);
const inputs = (over: Partial<FlowInputs> = {}): FlowInputs => ({
  start: { design: 1000, ff: 250 },
  dried: Array.from({ length: WEEKS }, (_, w) => season(w, 40, 180)),
  capacity: { design: Array(WEEKS).fill(120), ff: Array(WEEKS).fill(110) },
  line: { design: [[14, 100], [13, 150], [12, 150], [11, 150], [10, 150], [9, 150], [8, 150]], ff: [[16, 100], [15, 150]] },
  ...over,
});

test('jobs are never lost, and what Design finishes reaches Fulfillment the same week', () => {
  const f = inputs(), r = runFlow(f, noEdits());
  assert.deepEqual(r.ff.in, r.design.out);
  let arrived = f.start.design + f.start.ff, fulfilled = 0;
  r.design.in.forEach((v, w) => {
    arrived += v; fulfilled += r.ff.out[w];
    assert.equal(r.design.waiting[w] + r.ff.waiting[w] + fulfilled, arrived);
  });
});

test('changing Design carries into Fulfillment, and only that week changes capacity', () => {
  const f = inputs(), edited = runFlow(f, { design: { 5: 40 }, ff: {} }), before = runFlow(f, noEdits());
  assert.equal(edited.ff.in[5], 40);
  assert.equal(edited.design.capacity[6], before.design.capacity[6]);
  assert.equal(edited.design.capacity[80], before.design.capacity[80]);
});

test('turnaround agrees with Queue & Turnaround', () => {
  for (const capacity of [60, 90, 120, 200]) {
    const f = inputs({ capacity: { design: Array(WEEKS).fill(capacity), ff: Array(WEEKS).fill(110) } });
    const mine = flowTurnarounds(f, noEdits());
    const real = simulateDesignTurnarounds(f.start.design, f.dried, f.capacity.design);
    const staffed = simulateStaffedTurnarounds(f.start.design, f.dried, f.capacity.design);
    const ff = simulateFulfillmentTurnarounds(f.start.ff, projectDesignOutput(f.start.design, f.dried, f.capacity.design), f.capacity.ff);
    for (let w = 0; w < FLOW_MAX_WEEKS; w++) {
      const s = staffed[w], r = real[w];
      assert.equal(mine.design[w].real, r, `capacity ${capacity} real, week ${w}`);
      assert.equal(mine.design[w].shown, s !== null && r !== null && s < 8 && s < r ? s : r, `capacity ${capacity} shown, week ${w}`);
      assert.equal(mine.ff[w].shown, ff[w], `capacity ${capacity} fulfillment, week ${w}`);
    }
  }
});

test('the recommendation is steady, on time, and never leaves a team without work', () => {
  const cases = [inputs(), inputs({ dried: inputs().dried.map(v => Math.round(v * 1.15)) }), inputs({ dried: inputs().dried.map(v => Math.round(v * 0.85)) })];
  for (const f of cases) {
    const edits = recommendFlow(f, noEdits()), goals = flowGoals(f, edits, FLOW_MAX_WEEKS);
    assert.equal(goals.lateWeeks, 0);
    assert.ok(goals.slowest! <= FLOW_GOAL_WEEKS);
    for (const t of FLOW_TEAMS) {
      assert.equal(goals.shortWeeks[t], 0);
      assert.ok(goals.biggestChange[t] <= 15, `${t} changes by ${goals.biggestChange[t]}`);
      for (let w = 0; w < FLOW_FIRST_PLANNED; w++) assert.equal(edits[t][w], undefined);
    }
  }
});

test('weeks already changed by hand before the recommendation starts are kept', () => {
  const edits = recommendFlow(inputs(), { design: { 0: 10, 1: 20 }, ff: { 1: 30 } });
  assert.deepEqual([edits.design[0], edits.design[1], edits.ff[1]], [10, 20, 30]);
});

test('empty queues and no capacity do not hang or crash', () => {
  const empty = inputs({ start: { design: 0, ff: 0 }, line: { design: [], ff: [] } });
  assert.ok(receivedToFulfilled(empty, noEdits(), 26).length > 0);
  recommendFlow(empty, noEdits());
  const closed = inputs({ capacity: { design: [0], ff: [0] } });
  assert.equal(flowGoals(closed, noEdits(), 27).slowest, null);
  assert.equal(flowGoals(inputs({ start: { design: 0, ff: 0 }, line: { design: [], ff: [] }, dried: [0] }), noEdits(), 27).fastest, null);
});

test('only general managers and listed accounts can see the planner', () => {
  assert.equal(canViewTeamFlow('user_someone_else', 'general_manager'), true);
  for (const role of ['admin', 'manager', 'viewer', 'user', null]) assert.equal(canViewTeamFlow('user_someone_else', role), false);
  assert.equal(canViewTeamFlow(null, 'general_manager'), false);
});

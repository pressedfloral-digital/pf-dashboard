// Team flow planner: Design feeding Fulfillment, week by week, for one location.
// Week 0 is this week. One bouquet counts as one job. Pure math, no page state.
import { PRESERVATION_WEEKS } from './designTurnaround.ts';

export type FlowTeam = 'design' | 'ff';
export const FLOW_TEAMS: FlowTeam[] = ['design', 'ff'];

export interface FlowInputs {
  /** Jobs waiting for each team right now. */
  start: Record<FlowTeam, number>;
  /** Bouquets that finish drying each week. Week 0's are already in start.design. */
  dried: number[];
  /** What each team is scheduled to finish each week; week 0 is what's left of it. */
  capacity: Record<FlowTeam, number[]>;
  /** start, split by how long ago the bouquets were received: [weeks ago, jobs]. */
  line: Record<FlowTeam, [age: number, jobs: number][]>;
}
/** Capacity numbers someone changed, by week offset. */
export type FlowEdits = Record<FlowTeam, Record<number, number>>;

export interface FlowLane { in: number[]; capacity: number[]; out: number[]; waiting: number[] }
/** shown is the number to plan by; real is when the work will actually finish. */
export interface FlowTurnaround { shown: number | null; real: number | null }

/** Weeks that can be shown and edited. */
export const FLOW_MAX_WEEKS = 40;
/** First week the recommendation changes: this week and next are already scheduled. */
export const FLOW_FIRST_PLANNED = 2;
/** Every bouquet should be fulfilled within this many weeks of being received. */
export const FLOW_GOAL_WEEKS = 20;
const HORIZON = 104;
// The recommendation plans past the last visible week so it doesn't end on a cliff.
const PLAN_END = 60;
const PLAN_SPAN = PLAN_END - FLOW_FIRST_PLANNED;
// Pull toward one level, next to a weight of 1 on week-to-week change.
const EVENNESS = 0.02;

export const noEdits = (): FlowEdits => ({ design: {}, ff: {} });
const heldAt = (values: number[], w: number) => values[Math.min(w, values.length - 1)] ?? 0;
const driedAt = (f: FlowInputs, w: number) => heldAt(f.dried, w);

function capacityByWeek(f: FlowInputs, edits: FlowEdits, team: FlowTeam): number[] {
  const own = edits[team];
  // A recommendation runs past the editable weeks; hold its last week from there on.
  const last = Math.max(-1, ...Object.keys(own).map(Number));
  const tail = last >= FLOW_MAX_WEEKS ? own[last] : undefined;
  return Array.from({ length: HORIZON }, (_, w) =>
    own[w] ?? (w > last ? tail : undefined) ?? heldAt(f.capacity[team], w));
}

export function runFlow(f: FlowInputs, edits: FlowEdits): Record<FlowTeam, FlowLane> {
  const lane = (team: FlowTeam, arriving: (w: number) => number): FlowLane => {
    const r: FlowLane = { in: [], capacity: capacityByWeek(f, edits, team), out: [], waiting: [] };
    let queue = f.start[team];
    for (let w = 0; w < HORIZON; w++) {
      const arrived = arriving(w), out = Math.min(queue + arrived, r.capacity[w]);
      queue += arrived - out;
      r.in.push(arrived); r.out.push(out); r.waiting.push(queue);
    }
    return r;
  };
  const design = lane('design', w => w === 0 ? 0 : driedAt(f, w));
  return { design, ff: lane('ff', w => design.out[w]) };
}

function weeksToClear(line: number, capacity: number[], from: number): number | null {
  for (let w = from; w < HORIZON; w++) { line -= capacity[w]; if (line <= 0) return w - from; }
  return null;
}

/** Same rules as Queue & Turnaround. Design is by week received, Fulfillment by week designed. */
export function flowTurnarounds(f: FlowInputs, edits: FlowEdits): Record<FlowTeam, FlowTurnaround[]> {
  const { design: d, ff } = runFlow(f, edits);
  const lineAt = (lane: FlowLane, w: number, start: number) => (w ? lane.waiting[w - 1] : start) + lane.in[w];
  const result: Record<FlowTeam, FlowTurnaround[]> = { design: [], ff: [] };
  // As if nothing had to dry first: how fast Design is staffed to go.
  let staffedLine = f.start.design;
  for (let w = 1; w <= PRESERVATION_WEEKS; w++) staffedLine += driedAt(f, w);
  for (let w = 0; w < FLOW_MAX_WEEKS; w++) {
    const dry = w + PRESERVATION_WEEKS;
    const cleared = weeksToClear(lineAt(d, dry, f.start.design), d.capacity, dry);
    const real = cleared === null ? null : cleared + PRESERVATION_WEEKS;
    const staffed = weeksToClear(staffedLine, d.capacity, w);
    const early = staffed !== null && real !== null && staffed < PRESERVATION_WEEKS && staffed < real;
    result.design.push({ shown: early ? staffed : real, real });
    staffedLine = Math.max(0, staffedLine - d.capacity[w]) + driedAt(f, dry + 1);
    const fulfilled = weeksToClear(lineAt(ff, w, f.start.ff), ff.capacity, w);
    result.ff.push({ shown: fulfilled, real: fulfilled });
  }
  return result;
}

// Jobs received through week r (0 = this week, negative = earlier), as places in the team's line from now.
function placesThrough(f: FlowInputs, team: FlowTeam, r: number): number {
  const waiting = (t: FlowTeam) => f.line[t].reduce((s, [age, n]) => s + (-age <= r ? n : 0), 0);
  let places = waiting('design');
  for (let w = 1; w <= r + PRESERVATION_WEEKS; w++) places += driedAt(f, w);
  return team === 'ff' ? places + waiting('ff') : places;
}

/** Weeks from received to fulfilled, for work already here and each week received through `lastWeek`. */
export function receivedToFulfilled(f: FlowInputs, edits: FlowEdits, lastWeek: number): (number | null)[] {
  let total = 0;
  const finished = runFlow(f, edits).ff.out.map(v => total += v);
  const oldest = Math.max(PRESERVATION_WEEKS, ...f.line.design.map(([age]) => age), ...f.line.ff.map(([age]) => age));
  const weeks: (number | null)[] = [];
  let before = 0;
  for (let r = -oldest; r <= lastWeek; r++) {
    const places = placesThrough(f, 'ff', r);
    if (places > before) {
      const done = finished.findIndex(v => v >= places - 1e-6);
      weeks.push(done < 0 ? null : done - r);
    }
    before = places;
  }
  return weeks;
}

// Weekly output that changes as gently as possible while its running total stays between
// `low` and `high` (totals from now, `done` of which happens before the first week).
// A small quadratic program, solved with ADMM.
function steadiest(low: number[], high: number[], done: number): number[] {
  const n = low.length, rho = 0.02;
  const lo = low.map(v => v - done), hi = high.map(v => v - done);
  const cost = (i: number, j: number) =>
    (i === j ? Number(i > 0) + Number(i < n - 1) + EVENNESS : Math.abs(i - j) === 1 ? -1 : 0) - EVENNESS / n;
  const chol: number[][] = [];
  for (let i = 0; i < n; i++) {
    chol.push([]);
    for (let j = 0; j <= i; j++) {
      let s = cost(i, j) + rho * (n - i) + (i === j ? 1e-6 : 0);
      for (let k = 0; k < j; k++) s -= chol[i][k] * chol[j][k];
      chol[i][j] = i === j ? Math.sqrt(s) : s / chol[j][j];
    }
  }
  const total = lo.map((v, i) => (v + hi[i]) / 2), dual = Array<number>(n).fill(0), x = Array<number>(n).fill(0);
  for (let round = 0; round < 4000; round++) {
    let t = 0;
    for (let i = n - 1; i >= 0; i--) x[i] = t += rho * (total[i] - dual[i]);
    for (let i = 0; i < n; i++) { let s = x[i]; for (let k = 0; k < i; k++) s -= chol[i][k] * x[k]; x[i] = s / chol[i][i]; }
    for (let i = n - 1; i >= 0; i--) { let s = x[i]; for (let k = i + 1; k < n; k++) s -= chol[k][i] * x[k]; x[i] = s / chol[i][i]; }
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += x[i];
      total[i] = Math.min(hi[i], Math.max(lo[i], sum + dual[i]));
      dual[i] += sum - total[i];
    }
  }
  return x;
}

// One team: meet each deadline (`due` weeks after received) and leave about half a week of work waiting.
function planTeam(f: FlowInputs, edits: FlowEdits, team: FlowTeam, arriving: (w: number) => number, due: number): number[] {
  const fixed = capacityByWeek(f, edits, team).slice(0, FLOW_FIRST_PLANNED);
  let supply = f.start[team];
  const available = Array.from({ length: PLAN_END }, (_, w) => supply += arriving(w));
  const done = fixed.reduce((s, v) => s + v, 0), spare = supply / PLAN_END / 2;
  const low: number[] = [], high: number[] = [];
  for (let i = 0; i < PLAN_SPAN; i++) {
    const w = i + FLOW_FIRST_PLANNED;
    high.push(Math.max(done, high[i - 1] ?? 0, available[w] - spare));
    low.push(Math.min(high[i], Math.max(done, low[i - 1] ?? 0, placesThrough(f, team, w - due))));
  }
  return [...fixed, ...steadiest(low, high, done).map(v => Math.max(0, Math.ceil(v - 1e-6)))];
}

/**
 * The steadiest weekly output for both teams that keeps every bouquet within
 * FLOW_GOAL_WEEKS and both teams supplied with work. Tries each way of splitting
 * the time between the teams: fewest late weeks wins, then the smallest changes.
 * Doesn't know who's available to work.
 */
export function recommendFlow(f: FlowInputs, edits: FlowEdits): FlowEdits {
  let best: { late: number; rough: number; edits: FlowEdits } | null = null;
  for (let due = FLOW_GOAL_WEEKS - 7; due < FLOW_GOAL_WEEKS; due++) {
    const design = planTeam(f, edits, 'design', w => w ? driedAt(f, w) : 0, due);
    const ff = planTeam(f, edits, 'ff', w => design[w], FLOW_GOAL_WEEKS);
    const next: FlowEdits = { design: { ...edits.design }, ff: { ...edits.ff } };
    for (let w = FLOW_FIRST_PLANNED; w < PLAN_END; w++) { next.design[w] = design[w]; next.ff[w] = ff[w]; }
    const late = receivedToFulfilled(f, next, FLOW_MAX_WEEKS - 1)
      .reduce<number>((s, v) => s + Math.max(0, (v ?? 99) - FLOW_GOAL_WEEKS), 0);
    let rough = 0;
    for (const plan of [design, ff]) for (let w = FLOW_FIRST_PLANNED + 1; w < PLAN_END; w++) rough += (plan[w] - plan[w - 1]) ** 2;
    if (!best || late < best.late || (late === best.late && rough < best.rough)) best = { late, rough, edits: next };
  }
  return best!.edits;
}

/** How a plan does against the goals over the first `weeks` weeks. */
export function flowGoals(f: FlowInputs, edits: FlowEdits, weeks: number) {
  const lanes = runFlow(f, edits);
  const total = receivedToFulfilled(f, edits, weeks - 1);
  const planned = (values: number[]) => values.slice(FLOW_FIRST_PLANNED, weeks);
  const perTeam = <T,>(fn: (lane: FlowLane) => T): Record<FlowTeam, T> => ({ design: fn(lanes.design), ff: fn(lanes.ff) });
  const known = total.filter((v): v is number => v !== null);
  return {
    fastest: known.length ? Math.min(...known) : null,
    /** null when some work wouldn't finish within the horizon. */
    slowest: known.length < total.length || !known.length ? null : Math.max(...known),
    lateWeeks: total.filter(v => v === null || v > FLOW_GOAL_WEEKS).length,
    fasterThanDrying: flowTurnarounds(f, edits).design.slice(0, weeks).filter(t => t.shown !== null && t.shown < PRESERVATION_WEEKS).length,
    range: perTeam(l => [Math.min(...planned(l.capacity)), Math.max(...planned(l.capacity))] as const),
    biggestChange: perTeam(l => Math.max(...planned(l.capacity).map((v, i, a) => i ? Math.abs(v - a[i - 1]) : 0))),
    shortWeeks: perTeam(l => planned(l.capacity).filter((v, i) => v > l.out[i + FLOW_FIRST_PLANNED]).length),
  };
}

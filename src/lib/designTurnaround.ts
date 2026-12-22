// Design turnaround projections for Queue & Turnaround, indexed by intake week
// offset (0 = this week). Both walk the same FIFO line with the same capacity.

// Bouquets dry this long before they can be designed.
export const PRESERVATION_WEEKS = 8;

// Shared by the live turnaround projection and the capacity-goal solver below so
// both always agree on how capacity translates into turnaround.
export function simulateDesignTurnarounds(startQueue: number, graduatingByWeek: number[], frameCapacityByWeek: number[]): (number | null)[] {
  const weeks = frameCapacityByWeek.length;
  // Simulate well past the tracked capacity/arrivals arrays — otherwise a
  // cohort whose own FIFO position sits deep in a large backlog structurally
  // can't ever clear (there's no array left to drain it with) and reads as
  // "never clears," even under a hiring scenario aggressive enough to
  // actually clear it a few months past week 51. Extrapolated weeks assume
  // capacity and arrivals hold steady at the last tracked week's level —
  // for capacity that correctly keeps assuming a hypothetical hire stays on
  // once they've started, since hireHoursByWeek carries forward into the
  // final tracked week already.
  const horizon = weeks * 2;
  const capacityAt   = (w: number) => w < weeks ? frameCapacityByWeek[w] : (frameCapacityByWeek[weeks - 1] ?? 0);
  const graduatingAt = (w: number) => w < weeks ? (graduatingByWeek[w] ?? 0) : (graduatingByWeek[weeks - 1] ?? 0);
  const queueAtStart: number[] = [startQueue];
  for (let w = 0; w < horizon - 1; w++) {
    const afterDrain    = Math.max(0, queueAtStart[w] - capacityAt(w));
    const afterGraduate = afterDrain + graduatingAt(w + 1);
    queueAtStart.push(afterGraduate);
  }
  return Array.from({ length: weeks }, (_, w) => {
    const graduateWeek = w + PRESERVATION_WEEKS;
    if (graduateWeek >= horizon) return null;
    // queueAtStart[graduateWeek] already includes this cohort — it was added
    // in by the recurrence above (queueAtStart[t] = afterDrain + graduatingByWeek[t]).
    // Adding graduatingByWeek[w] on top double-counted the cohort using an
    // unrelated week's number besides (w is PRESERVATION_WEEKS earlier than
    // graduateWeek, not this cohort's own size), inflating every row's
    // turnaround — worse the further out the row.
    let remaining = queueAtStart[graduateWeek];
    for (let fw = graduateWeek; fw < horizon; fw++) {
      remaining -= capacityAt(fw);
      if (remaining <= 0) return fw - w;
    }
    return null;
  });
}

// How fast Design is STAFFED to turn each intake week around: the same line,
// but as if nothing had to finish drying first. Equal to the real turnaround
// while there's a backlog; once Design runs out of dry bouquets the real number
// stops at PRESERVATION_WEEKS and this one keeps falling, which is the
// overstaffing signal. A planning gauge only, never a date: the bouquets still
// have to dry. Everything received earlier counts as ahead in line, including
// what's still drying, so it never drops suddenly when the floor is reached.
export function simulateStaffedTurnarounds(startQueue: number, graduatingByWeek: number[], frameCapacityByWeek: number[]): (number | null)[] {
  const weeks = frameCapacityByWeek.length;
  const horizon = weeks * 2;
  const capacityAt   = (w: number) => frameCapacityByWeek[Math.min(w, weeks - 1)] ?? 0;
  const graduatingAt = (w: number) => graduatingByWeek[Math.min(w, weeks - 1)] ?? 0;
  // What's received in week w graduates in week w + PRESERVATION_WEEKS.
  let line = startQueue;
  for (let w = 1; w <= PRESERVATION_WEEKS; w++) line += graduatingAt(w);
  const lineAtStart: number[] = [line];
  for (let w = 0; w < weeks - 1; w++) {
    lineAtStart.push(Math.max(0, lineAtStart[w] - capacityAt(w)) + graduatingAt(w + 1 + PRESERVATION_WEEKS));
  }
  return lineAtStart.map((ahead, w) => {
    let remaining = ahead;
    for (let fw = w; fw < horizon; fw++) {
      remaining -= capacityAt(fw);
      if (remaining <= 0) return fw - w;
    }
    return null;
  });
}

// What Design still has to hand to Fulfillment each week: its capacity while there's
// a backlog, but only the bouquets that finish drying once the queue is empty.
// Same queue recurrence as simulateDesignTurnarounds, so both agree on the week
// the queue runs out. startQueue already includes week 0's graduating cohort.
// Once this week's output is logged, those jobs are already in Fulfillment's
// backlog, so week 0 is 0 rather than counting them twice.
// Runs past the last tracked week (twice the tracked length, holding intake and
// capacity steady), so a backlog that clears after it still shows the drop.
export function projectDesignOutput(startQueue: number, graduatingByWeek: number[], frameCapacityByWeek: number[], loggedThisWeek?: number): number[] {
  const weeks = frameCapacityByWeek.length;
  let queue = Math.max(0, startQueue);
  return Array.from({ length: weeks * 2 }, (_, w) => {
    const tracked = Math.min(w, weeks - 1);
    if (w > 0) queue += graduatingByWeek[tracked] ?? 0;
    const output = Math.min(queue, frameCapacityByWeek[tracked]);
    queue -= output;
    return w === 0 && loggedThisWeek !== undefined ? 0 : output;
  });
}

// Fulfillment has no drying stage: result[w] is how long the line standing in
// week w, that week's arrivals included, takes to clear. Don't use it for Design
// rows keyed by intake week, which don't join the line until PRESERVATION_WEEKS
// later. startQueue is the backlog before any of arrivingByWeek joins it.
export function simulateFulfillmentTurnarounds(startQueue: number, arrivingByWeek: number[], capacityByWeek: number[]): (number | null)[] {
  const weeks = capacityByWeek.length;
  // Runs past the tracked weeks for the same reason as simulateDesignTurnarounds.
  const horizon = weeks * 2;
  const capacityAt = (w: number) => capacityByWeek[Math.min(w, weeks - 1)] ?? 0;
  // Arrivals may run past the tracked weeks (projectDesignOutput does); hold the
  // last one steady only beyond what was given.
  const arrivingAt = (w: number) => arrivingByWeek[Math.min(w, arrivingByWeek.length - 1)] ?? 0;
  const lineByWeek: number[] = [startQueue + arrivingAt(0)];
  for (let w = 0; w < weeks - 1; w++) {
    lineByWeek.push(Math.max(0, lineByWeek[w] - capacityAt(w)) + arrivingAt(w + 1));
  }
  return lineByWeek.map((line, w) => {
    let remaining = line;
    for (let fw = w; fw < horizon; fw++) {
      remaining -= capacityAt(fw);
      if (remaining <= 0) return fw - w;
    }
    return null;
  });
}

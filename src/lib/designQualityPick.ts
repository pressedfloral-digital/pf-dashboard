/** Random frame picking for Design Quality — pure, so it's unit-tested. */
import { randomInt } from 'crypto';

export interface PickCandidate {
  orderNum: string;
  orderProductUuid: string;
  otherDesigners?: string[];
}

/** Fisher–Yates shuffle with the crypto RNG (or an injected one, in tests). */
export function shuffle<T>(items: T[], rand: (n: number) => number = randomInt): T[] {
  const pool = [...items];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

/** Drops frames whose order was already picked in another week. */
export function withoutRepeats<T extends PickCandidate>(candidates: T[], ordersPickedElsewhere: Iterable<string>): T[] {
  const used = new Set(ordersPickedElsewhere);
  return candidates.filter(f => !used.has(f.orderNum));
}

/**
 * Picks `need` random frames a designer doesn't already have picked, best
 * first:
 *   1. frames only this designer uploaded to, from an order not yet picked;
 *   2. frames only this designer uploaded to, from an already-picked order
 *      (an order with two frames on it shows the grader the same order
 *      number twice — mildly confusing);
 *   3. frames another designer also uploaded to (the grader could end up
 *      scoring the wrong person's work), new orders first;
 *   4. anything left.
 */
export function choosePicks<T extends PickCandidate>(
  candidates: T[],
  existing: PickCandidate[],
  need: number,
  rand?: (n: number) => number,
): T[] {
  if (need <= 0) return [];
  const takenProducts = new Set(existing.map(p => p.orderProductUuid));
  const pool = shuffle(candidates.filter(f => !takenProducts.has(f.orderProductUuid)), rand);
  const orders = new Set(existing.map(p => p.orderNum));
  const picks: T[] = [];
  const take = (ok: (f: T) => boolean) => {
    for (const f of pool) {
      if (picks.length >= need) return;
      if (picks.includes(f) || !ok(f)) continue;
      picks.push(f);
      orders.add(f.orderNum);
    }
  };
  take(f => !f.otherDesigners?.length && !orders.has(f.orderNum));
  take(f => !f.otherDesigners?.length);
  take(f => !orders.has(f.orderNum));
  take(() => true);
  return picks;
}

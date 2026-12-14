// Supply PO Builder engine — sizes the every-two-weeks Border and Square and
// InLine Ovals purchase orders for Utah and Georgia to the plan's dollar
// target.
//
// A faithful port of the Python reference used for the Nov 19 and Dec 3,
// 2026 cycles (model.py, po_quantities.py, po_fit_to_target.py), plus the
// fixes listed in docs/supply-po-builder.md. Pure functions only — no I/O —
// so the whole engine runs in tests on small fixtures. The API route loads
// Katana, the Inventory tab's saved schedule and the plan sheet, then calls
// buildCycle().
//
// Self-contained on purpose (no imports): node's test runner loads it
// directly with --experimental-strip-types.

// ── Lookup tables (model.py) ─────────────────────────────────────────────────

export const SZ: Record<string, string> = { '6x8': '68', '8x10': '810', '11x14': '1114', '16x20': '1620', '18x24': '1824', '22x28': '2228' };
export const STK: Record<string, [number, number]> = { '6x8': [6, 8], '8x10': [8, 10], '11x14': [11, 14], '16x20': [16, 20], '18x24': [18, 24], '22x28': [22, 28] };
export const RC: Record<string, string> = {
  'Walnut Brown': 'WB', 'Natural Wood': 'NW', 'Antique Gold Floral': 'AG', 'Sleek Black': 'SB', 'Solid White': 'SW',
  'Walnut Brown Wide Moulding': 'WBWM', 'Natural Wood Wide Moulding': 'NWWM', 'Antique Gold': 'AG', 'Black': 'SB',
};
export const PRM: Record<string, string> = { 'Premium Walnut': 'WAL', 'Premium Ash': 'ASH', 'Premium Cherry': 'CHER' };
export const STC: Record<string, string> = { WB: 'WB', NW: 'NW', AG: 'AG', SB: 'SB', SW: 'SW', WBWM: 'WB', NWWM: 'NW', WAL: 'WAL', ASH: 'ASH', CHER: 'CHER' };
export const OC: Record<string, string> = { 'Toasted Walnut': 'TW', 'Antique Gold': 'AG', 'Black': 'SB', 'Sleek Black': 'SB', 'Antique Gold Floral': 'AG' };

// ── Inputs ───────────────────────────────────────────────────────────────────

export type Location = 'Utah' | 'Georgia';
export const LOCATIONS: Location[] = ['Utah', 'Georgia'];

export const BS = 'Border and Square';
export const INLINE = 'InLine Ovals';
export type Supplier = typeof BS | typeof INLINE;

// One design-queue row: the same columns as the Inventory tab's CSV.
export interface QueueRow {
  designWeek:   string;   // Monday, YYYY-MM-DD
  orderNumber:  string;
  product:      string;
  shape:        string;
  size:         string;
  color:        string;   // "Moulding / Color"
  otherOptions: string;
  backing:      string;
  glass:        string;
  intakeDate:   string;   // YYYY-MM-DD, or ''
  intakeSource: string;   // "Bouquet received" | "Event date (est.)"
}

// One Katana SKU at one location whose default supplier is B&S or InLine.
export interface InvItem {
  sku:         string;
  name:        string;
  variantId:   number | null;
  supplier:    Supplier;  // Katana's default supplier
  inStock:     number;
  expected:    number;    // open POs
  safety:      number;
  avgCost:     number;
}

export interface Adjustment {
  id:    string;
  sku:   string;
  qty:   number;          // added to In stock (negative for losses)
  note:  string;
  date:  string;          // YYYY-MM-DD
  by?:   string;
}

export interface LocationInput {
  inventory:   InvItem[];
  queue:       QueueRow[];
  adjustments: Adjustment[];
  // Every SKU Katana knows at this location, any supplier. A part SKU that
  // isn't here is "unmapped" (naming drift); one that is here but belongs to
  // another supplier is simply not ours to order.
  knownSkus:   string[];
  // Already designed, not shipped: the parts are built into the piece, but
  // Katana keeps counting them in stock until the order ships, so they're
  // subtracted from In stock (never below zero). Same rows as the queue.
  designed?:   QueueRow[];
}

export interface ForecastWeek { weekOf: string; Utah: number | null; Georgia: number | null }

export interface Settings {
  planningLeadWeeks: Record<Supplier, number>;
  actualLeadWeeks:   Record<Supplier, number>;
  movedCoverWeeks:   number;   // InLine (non-glass) parts now bought from B&S
  minCoverWeeks:     number;
  maxCoverWeeks:     number;
  overshootPct:      number | null;   // null = no cap (reference behavior)
  minPerLocation:    number;
  firstFullWeek:     string;   // first queue week that can count as "full"
  fullWeekPct:       number;   // a queue week is full at this % of planned lines
  horizonWeeks:      number;   // weeks of demand timeline after the PO week
  shareWindowWeeks:  number;   // bouquets-received window for the location split
  shareWindowLagWeeks: number; // window ends this many weeks before the PO week
  neededSoonWeeks:   number;   // run-low within this many weeks after arrival
  // Exact fill starts from the cover − 1 quantities (the documented rule) or
  // from need-only / cover 4 (what po_fit_to_target.py actually did).
  fillFrom:          'coverMinus1' | 'cover4';
  excludeBoutonnieres: boolean; // reproduces the pre-fix reference
  // Oval frames used to add 2 hanging hardware (HNGHRD) each. It ships with
  // every oval frame, so it's never demand or a PO line. True only to
  // reproduce cycles built before that (the Dec 3 regression).
  legacyHangingHardware: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  planningLeadWeeks: { [BS]: 6, [INLINE]: 8 },
  actualLeadWeeks:   { [BS]: 4, [INLINE]: 6 },
  movedCoverWeeks:   4,
  minCoverWeeks:     4,
  maxCoverWeeks:     26,
  overshootPct:      3,
  minPerLocation:    6000,
  firstFullWeek:     '2027-01-04',
  fullWeekPct:       90,
  horizonWeeks:      56,
  shareWindowWeeks:  8,
  shareWindowLagWeeks: 2,
  neededSoonWeeks:   4,
  fillFrom:          'coverMinus1',
  excludeBoutonnieres: false,
  legacyHangingHardware: false,
};

// Parts the supplier ships with another part, so never ordered on their own:
// no demand, no PO line, and left out of totals, run-low checks and warnings.
// HNGHRD (hanging hardware) comes with every oval frame.
export const SUPPLIED_WITH_FRAME = new Set(['HNGHRD']);

// "Their curve at ~half" — the plan sheet's 12-Month Options tab, Every PO
// (both suppliers, both locations). Seed values; edits are saved in
// schedule_settings (Global / supplyPoTargets).
export const SEED_TARGETS: { date: string; target: number }[] = [
  { date: '2026-11-05', target: 41052 }, { date: '2026-11-19', target: 32247 },
  { date: '2026-12-03', target: 25907 }, { date: '2026-12-17', target: 13537 },
  { date: '2026-12-31', target: 13845 }, { date: '2027-01-14', target: 15511 },
  { date: '2027-01-28', target: 15943 }, { date: '2027-02-11', target: 4353 },
  { date: '2027-02-25', target: 17905 }, { date: '2027-03-11', target: 16460 },
  { date: '2027-03-25', target: 18986 }, { date: '2027-04-08', target: 18076 },
  { date: '2027-04-22', target: 19000 }, { date: '2027-05-06', target: 32800 },
  { date: '2027-05-20', target: 19197 }, { date: '2027-06-03', target: 35125 },
  { date: '2027-06-17', target: 35366 }, { date: '2027-07-01', target: 35449 },
  { date: '2027-07-15', target: 36439 }, { date: '2027-07-29', target: 37520 },
  { date: '2027-08-12', target: 37405 }, { date: '2027-08-26', target: 37440 },
  { date: '2027-09-09', target: 38271 }, { date: '2027-09-23', target: 39339 },
  { date: '2027-10-07', target: 39391 }, { date: '2027-10-21', target: 41608 },
];

// ── Dates ────────────────────────────────────────────────────────────────────

const DAY = 86_400_000;
const toMs = (iso: string) => Date.parse(iso.slice(0, 10) + 'T00:00:00Z');
const fromMs = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso: string, days: number) => fromMs(toMs(iso) + days * DAY);
export const addWeeksIso = (iso: string, weeks: number) => addDays(iso, weeks * 7);
export function mondayOfIso(iso: string): string {
  const d = new Date(toMs(iso));
  return addDays(iso, -((d.getUTCDay() + 6) % 7));
}

// ── Targets ──────────────────────────────────────────────────────────────────

export interface TargetLookup { date: string; target: number; exact: boolean; cumulative: number }

// The target for a PO date: that date's row, or the nearest earlier one.
// `cumulative` is the plan's total through that row.
export function targetFor(targets: { date: string; target: number }[], poDate: string): TargetLookup | null {
  const sorted = [...targets].sort((a, b) => a.date.localeCompare(b.date));
  let found: TargetLookup | null = null;
  let cum = 0;
  for (const t of sorted) {
    if (t.date > poDate) break;
    cum += t.target;
    found = { date: t.date, target: t.target, exact: t.date === poDate, cumulative: cum };
  }
  return found;
}

// ── Demand: queue row → parts (model.py parts()) ─────────────────────────────

export function parts(r: QueueRow, opts: { excludeBoutonnieres?: boolean; legacyHangingHardware?: boolean } = {}): [string, number][] {
  let p = r.product ?? '';
  const sh = r.shape ?? '';
  let size = r.size ?? '';
  const col = r.color ?? '';
  const bk = r.backing ?? '';
  const gl = r.glass ?? '';
  const oo = r.otherOptions ?? '';
  const out: [string, number][] = [];
  if (p === 'Boutonniere Frame') {
    if (opts.excludeBoutonnieres) return out;
    p = 'Pressed Frame'; size = '6x8';
  }
  if (['Pressed Frame', 'Bloom Arrangement Recreation', 'Custom Pressed Frame'].includes(p) && size in SZ) {
    const z = SZ[size];
    const oval = sh === 'Oval';
    if (oval) {
      const c = OC[col];
      if (c) out.push([`FC-OVL-${z}-${c}`, 1], [`RING-${z}-${c}`, 1]);
      // Hanging hardware ships with the oval frame; only old cycles counted it.
      if (opts.legacyHangingHardware) out.push(['HNGHRD', 2]);
    } else {
      let c: string | undefined;
      if (col in PRM) { c = PRM[col]; out.push([`FC-RCT-PRM-${z}-${c}`, 1]); }
      else { c = RC[col]; if (c) out.push([`FC-RCT-${z}-${c}`, 1]); }
      if (c) {
        const [a, b] = STK[size];
        out.push([`STK-${a}-${STC[c]}`, 2], [`STK-${b}-${STC[c]}`, 2]);
      }
    }
    const art = gl.includes('Art');
    const setg = gl.includes('Set');
    if (gl && gl !== 'Not on order' && gl !== "Couldn't load") {
      if (oval) out.push([art ? `OVL-${z}-ART-GLASS` : `OVL-${z}-REG-FRONT`, 1]);
      else out.push([`RCT-${z}-${art ? 'ART' : 'REG'}-FRONT`, 1]);
      if (bk === 'Glass' || bk === 'Floating Paper' || setg) {
        if (oval) out.push([art ? `OVL-${z}-ART-GLASS` : `OVL-${z}-REG-BACK`, 1]);
        else out.push([`RCT-${z}-${art ? 'ART' : 'REG'}-BACK`, 1]);
      }
    }
    const k = oval ? 'ovl' : 'rect';
    const fk = oval ? 'whitefoamovl' : 'whitefoamrect';
    if (['Linen', 'Paper on Linen', 'Linen Embroidery', 'Linen Mat Board'].includes(bk)) out.push([`${z}whitelinen${k}`, 1], [`${z}${fk}`, 1]);
    if (bk === 'Black Linen') out.push([`${z}blacklinen${k}`, 1], [oval ? `${z}blackfoamoval` : `${z}whitefoamrect`, 1]);
    if (bk === 'Paper on Linen' || bk === 'Floating Paper') out.push([`${z}paper`, 1]);
    if (bk === 'Linen Mat Board') out.push([`${z}matboard`, 1]);
  } else if (p === 'Custom Square Single') {
    const c = RC[col];
    if (c) out.push([`FC-SS-88-${c}`, 1]);
    const g = gl || oo;
    const art = g.includes('Art');
    out.push([`SS-88-${art ? 'ART' : 'REG'}-FRONT`, 1]);
    const b = bk || oo.split(' / ')[0];
    if (b.startsWith('Glass') || b.startsWith('Floating')) out.push([`SS-88-${art ? 'ART' : 'REG'}-BACK`, 1]);
    if (b.startsWith('Linen')) out.push(['SS-88-LNN-WHL', 1], ['88whitefoamsqr', 1]);
    if (b.startsWith('Floating') || b.includes('Paper')) out.push(['SS-88-PPR', 1]);
  } else if (p === 'Custom Mini Frame') {
    const c = RC[col];
    if (c) out.push([`FC-S-MIN-2525-${c}`, 1]);
    out.push(['S-2525-REG-FRONT', 1], ['S-2525-REG-BACK', 1]);
  } else if (p === 'Custom Ornament') {
    const c = col ? (OC[col] ?? 'TW') : 'TW';
    out.push([`ORN-FRAME-${c}`, 1], ['ORN-GLASS', 1], ['ORN-FOAM', 1], ['ORN-BCK-LIN', 1]);
  }
  return out;
}

// ── Supplier routing ─────────────────────────────────────────────────────────

const GLASS_RE = /^OVL-.*-(ART-GLASS|REG-FRONT|REG-BACK)$/;
export const isInlineGlass = (sku: string) => GLASS_RE.test(sku) || sku === 'ORN-GLASS';

// InLine Ovals now supplies only oval and ornament glass; every other part
// whose Katana default supplier is still InLine ("moved") goes on the B&S PO.
export function route(item: Pick<InvItem, 'sku' | 'supplier'>): { orderFrom: Supplier; moved: boolean } {
  if (item.supplier !== INLINE) return { orderFrom: BS, moved: false };
  return isInlineGlass(item.sku) ? { orderFrom: INLINE, moved: false } : { orderFrom: BS, moved: true };
}

// ── Pricing (po_quantities.py) ───────────────────────────────────────────────

export type PriceSource = 'plan' | 'katana avg cost' | 'other location avg cost' | 'family median' | 'none';

export function family(sku: string): string {
  return /^(STK|RING|FC-)/.test(sku) ? sku.replace(/[-A-Z]+$/, '') : sku.replace(/^\d+/, '');
}

export function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return NaN;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// Plan sheet median → Katana average cost here → other location's average
// cost → family median (both locations' prices from the first two steps).
export function priceAll(inv: Record<Location, InvItem[]>, planPrices: Record<string, number>): Record<Location, Map<string, { unit: number; source: PriceSource }>> {
  const step1 = {} as Record<Location, Map<string, { unit: number; source: PriceSource }>>;
  const all: number[] = [];
  const famValues = new Map<string, number[]>();
  for (const loc of LOCATIONS) {
    const m = new Map<string, { unit: number; source: PriceSource }>();
    for (const it of inv[loc]) {
      const plan = planPrices[it.sku];
      const p = plan !== undefined && Number.isFinite(plan)
        ? { unit: plan, source: 'plan' as const }
        : { unit: it.avgCost, source: 'katana avg cost' as const };
      m.set(it.sku, p);
      if (p.unit > 0) { all.push(p.unit); const f = family(it.sku); famValues.set(f, [...(famValues.get(f) ?? []), p.unit]); }
    }
    step1[loc] = m;
  }
  const famMedian = new Map([...famValues].map(([f, v]) => [f, median(v)]));
  for (const loc of LOCATIONS) {
    const other = LOCATIONS.find(l => l !== loc)!;
    const otherAvg = new Map(inv[other].map(i => [i.sku, i.avgCost]));
    for (const it of inv[loc]) {
      const p = step1[loc].get(it.sku)!;
      if (p.unit > 0) continue;
      const alt = otherAvg.get(it.sku) ?? 0;
      if (alt > 0) { step1[loc].set(it.sku, { unit: alt, source: 'other location avg cost' }); continue; }
      const fm = famMedian.get(family(it.sku));
      step1[loc].set(it.sku, fm && fm > 0 ? { unit: fm, source: 'family median' } : { unit: 0, source: 'none' });
    }
  }
  return step1;
}

// ── Demand timeline (model.py build()) ───────────────────────────────────────

export interface Timeline {
  weeks:   string[];                     // Mondays
  demand:  Map<string, number[]>;        // sku → per-week demand
  cum:     Map<string, number[]>;        // running total
  lines:   number[];                     // queue + forecast lines per week
  fullThrough: string | null;            // last "full" queue week (forecast top-up starts after)
  unmapped: Map<string, number>;         // part SKU not in Katana → units
  queueSkus: Set<string>;                // SKUs with queue (not forecast) demand
}

export function buildTimeline(
  input: LocationInput, invSkus: Set<string>, forecast: Map<string, number>, start: string, s: Settings,
): Timeline {
  const weeks = Array.from({ length: s.horizonWeeks + 1 }, (_, i) => addWeeksIso(start, i));
  const weekIdx = new Map(weeks.map((w, i) => [w, i]));
  const known = new Set(input.knownSkus);
  const demand = new Map<string, number[]>();
  const mix = new Map<string, number>();
  const unmapped = new Map<string, number>();
  const queueSkus = new Set<string>();
  const row = (sku: string) => {
    let r = demand.get(sku);
    if (!r) { r = new Array(weeks.length).fill(0); demand.set(sku, r); }
    return r;
  };
  const cnt = new Map<string, number>();
  for (const q of input.queue) {
    cnt.set(q.designWeek, (cnt.get(q.designWeek) ?? 0) + 1);
    for (const [sku, n] of parts(q, { excludeBoutonnieres: s.excludeBoutonnieres, legacyHangingHardware: s.legacyHangingHardware })) {
      if (!invSkus.has(sku)) {
        if (!known.has(sku)) unmapped.set(sku, (unmapped.get(sku) ?? 0) + n);
        continue;
      }
      const i = weekIdx.get(q.designWeek);
      if (i !== undefined) { row(sku)[i] += n; queueSkus.add(sku); }
      mix.set(sku, (mix.get(sku) ?? 0) + n);
    }
  }
  const rows = input.queue.length;
  if (rows) mix.forEach((v, k) => mix.set(k, v / rows));

  // Planned lines per week; weeks past the plan use its last value.
  const planWeeks = [...forecast.keys()].sort();
  const lastPlan = planWeeks.length ? forecast.get(planWeeks[planWeeks.length - 1])! : null;
  const plan = (w: string) => forecast.get(w) ?? lastPlan;

  // The queue is complete through the last "full" week; after that, top up
  // to the plan's line count with the queue's average part mix.
  const queueWeeks = [...cnt.keys()].sort();
  const full = queueWeeks.filter(w => {
    const p = plan(w);
    return w >= s.firstFullWeek && p !== null && cnt.get(w)! >= (s.fullWeekPct / 100) * p;
  });
  const fullThrough = full.length ? full[full.length - 1] : queueWeeks[queueWeeks.length - 1] ?? null;

  const lines = weeks.map((w, i) => {
    let n = cnt.get(w) ?? 0;
    const p = plan(w);
    if (p !== null && fullThrough !== null && w > fullThrough && p > n) {
      mix.forEach((m, sku) => { row(sku)[i] += m * (p - n); });
      n = p;
    }
    return n;
  });

  const cum = new Map<string, number[]>();
  demand.forEach((d, sku) => {
    let c = 0;
    cum.set(sku, d.map(v => (c += v)));
  });
  return { weeks, demand, cum, lines, fullThrough, unmapped, queueSkus };
}

// Cumulative demand at time t, linear within the week (po_quantities.py cd()).
export function cd(tl: Timeline, sku: string, t: string): number {
  const d = tl.demand.get(sku);
  if (!d) return 0;
  const x = (toMs(t) - toMs(tl.weeks[0])) / (7 * DAY);
  let k = Math.floor(x);
  const f = x - k;
  k = Math.min(k, tl.weeks.length - 1);
  if (k < 0) return 0;
  const prev = k > 0 ? tl.cum.get(sku)![k - 1] : 0;
  return prev + f * d[k];
}

// ── Quantities ───────────────────────────────────────────────────────────────

interface Sku {
  item:     InvItem;
  orderFrom: Supplier;
  moved:    boolean;
  inStock:  number;       // after manual adjustments and designed pieces
  adjustment: number;
  designedUse: number;    // subtracted for designed, not-shipped pieces
  unit:     number;
  priceSource: PriceSource;
  runLow:   string | null;
}

const ceilQty = (x: number) => { const v = Math.ceil(Math.max(0, x) - 1e-9); return v > 0 ? v : 0; };

// Quantities at one cover (po_quantities.py po(), one iteration).
function qtyAt(skus: Sku[], tl: Timeline, poDate: string, cover: number, s: Settings): number[] {
  return skus.map(k => {
    const c = k.moved ? s.movedCoverWeeks : cover;
    const need = cd(tl, k.item.sku, addWeeksIso(poDate, s.planningLeadWeeks[k.orderFrom] + c));
    return ceilQty(need + k.item.safety - (k.inStock + k.item.expected));
  });
}

const spend = (skus: Sku[], q: number[]) => q.reduce((t, n, i) => t + n * skus[i].unit, 0);

// ── Output ───────────────────────────────────────────────────────────────────

export type Flag = 'RUSH' | 'NEEDED SOON' | null;

export interface Line {
  location:     Location;
  sku:          string;
  name:         string;
  variantId:    number | null;
  katanaSupplier: Supplier;
  orderFrom:    Supplier;
  moved:        boolean;
  inStock:      number;       // after adjustments and designed pieces
  katanaInStock: number;      // Katana's own figure
  adjustment:   number;
  designedUse:  number;       // subtracted for designed, not-shipped pieces
  expected:     number;
  safety:       number;
  demandToArrival: number;
  runLow:       string | null;
  arrival:      string;
  flag:         Flag;
  needQty:      number;       // need-only (cover 4)
  qty:          number;
  unit:         number;
  priceSource:  PriceSource;
}

export interface LocationResult {
  location:    Location;
  target:      number;
  cover:       number;        // cover weeks the fill reached into
  needOnly:    number;        // spend at minimum cover
  total:       number;
  needExceedsTarget: boolean;
  belowTarget: boolean;       // even max cover didn't reach the target
  fullThrough: string | null;
  lines:       Line[];        // every SKU with an order quantity or a flag
  unmapped:    { sku: string; units: number }[];
  negativeStock: { sku: string; inStock: number }[];
  // Designed pieces use more than Katana (+ adjustments) has: stock is
  // treated as 0, and the excess is shown here.
  designedOverStock: { sku: string; stock: number; designedUse: number }[];
  designedLines: number;
  noCover:     { sku: string; name: string }[];
  adjustments: Adjustment[];
}

export interface SplitResult {
  bouquets:  Record<Location, number>;
  window:    { from: string; to: string };  // [from, to)
  targets:   Record<Location, number>;
  raisedToMinimum: Location | null;
  overridden: boolean;
}

export interface CycleResult {
  poDate:      string;
  cycleTarget: number;
  split:       SplitResult;
  locations:   Record<Location, LocationResult>;
  total:       number;
  needOnly:    number;
  settings:    Settings;
}

// ── Location split ───────────────────────────────────────────────────────────

export function shareWindow(poDate: string, s: Settings): { from: string; to: string } {
  const to = addWeeksIso(mondayOfIso(poDate), -s.shareWindowLagWeeks);
  return { from: addWeeksIso(to, -s.shareWindowWeeks), to };
}

export function bouquetsReceived(queue: QueueRow[], w: { from: string; to: string }): number {
  return queue.filter(r => r.intakeSource === 'Bouquet received' && r.intakeDate >= w.from && r.intakeDate < w.to).length;
}

// Target × share; a location under the minimum is raised to it and the other
// lowered by the same amount, so the two still add up to the cycle total.
export function splitTarget(total: number, bouquets: Record<Location, number>, min: number): { targets: Record<Location, number>; raised: Location | null } {
  const sum = bouquets.Utah + bouquets.Georgia;
  const ut = sum > 0 ? total * bouquets.Utah / sum : total / 2;
  const t: Record<Location, number> = { Utah: ut, Georgia: total - ut };
  const floor = Math.min(min, total / 2);
  for (const loc of LOCATIONS) {
    if (t[loc] < floor) {
      const other = LOCATIONS.find(l => l !== loc)!;
      t[loc] = floor;
      t[other] = total - floor;
      return { targets: t, raised: loc };
    }
  }
  return { targets: t, raised: null };
}

// ── One location ─────────────────────────────────────────────────────────────

// Order to fill candidate lines in, given their run-low dates (null = never).
// Default: soonest run-low first, ties in Katana order. The Dec 3 regression
// test passes pandas' (unstable) tie order to reproduce the reference exactly.
export type FillOrder = (runLows: (string | null)[]) => number[];

export function buildLocation(
  loc: Location, input: LocationInput, prices: Map<string, { unit: number; source: PriceSource }>,
  forecast: Map<string, number>, poDate: string, target: number, s: Settings, fillOrder?: FillOrder,
): LocationResult {
  // Katana exports can list a SKU twice; keep the first, like the reference.
  // Parts that ship with a frame are never ours to order, so they're dropped
  // here: no safety-stock buy, run-low date, price or warning.
  const seen = new Set<string>();
  const inv = input.inventory.filter(i =>
    (s.legacyHangingHardware || !SUPPLIED_WITH_FRAME.has(i.sku)) && !seen.has(i.sku) && seen.add(i.sku));
  const adjBySku = new Map<string, number>();
  for (const a of input.adjustments) adjBySku.set(a.sku, (adjBySku.get(a.sku) ?? 0) + a.qty);
  const designedBySku = new Map<string, number>();
  for (const r of input.designed ?? []) {
    for (const [sku, n] of parts(r, { excludeBoutonnieres: s.excludeBoutonnieres, legacyHangingHardware: s.legacyHangingHardware })) designedBySku.set(sku, (designedBySku.get(sku) ?? 0) + n);
  }

  const start = mondayOfIso(poDate);
  const tl = buildTimeline(input, new Set(inv.map(i => i.sku)), forecast, start, s);

  const skus: Sku[] = inv.map(item => {
    const { orderFrom, moved } = route(item);
    const adjustment = adjBySku.get(item.sku) ?? 0;
    const designedUse = designedBySku.get(item.sku) ?? 0;
    const base = item.inStock + adjustment;
    // Negative in Katana itself stays negative (a PO not received); designed
    // pieces only take stock down to zero, like the What to order view.
    const inStock = base < 0 ? base : Math.max(0, base - designedUse);
    const p = prices.get(item.sku) ?? { unit: 0, source: 'none' as const };
    return { item, orderFrom, moved, adjustment, designedUse, inStock, unit: p.unit, priceSource: p.source, runLow: null };
  });

  // Run-low: first week where stock + on order − demand < safety stock,
  // after manual adjustments, for SKUs with demand.
  for (const k of skus) {
    const supply = k.inStock + k.item.expected;
    for (let w = 0; w < 60; w++) {
      const t = addWeeksIso(poDate, w);
      const c = cd(tl, k.item.sku, t);
      if (c > 0 && supply - c < k.item.safety) { k.runLow = t; break; }
    }
  }

  // Cover search: the first cover whose total reaches the target.
  const need = qtyAt(skus, tl, poDate, s.minCoverWeeks, s);
  const needOnly = spend(skus, need);
  let cover = s.minCoverWeeks;
  let qHigh = need;
  let tot = needOnly;
  for (let c = s.minCoverWeeks; c <= s.maxCoverWeeks; c++) {
    cover = c;
    qHigh = c === s.minCoverWeeks ? need : qtyAt(skus, tl, poDate, c, s);
    tot = spend(skus, qHigh);
    if (tot >= target) break;
  }

  let q: number[];
  let total: number;
  const needExceedsTarget = needOnly >= target;
  const belowTarget = tot < target;
  if (needExceedsTarget) {
    // Never drop required stock to hit the target; flag it instead.
    q = need; total = needOnly;
  } else if (belowTarget) {
    q = qHigh; total = tot;
  } else {
    // Exact fill: start one step below, then add the extra for `cover` one
    // SKU at a time, soonest run-low first, until the target is reached.
    const qLow = s.fillFrom === 'cover4' || cover - 1 <= s.minCoverWeeks ? need : qtyAt(skus, tl, poDate, cover - 1, s);
    q = [...qLow];
    total = spend(skus, q);
    const cand = skus.map((_, i) => i).filter(i => qHigh[i] > qLow[i]);
    const order = fillOrder
      ? fillOrder(cand.map(i => skus[i].runLow)).map(j => cand[j])
      : cand.sort((a, b) => (skus[a].runLow ?? '~').localeCompare(skus[b].runLow ?? '~') || a - b);
    const cap = s.overshootPct === null ? Infinity : target * (1 + s.overshootPct / 100);
    for (const i of order) {
      if (total >= target) break;
      const extra = qHigh[i] - qLow[i];
      const unit = skus[i].unit;
      // The whole line would overshoot the cap: take only the units needed
      // to reach the target.
      const n = total + extra * unit > cap && unit > 0 ? Math.min(extra, Math.ceil((target - total) / unit - 1e-9)) : extra;
      q[i] += n;
      total += n * unit;
    }
  }

  const lines: Line[] = [];
  skus.forEach((k, i) => {
    const arrival = addWeeksIso(poDate, s.actualLeadWeeks[k.orderFrom]);
    const flag: Flag = !k.runLow ? null
      : k.runLow < arrival ? 'RUSH'
      : k.runLow <= addWeeksIso(arrival, s.neededSoonWeeks) ? 'NEEDED SOON' : null;
    if (q[i] <= 0 && !flag) return;
    lines.push({
      location: loc, sku: k.item.sku, name: k.item.name, variantId: k.item.variantId,
      katanaSupplier: k.item.supplier, orderFrom: k.orderFrom, moved: k.moved,
      inStock: k.inStock, katanaInStock: k.item.inStock, adjustment: k.adjustment, designedUse: k.designedUse, expected: k.item.expected, safety: k.item.safety,
      demandToArrival: Math.round(cd(tl, k.item.sku, arrival) * 100) / 100,
      runLow: k.runLow, arrival, flag, needQty: need[i], qty: q[i], unit: k.unit, priceSource: k.priceSource,
    });
  });

  return {
    location: loc, target, cover, needOnly, total, needExceedsTarget, belowTarget,
    fullThrough: tl.fullThrough,
    lines,
    unmapped: [...tl.unmapped].map(([sku, units]) => ({ sku, units })).sort((a, b) => b.units - a.units),
    negativeStock: skus.filter(k => k.inStock < 0).map(k => ({ sku: k.item.sku, inStock: k.inStock })),
    designedOverStock: skus.filter(k => k.designedUse > 0 && k.item.inStock + k.adjustment >= 0 && k.designedUse > k.item.inStock + k.adjustment)
      .map(k => ({ sku: k.item.sku, stock: k.item.inStock + k.adjustment, designedUse: k.designedUse })),
    designedLines: input.designed?.length ?? 0,
    noCover: skus.filter(k => tl.queueSkus.has(k.item.sku) && k.inStock === 0 && k.item.expected === 0 && k.item.safety === 0)
      .map(k => ({ sku: k.item.sku, name: k.item.name })),
    adjustments: input.adjustments,
  };
}

// ── The whole cycle ──────────────────────────────────────────────────────────

export interface CycleInput {
  poDate:      string;
  cycleTarget: number;
  // Dollar target for Utah (Georgia gets the rest). Overrides the share split.
  utahTarget?: number | null;
  // Bouquet counts to split by, instead of counting the queue (regression).
  bouquets?:   Record<Location, number> | null;
  locations:   Record<Location, LocationInput>;
  forecast:    ForecastWeek[];
  planPrices:  Record<string, number>;
  settings?:   Partial<Settings>;
  fillOrder?:  FillOrder;
}

export function buildCycle(input: CycleInput): CycleResult {
  const s: Settings = { ...DEFAULT_SETTINGS, ...input.settings,
    planningLeadWeeks: { ...DEFAULT_SETTINGS.planningLeadWeeks, ...input.settings?.planningLeadWeeks },
    actualLeadWeeks:   { ...DEFAULT_SETTINGS.actualLeadWeeks, ...input.settings?.actualLeadWeeks } };
  const window = shareWindow(input.poDate, s);
  const bouquets = input.bouquets ?? {
    Utah: bouquetsReceived(input.locations.Utah.queue, window),
    Georgia: bouquetsReceived(input.locations.Georgia.queue, window),
  };
  let split: SplitResult;
  if (input.utahTarget !== undefined && input.utahTarget !== null && Number.isFinite(input.utahTarget)) {
    const ut = Math.max(0, Math.min(input.cycleTarget, input.utahTarget));
    split = { bouquets, window, targets: { Utah: ut, Georgia: input.cycleTarget - ut }, raisedToMinimum: null, overridden: true };
  } else {
    const { targets, raised } = splitTarget(input.cycleTarget, bouquets, s.minPerLocation);
    split = { bouquets, window, targets, raisedToMinimum: raised, overridden: false };
  }

  const prices = priceAll({ Utah: input.locations.Utah.inventory, Georgia: input.locations.Georgia.inventory }, input.planPrices);
  const locations = {} as Record<Location, LocationResult>;
  for (const loc of LOCATIONS) {
    const fc = new Map<string, number>();
    for (const f of input.forecast) { const v = f[loc]; if (v !== null && Number.isFinite(v)) fc.set(f.weekOf, v); }
    locations[loc] = buildLocation(loc, input.locations[loc], prices[loc], fc, input.poDate, split.targets[loc], s, input.fillOrder);
  }
  return {
    poDate: input.poDate,
    cycleTarget: input.cycleTarget,
    split,
    locations,
    total: locations.Utah.total + locations.Georgia.total,
    needOnly: locations.Utah.needOnly + locations.Georgia.needOnly,
    settings: s,
  };
}

// ── Review helpers (shared by the page and the Draft route) ──────────────────

export const lineTotal = (l: Pick<Line, 'qty' | 'unit'>) => l.qty * l.unit;

export interface PoGroup { location: Location; supplier: Supplier; key: string; label: string; lines: Line[]; total: number }

export const GROUPS: { location: Location; supplier: Supplier; key: string; label: string }[] = [
  { location: 'Utah',    supplier: BS,     key: 'UT-BS', label: 'UT – B&S' },
  { location: 'Utah',    supplier: INLINE, key: 'UT-IL', label: 'UT – InLine' },
  { location: 'Georgia', supplier: BS,     key: 'GA-BS', label: 'GA – B&S' },
  { location: 'Georgia', supplier: INLINE, key: 'GA-IL', label: 'GA – InLine' },
];

export function groupLines(lines: Line[]): PoGroup[] {
  return GROUPS.map(g => {
    const ls = lines.filter(l => l.location === g.location && l.orderFrom === g.supplier && l.qty > 0)
      .sort((a, b) => a.sku.localeCompare(b.sku));
    return { ...g, lines: ls, total: ls.reduce((t, l) => t + lineTotal(l), 0) };
  });
}

// Over the cap means Drafts need an explicit OK.
export function overCap(total: number, target: number, overshootPct: number | null): boolean {
  return total > target * (1 + (overshootPct ?? 3) / 100) + 0.005;
}

import type { ScheduleRule } from '@/lib/scheduleResolution';

// Bloom-stock products — Handprint / Paw Print / Footprint frames and Bloom
// Arrangement Recreation. They're made from Pressed Floral's own pressed
// flower stock, so unlike custom (sent-in) bouquets there's no drying /
// preservation stage: an order is ready to work the day it's placed, worked
// oldest order date first. Utah designers do them as an extra part of their
// role, under the separate Bloom Stock Products department (see
// BloomStockPage.tsx).
//
// Note: Bloom Arrangement Recreation stays excluded from Preservation and Design
// production counts, but Fulfillment's weekly actuals count it (see assignment-counts.ts) — this
// queue is its own separate view.

export type BloomStockProductKey = 'handprint' | 'pawprint' | 'footprint' | 'recreation';

// assumeFulfilledBefore: orders placed before this date (YYYY-MM-DD) are
// treated as already completed even if Shopify still shows the line item
// unfulfilled — older recreations/footprints were finished but never marked
// fulfilled, and would otherwise sit at the front of the queue (ops call,
// 2026-10-16).
export const BLOOM_STOCK_PRODUCTS: { key: BloomStockProductKey; productId: string; label: string; assumeFulfilledBefore?: string }[] = [
  { key: 'handprint',  productId: '8410988609706', label: 'Handprint Frame' },
  { key: 'pawprint',   productId: '8411931345066', label: 'Paw Print Frame' },
  { key: 'footprint',  productId: '8256519962794', label: 'Footprint Frame',              assumeFulfilledBefore: '2026-06-01' },
  { key: 'recreation', productId: '8115685195946', label: 'Bloom Arrangement Recreation', assumeFulfilledBefore: '2026-06-01' },
];

// Products a recreation can be sold as when a regular order is switched to a
// recreation after purchase (lost/moldy blooms, a later change of mind).
// They're Design's normal products, so they never join this queue on their
// own — only when the team adds that order on the Orders board.
export const SWITCHABLE_PRODUCT_IDS = new Set([
  '8036184785066',  // Pressed Frame
  '8256544800938',  // Custom Mini Frame
  '8352467845290',  // Boutonniere Frame
  '8040966193322',  // Custom Ornament
]);

export const BLOOM_STOCK_LABEL: Record<BloomStockProductKey, string> = Object.fromEntries(
  BLOOM_STOCK_PRODUCTS.map(p => [p.key, p.label])
) as Record<BloomStockProductKey, string>;

export const productByShopifyId = new Map(BLOOM_STOCK_PRODUCTS.map(p => [p.productId, p]));

export const emptyByProduct = (): Record<BloomStockProductKey, number> =>
  ({ handprint: 0, pawprint: 0, footprint: 0, recreation: 0 });

// The PF API returns a product title, not the Shopify product id. PF titles
// carry a prefix on some of these ("Custom Handprint Frame"), hence includes.
export function bloomStockKeyFromTitle(title: string | null | undefined): BloomStockProductKey | undefined {
  const t = title?.trim().toLowerCase() ?? '';
  return BLOOM_STOCK_PRODUCTS.find(p => t.includes(p.label.toLowerCase()))?.key;
}

// ─── Actuals auto-sync ────────────────────────────────────────────────────────
//
// created_by on bloom_stock_completions rows the Monday sync wrote (see
// bloomStockSync.ts). Those rows follow the PF app and are rewritten by each
// sync; rows typed in Historicals or marked Finished on the board are never
// touched.
export const AUTO_SYNC_CREATED_BY = 'pf-design-sync';

// One finished PF order product, credited to its designer. PF has one row per
// unit, and Design's count counts these rows.
export interface BloomStockDesignRow {
  orderProductUuid: string;
  orderName:        string;
  productKey:       BloomStockProductKey;
  member:           string;
}
export interface BloomStockShopifyOrder {
  orderId:   string;
  orderName: string;
  lines:     { lineItemId: string; productKey: BloomStockProductKey; quantity: number }[];
}
export interface BloomStockExistingCompletion {
  id:           string;
  line_item_id: string;
  week_of:      string;
  member_name:  string;
  units:        number;
  created_by:   string;
}
export interface BloomStockSyncWrite {
  week_of:      string;
  member_name:  string;
  order_name:   string;
  order_id:     string;
  line_item_id: string;
  product_key:  BloomStockProductKey;
  units:        number;
}
export interface BloomStockSyncPlan {
  writes:          BloomStockSyncWrite[];
  deleteIds:       string[];
  alreadyLogged:   number;   // lines someone logged by hand or on the board
  // PF rows with no live Shopify line to attach to (e.g. the item was edited
  // off the order). Reported, never guessed at.
  unmatched:       { orderName: string; productKey: BloomStockProductKey }[];
}

// Works out one week's writes. Completions are keyed by Shopify line item, so
// PF rows are attached to their order's line items; a line credits the first
// designer on it, with one unit per PF row.
//   · A line logged by hand or on the board stays — it's already counted.
//   · A line auto-credited to two weeks belongs to the earliest. Syncing oldest
//     week first means a corrected date has already been cleared from the
//     earlier week by the time the later one runs.
//   · An auto row this week that PF no longer supports is removed — unless
//     that person wasn't looked up this run (resolvedMembers), since missing
//     data must never read as zero.
export function planBloomStockSync(input: {
  weekOf:          string;
  rows:            BloomStockDesignRow[];
  orders:          BloomStockShopifyOrder[];
  existing:        BloomStockExistingCompletion[];
  resolvedMembers: string[];
}): BloomStockSyncPlan {
  const { weekOf, rows, orders, existing } = input;
  const orderByName = new Map(orders.map(o => [o.orderName, o]));
  const existingByLine = new Map(existing.map(e => [e.line_item_id, e]));
  const resolved = new Set(input.resolvedMembers.map(n => n.trim().toLowerCase()));

  const groups = new Map<string, BloomStockDesignRow[]>();
  for (const r of rows) {
    const k = `${r.orderName}|${r.productKey}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }

  const plan: BloomStockSyncPlan = { writes: [], deleteIds: [], alreadyLogged: 0, unmatched: [] };
  const supported = new Set<string>();

  for (const group of groups.values()) {
    const remaining = [...group].sort((a, b) => a.orderProductUuid.localeCompare(b.orderProductUuid));
    const { orderName, productKey } = remaining[0];
    const order = orderByName.get(orderName);
    const lines = (order?.lines ?? [])
      .filter(l => l.productKey === productKey && l.quantity > 0)
      .sort((a, b) => a.lineItemId.localeCompare(b.lineItemId));

    for (const line of lines) {
      if (remaining.length === 0) break;
      const taken = remaining.splice(0, line.quantity);
      supported.add(line.lineItemId);

      const prior = existingByLine.get(line.lineItemId);
      if (prior && prior.created_by !== AUTO_SYNC_CREATED_BY) { plan.alreadyLogged++; continue; }
      if (prior && prior.week_of < weekOf) continue;
      if (prior && prior.week_of === weekOf && prior.member_name === taken[0].member && Number(prior.units) === taken.length) continue;

      plan.writes.push({
        week_of: weekOf, member_name: taken[0].member, order_name: orderName, order_id: order!.orderId,
        line_item_id: line.lineItemId, product_key: productKey, units: taken.length,
      });
    }
    for (const r of remaining) plan.unmatched.push({ orderName: r.orderName, productKey: r.productKey });
  }

  for (const e of existing) {
    if (e.created_by === AUTO_SYNC_CREATED_BY && e.week_of === weekOf
      && !supported.has(e.line_item_id) && resolved.has(e.member_name.trim().toLowerCase())) {
      plan.deleteIds.push(e.id);
    }
  }
  return plan;
}

// Workflow status, mirroring the sections of the team's old tracking sheet.
// Only new / ready / influencer count toward the work queue — waiting (on
// the customer's own blooms or prints), hold and finished don't.
export type BloomStockStatus = 'new' | 'ready' | 'waiting' | 'hold' | 'influencer' | 'finished';
export const BLOOM_STOCK_STATUSES: { key: BloomStockStatus; label: string }[] = [
  { key: 'new',        label: 'New Orders' },
  { key: 'ready',      label: 'Ready to Design' },
  { key: 'waiting',    label: 'Waiting' },
  { key: 'hold',       label: 'Holding' },
  { key: 'influencer', label: 'Influencer' },
  { key: 'finished',   label: 'Finished' },
];
export const QUEUE_STATUSES = new Set<BloomStockStatus>(['new', 'ready', 'influencer']);

// What the order is, for sorting the board: handprints & footprints are
// Baby Prints, paw prints Paw Prints, Bloom Arrangement Recreations (and
// frames switched to one) Recreation. A baby/paw print whose Blooms Process
// is a recreation ("Help me customize" / "Recreate from a photo") is
// Recreation / Baby Prints or Recreation / Paw Prints. Set automatically;
// the team can override it per order.
export type BloomStockType = 'baby' | 'paw' | 'recreation' | 'recreation_baby' | 'recreation_paw';
export const BLOOM_STOCK_TYPE_LABEL: Record<BloomStockType, string> = {
  baby: 'Baby Prints', paw: 'Paw Prints', recreation: 'Recreation',
  recreation_baby: 'Recreation / Baby Prints', recreation_paw: 'Recreation / Paw Prints',
};
export const TYPE_BY_PRODUCT: Record<BloomStockProductKey, BloomStockType> =
  { handprint: 'baby', footprint: 'baby', pawprint: 'paw', recreation: 'recreation' };
// recreate = the order's Blooms Process add-on is a recreation (RECREATE_VARIANT_IDS).
export function bloomStockTypeFor(product: BloomStockProductKey, recreate: boolean): BloomStockType {
  const base = TYPE_BY_PRODUCT[product];
  return recreate && (base === 'baby' || base === 'paw') ? `recreation_${base}` : base;
}
// Any recreation type — these are assigned to Mia.
export function isRecreationType(t: BloomStockType): boolean {
  return t === 'recreation' || t.startsWith('recreation_');
}
// Older rows may hold the retired Blooms Process types (standard/rainbow) —
// those read as "no override".
export function asBloomStockType(v: unknown): BloomStockType | null {
  return typeof v === 'string' && v in BLOOM_STOCK_TYPE_LABEL ? v as BloomStockType : null;
}

// "Blooms Process" add-on variants (Shopify title search, 2026-10-18).
export const SEND_OWN_VARIANT_IDS = new Set([
  '46803740393642',  // Blooms Process — Send your own
  '47489459060906',  // Blooms Process Footprint — I'll send in my own
  '48176285450410',  // Blooms Process Paw Print — I'll send in my own
  '48191500189866',  // Blooms Process Handprint — I'll send in my own
]);
export const RECREATE_VARIANT_IDS = new Set([
  '46803740426410',  // Blooms Process — Recreate based off a photo
  '47489459093674',  // Blooms Process Footprint — Help me customize after purchase
  '48176285483178',  // Blooms Process Paw Print — Help me customize after purchase
  '48191500222634',  // Blooms Process Handprint — Help me customize after purchase
]);

export interface BloomStockQueueItem {
  lineItemId:   string;
  orderId:      string;   // Shopify legacy order id, for the admin link
  orderNumber:  string;   // e.g. "#41234"
  orderDate:    string;   // YYYY-MM-DD, Utah calendar day
  productKey:   BloomStockProductKey;
  variantTitle: string | null;
  quantity:     number;   // still-open units (unfulfilled minus logged complete)
  location:     'Utah' | 'Georgia' | null;  // order's location tag, if any
  eventDate:    string | null;
  customer:     string | null;
  // From the product (TYPE_BY_PRODUCT), unless the team overrode it.
  type:         BloomStockType;
  status:       BloomStockStatus;
  assignee:     string | null;
  notes:        string | null;
  // False until someone on the team has touched this order on the board —
  // new Shopify orders arrive unsorted and are flagged for review.
  sorted:       boolean;
  // Placed before the product's assumeFulfilledBefore date and never given a
  // status by the team — treated as done, hidden from the queue math.
  assumedDone:  boolean;
}

export interface BloomStockQueueResponse {
  items:       BloomStockQueueItem[];
  // Units ordered per ISO-Monday order week over the recent lookback, every
  // order regardless of fulfillment — the baseline intake pace for the
  // 52-week projection.
  intakeByWeek: { weekOf: string; byProduct: Record<BloomStockProductKey, number> }[];
  // Recreations sold as another product and switched later (tracked on the
  // board), by original order week — forecast separately at their recent pace.
  switchedByWeek: { weekOf: string; units: number }[];
  fetchedAt:   string;
  storeDomain: string;
}

// Utah settings (schedule_settings) ──────────────────────────────────────────

// A Bloom Stock Products roster member. standardWeeklyHours is their
// standing Mon–Sun template (one-off weeks override it via
// bloomStockDailyHours). Pay isn't stored here — CPO reads it from the
// Rippling upload by name.
export interface BloomStockMember {
  id:           string;
  name:         string;
  role?:        'specialist' | 'senior' | 'master';
  // Hours per item — the target each shift's item goal is built from. Set
  // by hand or with ↻ (last RATIO_WEEKS weeks of Bloom Stock Historicals);
  // never changed automatically, so goals don't tighten on their own.
  ratio?:       number;
  // Recent pace from the same Historicals, refreshed automatically once a
  // week (ratioUpdatedWeek = ISO Monday of that refresh). Capacity and
  // queue forecasts use recentRatio ?? ratio.
  recentRatio?: number;
  ratioUpdatedWeek?: string;
  standardWeeklyHours?: number[];
  startDate?:   string;
  endDate?:     string;
  // Date-bounded, toggleable replacements for standardWeeklyHours — see scheduleResolution.ts.
  scheduleRules?: ScheduleRule[];
  // ISO dates marked off on the Time Off calendar — see EmploymentWindow.daysOff.
  daysOff?: string[];
  // ISO date → hours off that day (partial day off) — see EmploymentWindow.hoursOff.
  hoursOff?: Record<string, number>;
}

export const DEFAULT_BLOOM_STOCK_ROSTER: BloomStockMember[] = [
  { id: 'bs-1', name: 'Jennika Merrill', standardWeeklyHours: [3, 3, 3, 3, 3, 0, 0] },
  { id: 'bs-2', name: 'Mia Legas Boots', standardWeeklyHours: [6, 6, 6, 6, 6, 0, 0] },
];

// A what-if launch: extra orders per week for a product that doesn't exist
// yet (or a promo spike on an existing one), worked by the same team at the
// same single ratio.
export interface BloomStockScenario {
  id:           string;
  name:         string;
  startWeek:    string;  // ISO Monday, first order week
  endWeek:      string;  // ISO Monday, last order week (inclusive)
  unitsPerWeek: number;
  enabled:      boolean;
}

// "Everything ordered before orderCutoff is finished by dueBy?"
export interface BloomStockDeadline {
  orderCutoff: string;  // YYYY-MM-DD, orders placed before this date
  dueBy:       string;  // YYYY-MM-DD, must be finished by this date
}

// ─── Projection ───────────────────────────────────────────────────────────────

// FIFO, week 0 = this week, all in items (hours ÷ the single ratio).
// backlog is items already ordered; intake[w] items ordered during week w;
// capacity[w] items the scheduled hours can finish in week w. For orders placed in week w, returns the week index in
// which their last unit is finished (null = not within the horizon). Orders
// placed in a week can be worked that same week — no drying stage.
export function bloomStockDoneWeeks(backlog: number, intake: number[], capacity: number[]): (number | null)[] {
  const cumCap: number[] = [];
  capacity.reduce((s, c, i) => (cumCap[i] = s + c), 0);
  let demand = backlog;
  return intake.map((h, w) => {
    demand += h;
    if (demand <= 1e-9) return w;
    for (let t = w; t < cumCap.length; t++) if (cumCap[t] >= demand - 1e-9) return t;
    return null;
  });
}

// ─── Seasonal order forecast ──────────────────────────────────────────────────
//
// Same idea as Design's bouquet-arrival estimate (last year × growth), done
// per product because they launched at different times:
//   forecast(week) = last year's same week (5-week centred average, so one
//                    odd week doesn't swing it) × that product's growth
//   growth         = its last 12 weeks ÷ the same 12 weeks a year earlier
//                    (clamped 0.5–3)
// A product without a real year of history (fewer than
// SEASONAL_MIN_LY_ORDERS in last year's matching 12 weeks — e.g. Footprint,
// launched Oct 2025, or Handprint/Paw Print, Apr 2026) uses its own trailing
// 8-week average instead, so a launch trickle doesn't become a 3× growth rate.
const SEASONAL_MIN_LY_ORDERS = 10;

export interface BloomStockForecastBasis {
  method:     'seasonal' | 'recent';
  growth?:    number;   // seasonal only
  lastYear?:  number;   // seasonal only: smoothed same-week-last-year units
}
export interface BloomStockWeekForecast {
  byProduct: Record<BloomStockProductKey, number>;
  switched:  number;   // switched recreations (8-week average), included in total
  total:     number;
  basis:     Record<BloomStockProductKey, BloomStockForecastBasis>;
}

function addWeeksIso(iso: string, n: number): string {
  const d = new Date(iso + 'T12:00:00');
  d.setDate(d.getDate() + n * 7);
  return d.toISOString().split('T')[0];
}

export function forecastBloomStockWeek(
  history: Map<string, Record<BloomStockProductKey, number>>,  // ISO Monday → units ordered
  weekIso: string,
  thisMonday: string,
  switchedHistory: Map<string, number> = new Map(),
): BloomStockWeekForecast {
  const at = (w: string, k: BloomStockProductKey) => history.get(w)?.[k] ?? 0;
  const sumWeeks = (from: string, offsets: number[], k: BloomStockProductKey) =>
    offsets.reduce((t, o) => t + at(addWeeksIso(from, o), k), 0);
  const last12 = Array.from({ length: 12 }, (_, i) => -(i + 1));
  const last8 = Array.from({ length: 8 }, (_, i) => -(i + 1));

  const byProduct = emptyByProduct();
  const basis = {} as Record<BloomStockProductKey, BloomStockForecastBasis>;
  for (const p of BLOOM_STOCK_PRODUCTS) {
    const recent = sumWeeks(thisMonday, last12, p.key);
    const recentLY = sumWeeks(addWeeksIso(thisMonday, -52), last12, p.key);
    if (recentLY >= SEASONAL_MIN_LY_ORDERS) {
      const growth = Math.min(3, Math.max(0.5, recent / recentLY));
      const lastYear = sumWeeks(addWeeksIso(weekIso, -52), [-2, -1, 0, 1, 2], p.key) / 5;
      byProduct[p.key] = lastYear * growth;
      basis[p.key] = { method: 'seasonal', growth: Math.round(growth * 100) / 100, lastYear: Math.round(lastYear * 10) / 10 };
    } else {
      byProduct[p.key] = sumWeeks(thisMonday, last8, p.key) / 8;
      basis[p.key] = { method: 'recent' };
    }
  }
  const switched = last8.reduce((t, o) => t + (switchedHistory.get(addWeeksIso(thisMonday, o)) ?? 0), 0) / 8;
  return { byProduct, switched, total: BLOOM_STOCK_PRODUCTS.reduce((t, p) => t + byProduct[p.key], 0) + switched, basis };
}

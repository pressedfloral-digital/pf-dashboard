// Which active projects probably aren't real work, judged against their
// Shopify order. 'hide' means clearly not work to do; 'review' means someone
// should look. Pure rules: facts come from src/lib/shopifyChecks.ts.

/** One Shopify order, as saved in pf_shopify_order_checks.orders. */
export interface ShopifyOrderFacts {
  id:         string;        // numeric order id, for the admin link
  createdAt:  string;
  cancelled:  boolean;
  refunded:   boolean;       // payment fully refunded
  archived:   boolean;
  staffEmail: boolean;       // placed with a pressedfloral.com email
  lines:      ShopifyLineFacts[];
}

export interface ShopifyLineFacts {
  variantId: string;
  title:     string;
  variant:   string;
  quantity:  number;         // after refunds and removals
  unshipped: number;
  shippedAt: string | null;  // newest fulfillment that includes the line
}

export const FLAGS = {
  notAProject:     { action: 'hide',   label: 'Shipping label, deposit or gift card' },
  refunded:        { action: 'hide',   label: 'Cancelled, refunded or removed in Shopify' },
  shipped:         { action: 'hide',   label: 'Shipped in Shopify, no movement here since' },
  refundedActive:  { action: 'review', label: 'Refunded in Shopify, but may still be in production' },
  shippedActive:   { action: 'review', label: 'Shipped in Shopify, but moved here since' },
  archived:        { action: 'review', label: 'Order archived in Shopify, item not shipped' },
  staff:           { action: 'review', label: 'Ordered with a staff email' },
  notInShopify:    { action: 'review', label: 'Not found in Shopify' },
  stale180:        { action: 'review', label: 'No status change in 180+ days' },
  stale90:         { action: 'review', label: 'No status change in 90–179 days' },
} as const satisfies Record<string, { action: 'hide' | 'review'; label: string }>;

export type FlagKey = keyof typeof FLAGS;

const DAY_MS = 86_400_000;
// A refund this soon after the last status change could still be in someone's hands.
const ACTIVE_DAYS = 30;
// In-person sales are often marked fulfilled at checkout, and shipping labels
// go out within days, so an early fulfillment doesn't mean the piece shipped.
const REAL_SHIPMENT_DAYS = 14;
// Status updates made while packing up can land just after the shipment.
const SHIPMENT_GRACE_DAYS = 2;

export interface FlagInput {
  notAProject:  boolean;
  orderedAt:    string;
  variantId:    string;
  productTitle: string;
  variantTitle: string;
  since:        string | null; // when it entered its status
  sinceIsAtLeast: boolean;     // it entered some time before `since`
}

/** The Shopify order for a project; order names repeat, so take the closest by date. */
export function closestOrder(orders: ShopifyOrderFacts[], orderedAt: string): ShopifyOrderFacts | null {
  const at = Date.parse(orderedAt);
  return orders.reduce<ShopifyOrderFacts | null>((best, o) =>
    !best || Math.abs(Date.parse(o.createdAt) - at) < Math.abs(Date.parse(best.createdAt) - at) ? o : best, null);
}

function linesFor(order: ShopifyOrderFacts, p: FlagInput): ShopifyLineFacts[] {
  const byVariant = p.variantId ? order.lines.filter(l => l.variantId === p.variantId) : [];
  if (byVariant.length) return byVariant;
  const byTitle = order.lines.filter(l => l.title === p.productTitle);
  const exact = byTitle.filter(l => l.variant === p.variantTitle);
  return exact.length ? exact : byTitle;
}

/**
 * The first rule that applies, or null. `orders` is undefined when Shopify
 * hasn't been checked for this order yet, which flags nothing on that account.
 */
export function flagProject(p: FlagInput, orders: ShopifyOrderFacts[] | undefined, now: number): FlagKey | null {
  if (p.notAProject) return 'notAProject';
  const since = p.since ? Date.parse(p.since) : null;
  const days = since === null ? null : (now - since) / DAY_MS;
  const order = orders ? closestOrder(orders, p.orderedAt) : null;

  if (order) {
    const lines = linesFor(order, p);
    const quantity  = lines.reduce((n, l) => n + l.quantity, 0);
    const unshipped = lines.reduce((n, l) => n + l.unshipped, 0);

    if (order.cancelled || order.refunded || (lines.length > 0 && quantity === 0)) {
      return days !== null && days >= ACTIVE_DAYS ? 'refunded' : 'refundedActive';
    }
    const shippedAt = Math.max(...lines.map(l => (l.shippedAt ? Date.parse(l.shippedAt) : 0)));
    if (lines.length > 0 && unshipped === 0 && shippedAt - Date.parse(order.createdAt) >= REAL_SHIPMENT_DAYS * DAY_MS) {
      // A minimum date isn't a move: the project has sat still since before it.
      const still = since !== null && (p.sinceIsAtLeast || since <= shippedAt + SHIPMENT_GRACE_DAYS * DAY_MS);
      return still ? 'shipped' : 'shippedActive';
    }
    if (order.staffEmail) return 'staff';
    if (order.archived && unshipped > 0) return 'archived';
  } else if (orders) {
    return 'notInShopify';
  }
  if (days !== null && days >= 180) return 'stale180';
  if (days !== null && days >= 90) return 'stale90';
  return null;
}

// ── Reviews ──────────────────────────────────────────────────────────────────

export const VERDICTS = ['fine', 'excluded'] as const;
/** 'fine' counts the project in its department again; 'excluded' leaves it out. */
export type Verdict = typeof VERDICTS[number];

/** What someone decided about a project in "Needs review". */
export interface Review { verdict: Verdict; flag: string; status: string; by: string | null; at: string }

export interface Decision { verdict: Verdict; by: string | null; at: string }

/**
 * The decision that still applies to a project, if any. Both kinds end when
 * its status changes. 'fine' also ends when it's flagged for a new reason
 * (say, a refund), which needs a fresh look; an excluded project stays out.
 */
export function decisionFor(review: Review | undefined, flag: FlagKey | null, status: string): Decision | null {
  if (!review || review.status !== status) return null;
  if (review.verdict === 'fine' && (review.flag !== flag || FLAGS[flag].action !== 'review')) return null;
  return { verdict: review.verdict, by: review.by, at: review.at };
}

export type Placement = 'counted' | 'review' | 'excluded' | 'hidden';

/** Where a project goes on the page. */
export function placement(flag: FlagKey | null, decision: Decision | null): Placement {
  if (flag && FLAGS[flag].action === 'hide') return 'hidden';
  if (decision) return decision.verdict === 'fine' ? 'counted' : 'excluded';
  return flag ? 'review' : 'counted';
}

// ── Shopify check notice ─────────────────────────────────────────────────────

// The check runs every 4 hours, so past this a run was missed.
const CHECK_OVERDUE_MS = 6 * 60 * 60_000;
// New orders wait for the next run; a few are normal, this many aren't.
const MANY_UNCHECKED = 100;

/** What to tell people when the Shopify check isn't keeping up, or null when it is. */
export function shopifyCheckNotice(shopify: { checkedAt: string | null; unchecked: number }, now: number): string | null {
  const overdue = !shopify.checkedAt || now - Date.parse(shopify.checkedAt) > CHECK_OVERDUE_MS;
  if (!overdue && shopify.unchecked <= MANY_UNCHECKED) return null;
  const waiting = shopify.unchecked > 0
    ? ` ${shopify.unchecked} order${shopify.unchecked === 1 ? ' hasn’t' : 's haven’t'} been checked yet.`
    : '';
  return `The Shopify check is ${overdue ? 'overdue' : 'behind'}, so some cancelled or shipped projects may be counted.${waiting}`;
}

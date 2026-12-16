import { supabase } from '@/lib/supabase';
import { retryDropped } from '@/lib/retryDropped';
import { shopifyGraphql } from '@/lib/shopifyGraphql';
import { scanActiveProjects } from '@/lib/previewProjects';
import type { ShopifyOrderFacts } from '@/lib/projectFlags';

// Saves what Shopify says about every order with active projects, for the
// Preview tab's flags. Looking up ~5,000 orders takes minutes, so
// /api/cron/sync-shopify-checks does it and the page reads the saved result.

const ORDERS_PER_QUERY = 25;
const PARALLEL = 3;
const SCAN_BUDGET_MS = 100_000;
const KEEP_DAYS = 30;

const QUERY = `query ($q: String!) {
  orders(first: 100, query: $q) {
    nodes {
      legacyResourceId name createdAt cancelledAt closedAt displayFinancialStatus email
      lineItems(first: 50) {
        nodes { id title variantTitle currentQuantity unfulfilledQuantity variant { legacyResourceId } }
      }
      fulfillments(first: 10) {
        createdAt status
        fulfillmentLineItems(first: 50) { nodes { lineItem { id } } }
      }
    }
  }
}`;

interface OrderNode {
  legacyResourceId: string; name: string; createdAt: string; cancelledAt: string | null; closedAt: string | null;
  displayFinancialStatus: string | null; email: string | null;
  lineItems: { nodes: { id: string; title: string; variantTitle: string | null; currentQuantity: number; unfulfilledQuantity: number; variant: { legacyResourceId: string } | null }[] };
  fulfillments: { createdAt: string; status: string; fulfillmentLineItems: { nodes: { lineItem: { id: string } }[] } }[];
}

function toFacts(o: OrderNode): ShopifyOrderFacts {
  const shippedAt = new Map<string, string>();
  for (const f of o.fulfillments) {
    if (f.status === 'CANCELLED') continue;
    for (const { lineItem } of f.fulfillmentLineItems.nodes) {
      if (f.createdAt > (shippedAt.get(lineItem.id) ?? '')) shippedAt.set(lineItem.id, f.createdAt);
    }
  }
  return {
    id:         o.legacyResourceId,
    createdAt:  o.createdAt,
    cancelled:  !!o.cancelledAt,
    refunded:   o.displayFinancialStatus === 'REFUNDED',
    archived:   !!o.closedAt,
    staffEmail: !!o.email?.toLowerCase().endsWith('@pressedfloral.com'),
    lines: o.lineItems.nodes.map(l => ({
      variantId: l.variant?.legacyResourceId ?? '',
      title:     l.title,
      variant:   l.variantTitle ?? '',
      quantity:  l.currentQuantity,
      unshipped: l.unfulfilledQuantity,
      shippedAt: shippedAt.get(l.id) ?? null,
    })),
  };
}

// Orders from before the "#" prefix are named with the bare number.
async function lookUp(nums: string[]): Promise<Map<string, ShopifyOrderFacts[]>> {
  const q = nums.map(n => `name:"#${n}" OR name:"${n}"`).join(' OR ');
  const { orders } = await shopifyGraphql<{ orders: { nodes: OrderNode[] } }>(QUERY, { q });
  const found = new Map<string, ShopifyOrderFacts[]>(nums.map(n => [n, []]));
  for (const o of orders.nodes) found.get(o.name.replace(/^#/, ''))?.push(toFacts(o));
  return found;
}

/** Checks every active order, least recently checked first, until done or out of time. */
export async function syncShopifyChecks(budgetMs: number): Promise<{ orders: number; checked: number; failed: number; done: boolean; failedMonths: string[] }> {
  const startedAt = Date.now();
  const { projects, failedMonths } = await scanActiveProjects(SCAN_BUDGET_MS);
  const nums = [...new Set(projects.map(p => p.num))];

  const lastChecked = new Map<string, string>();
  for (let from = 0; ; from += 1000) {
    const data = await retryDropped(async () => {
      const { data, error } = await supabase.from('pf_shopify_order_checks')
        .select('order_number, checked_at').order('order_number').range(from, from + 999);
      if (error) throw error;
      return data;
    });
    (data ?? []).forEach(r => lastChecked.set(r.order_number, r.checked_at));
    if (!data || data.length < 1000) break;
  }
  nums.sort((a, b) => (lastChecked.get(a) ?? '').localeCompare(lastChecked.get(b) ?? ''));

  const batches: string[][] = [];
  for (let i = 0; i < nums.length; i += ORDERS_PER_QUERY) batches.push(nums.slice(i, i + ORDERS_PER_QUERY));
  let next = 0, checked = 0, failed = 0;
  async function worker() {
    while (next < batches.length && Date.now() - startedAt < budgetMs) {
      const batch = batches[next++];
      let found;
      try {
        found = await lookUp(batch);
      } catch (e) {
        // Keep the last saved answer; these go first next time.
        console.error('Shopify order check failed', e);
        failed += batch.length;
        continue;
      }
      const checkedAt = new Date().toISOString();
      const rows = [...found].map(([order_number, orders]) => ({ order_number, orders, checked_at: checkedAt }));
      await retryDropped(async () => {
        const { error } = await supabase.from('pf_shopify_order_checks').upsert(rows, { onConflict: 'order_number' });
        if (error) throw error;
      });
      checked += batch.length;
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker));

  // Orders that finished drop out of the scan and stop being refreshed.
  const { error: pruneError } = await supabase.from('pf_shopify_order_checks')
    .delete().lt('checked_at', new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString());
  if (pruneError) throw pruneError;
  return { orders: nums.length, checked, failed, done: checked === nums.length, failedMonths };
}

export interface ShopifyChecks { checkedAt: string | null; orders: Record<string, ShopifyOrderFacts[]> }

export async function loadShopifyChecks(orderNumbers: string[]): Promise<ShopifyChecks> {
  const { data, error } = await supabase.rpc('pf_shopify_checks', { order_numbers: orderNumbers });
  if (error) throw error;
  return { checkedAt: data?.checked_at ?? null, orders: data?.orders ?? {} };
}

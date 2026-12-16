import { NextResponse } from 'next/server';
import { requirePreviewAccess } from '@/lib/previewAccess';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/errorMessage';
import { retryDropped } from '@/lib/retryDropped';
import { isNonDesignProduct } from '@/lib/designInventory';
import { scanActiveProjects } from '@/lib/previewProjects';
import { closestOrder, decisionFor, flagProject, placement, type Review } from '@/lib/projectFlags';
import { loadReviews } from '@/lib/projectReviews';
import { loadShopifyChecks, type ShopifyChecks } from '@/lib/shopifyChecks';
import { loadStatusLog, loadUsualTimes } from '@/lib/statusChanges';
import { enteredStatus, scopeForProfile, type OwnershipScope, type StatusItem, type StatusLog, type UsualTime } from '@/lib/statusOwnership';

export const maxDuration = 120;

export interface ManagerOption extends OwnershipScope {
  id:   string;
  name: string;
  role: string;
}

// Stop scanning order months before maxDuration, leaving time for the lookups.
const SCAN_BUDGET_MS = 95_000;

export async function GET() {
  const denied = await requirePreviewAccess();
  if (denied) return denied;

  try {
    const { projects, failedMonths } = await scanActiveProjects(SCAN_BUDGET_MS);

    // Counts and lists still work without the status log; only days are lost.
    let log: StatusLog = { syncedThrough: null, caughtUp: false, latest: {} };
    let usual: UsualTime[] = [];
    let statusLogError: string | null = null;
    try {
      log = await retryDropped(() => loadStatusLog(projects.flatMap(p => p.report.orderProductUuid ?? [])));
      // Part of the log would give a misleading "usual" time.
      if (log.caughtUp) usual = await retryDropped(loadUsualTimes);
    } catch (e) {
      statusLogError = errorMessage(e);
    }
    let checks: ShopifyChecks = { checkedAt: null, orders: {} };
    let shopifyError: string | null = null;
    try {
      checks = await retryDropped(() => loadShopifyChecks([...new Set(projects.map(p => p.num))]));
    } catch (e) {
      shopifyError = errorMessage(e);
    }

    let reviews = new Map<string, Review>();
    let reviewsError: string | null = null;
    try {
      reviews = await retryDropped(loadReviews);
    } catch (e) {
      reviewsError = errorMessage(e);
    }

    const now = Date.now();
    // Projects that clearly aren't work never reach the page.
    const items: StatusItem[] = projects.map(({ key, num, status, report: r }) => {
      const entered = enteredStatus({ orderProductUuid: r.orderProductUuid, status, orderedAt: r.originalOrderDate }, log);
      const orders = checks.orders[num];
      const flag = flagProject({
        notAProject:  isNonDesignProduct(r.productTitle ?? ''),
        orderedAt:    r.originalOrderDate ?? '',
        variantId:    String(r.variantId ?? ''),
        productTitle: r.productTitle ?? '',
        variantTitle: r.variantTitle ?? '',
        ...entered,
      }, orders, now);
      return {
        key,
        num,
        name:      r.orderName?.trim() ?? '',
        variant:   r.variantTitle ?? '',
        status,
        location:  r.location ?? '',
        orderDate: r.originalOrderDate?.split('T')[0] ?? '',
        eventDate: r.eventDate?.split('T')[0] ?? '',
        ...entered,
        product:   r.productTitle ?? '',
        flag,
        decision:  decisionFor(r.orderProductUuid ? reviews.get(r.orderProductUuid) : undefined, flag, status),
        uuid:      r.orderProductUuid ?? null,
        shopifyId: orders ? closestOrder(orders, r.originalOrderDate ?? '')?.id ?? null : null,
      };
    }).filter(i => placement(i.flag, i.decision) !== 'hidden');

    const profiles = await retryDropped(async () => {
      const { data, error } = await supabase
        .from('user_profiles')
        .select('clerk_user_id, full_name, role, location, department')
        .in('role', ['manager', 'general_manager'])
        .order('full_name');
      if (error) throw error;
      return data;
    });

    const managers: ManagerOption[] = (profiles ?? []).map(p => ({
      id:   p.clerk_user_id as string,
      name: (p.full_name as string | null) ?? 'Unnamed',
      role: p.role as string,
      ...scopeForProfile({ role: p.role, location: p.location, department: p.department }),
    }));

    return NextResponse.json({
      items, managers, failedMonths, usual, statusLogError, shopifyError, reviewsError,
      statusLog: { syncedThrough: log.syncedThrough, caughtUp: log.caughtUp },
      shopify: {
        checkedAt: checks.checkedAt,
        unchecked: new Set(projects.filter(p => !checks.orders[p.num]).map(p => p.num)).size,
        adminUrl:  `https://${process.env.SHOPIFY_STORE_DOMAIN?.trim()}/admin/orders/`,
      },
      generatedAt: new Date().toISOString(),
    });
  } catch (e) {
    return NextResponse.json({ error: `Couldn't load statuses: ${errorMessage(e)}` }, { status: 500 });
  }
}

import { pfGetReport, fmtDate } from '@/lib/pf-api';
import { weeklyReportLineKeyer } from '@/lib/weeklyReportLineKey';
import { isPreviewTestOrderName } from '@/lib/testOrders';
import { OWNED_STATUSES } from '@/lib/statusOwnership';

// Every project in a department-owned status, from the PF API's order
// reports. Shared by the Preview tab and the job that checks those orders
// against Shopify, so both look at the same projects.

export interface WeeklyReportItem {
  orderProductUuid?: string;
  orderNumber?: string | number;
  shopifyOrderNumber?: string | number;
  orderName?: string;
  status?: string;
  location?: string;
  originalOrderDate?: string;
  productTitle?: string;
  variantId?: string | number | null;
  variantTitle?: string;
  eventDate?: string;
}

export interface ActiveProject { key: string; num: string; status: string; report: WeeklyReportItem }

// Same 48-month window as /api/pipeline-orders, so the counts agree with the
// Department Dashboard drill-down. One scan serves every status at once.
const MONTHS = 48;

/**
 * Months are loaded one at a time (the API serves one WeeklyReport at once),
 * ~30s for all 48. If the API stays busy, stop at `budgetMs` and report the
 * months not loaded rather than timing out with nothing.
 */
export async function scanActiveProjects(budgetMs: number): Promise<{
  projects: ActiveProject[];
  testOrdersHidden: number;   // order products screened out as test orders
  failedMonths: string[];     // 'YYYY-MM', newest first
}> {
  const started = Date.now();
  const today = new Date();
  const lineKey = weeklyReportLineKeyer();
  const projects: ActiveProject[] = [];
  let testOrdersHidden = 0;
  const failedMonths: string[] = [];

  for (let m = 0; m < MONTHS; m++) {
    const first = new Date(today.getFullYear(), today.getMonth() - m, 1);
    const last  = m === 0 ? today : new Date(today.getFullYear(), today.getMonth() - m + 1, 0);
    const rows = Date.now() - started < budgetMs
      ? await pfGetReport<WeeklyReportItem[]>(`/OrderProducts/WeeklyReport?startDate=${fmtDate(first)}&endDate=${fmtDate(last)}`)
      : null;
    if (!rows) { failedMonths.push(fmtDate(first).slice(0, 7)); continue; }
    for (const r of rows) {
      if (!r.status || !OWNED_STATUSES.has(r.status)) continue;
      if (isPreviewTestOrderName(r.orderName)) { testOrdersHidden++; continue; }
      const num = String(r.orderNumber ?? r.shopifyOrderNumber ?? '');
      if (!num) continue;
      const key = lineKey(num, r);
      if (key === null) continue;
      projects.push({ key, num, status: r.status, report: r });
    }
  }
  return { projects, testOrdersHidden, failedMonths };
}

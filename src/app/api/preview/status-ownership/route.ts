import { NextResponse } from 'next/server';
import { requirePreviewAccess } from '@/lib/previewAccess';
import { pfGetReport, fmtDate } from '@/lib/pf-api';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/errorMessage';
import { weeklyReportLineKeyer } from '@/lib/weeklyReportLineKey';
import { isTestOrderName } from '@/lib/testOrders';
import { OWNED_STATUSES, scopeForProfile, type OwnershipScope, type StatusItem } from '@/lib/statusOwnership';

export const maxDuration = 120;

interface WeeklyReportItem {
  orderProductUuid?: string;
  orderNumber?: string | number;
  shopifyOrderNumber?: string | number;
  orderName?: string;
  status?: string;
  location?: string;
  originalOrderDate?: string;
  orderDateUpdated?: string | null;
  variantTitle?: string;
  eventDate?: string;
}

export interface ManagerOption extends OwnershipScope {
  id:   string;
  name: string;
  role: string;
}

// Same 48-month window as /api/pipeline-orders, so the counts agree with the
// Department Dashboard drill-down. One scan serves every status at once.
const MONTHS = 48;
// Months are loaded one at a time (the API serves one WeeklyReport at once),
// ~30s for all 48. If the API stays busy, stop before maxDuration and report
// the months not loaded rather than timing out with nothing.
const DEADLINE_MS = 100_000;

export async function GET() {
  const denied = await requirePreviewAccess();
  if (denied) return denied;

  try {
    const started = Date.now();
    const today = new Date();
    const lineKey = weeklyReportLineKeyer();
    const items: StatusItem[] = [];
    let testOrdersHidden = 0; // order products screened out as test orders
    const failedMonths: string[] = []; // 'YYYY-MM', newest first

    for (let m = 0; m < MONTHS; m++) {
      const first = new Date(today.getFullYear(), today.getMonth() - m, 1);
      const last  = m === 0 ? today : new Date(today.getFullYear(), today.getMonth() - m + 1, 0);
      const month = fmtDate(first).slice(0, 7);
      const rows = Date.now() - started < DEADLINE_MS
        ? await pfGetReport<WeeklyReportItem[]>(`/OrderProducts/WeeklyReport?startDate=${fmtDate(first)}&endDate=${fmtDate(last)}`)
        : null;
      if (!rows) { failedMonths.push(month); continue; }
      for (const r of rows) {
        if (!r.status || !OWNED_STATUSES.has(r.status)) continue;
        if (isTestOrderName(r.orderName)) { testOrdersHidden++; continue; }
        const num = String(r.orderNumber ?? r.shopifyOrderNumber ?? '');
        if (!num) continue;
        const key = lineKey(num, r);
        if (key === null) continue;
        items.push({
          key,
          num,
          name:      r.orderName ?? '',
          variant:   r.variantTitle ?? '',
          status:    r.status,
          location:  r.location ?? '',
          orderDate: r.originalOrderDate?.split('T')[0] ?? '',
          eventDate: r.eventDate?.split('T')[0] ?? '',
          since:     r.orderDateUpdated ?? r.originalOrderDate ?? null,
          sinceIsOrderDate: !r.orderDateUpdated,
        });
      }
    }

    const { data: profiles, error } = await supabase
      .from('user_profiles')
      .select('clerk_user_id, full_name, role, location, department')
      .in('role', ['manager', 'general_manager'])
      .order('full_name');
    if (error) throw error;

    const managers: ManagerOption[] = (profiles ?? []).map(p => ({
      id:   p.clerk_user_id as string,
      name: (p.full_name as string | null) ?? 'Unnamed',
      role: p.role as string,
      ...scopeForProfile({ role: p.role, location: p.location, department: p.department }),
    }));

    return NextResponse.json({ items, managers, failedMonths, testOrdersHidden, generatedAt: new Date().toISOString() });
  } catch (e) {
    return NextResponse.json({ error: `Couldn't load statuses: ${errorMessage(e)}` }, { status: 500 });
  }
}

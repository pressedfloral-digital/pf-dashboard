import { NextResponse } from 'next/server';
import { requirePreviewAccess } from '@/lib/previewAccess';
import { pfGetAll, fmtDate } from '@/lib/pf-api';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/errorMessage';
import { weeklyReportLineKeyer } from '@/lib/weeklyReportLineKey';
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
const PARALLEL = 8;

export async function GET() {
  const denied = await requirePreviewAccess();
  if (denied) return denied;

  try {
    const paths: string[] = [];
    const today = new Date();
    for (let m = 0; m < MONTHS; m++) {
      const first = new Date(today.getFullYear(), today.getMonth() - m, 1);
      const last  = m === 0 ? today : new Date(today.getFullYear(), today.getMonth() - m + 1, 0);
      paths.push(`/OrderProducts/WeeklyReport?startDate=${fmtDate(first)}&endDate=${fmtDate(last)}`);
    }

    const lineKey = weeklyReportLineKeyer();
    const items: StatusItem[] = [];
    let failedMonths = 0;

    for (let i = 0; i < paths.length; i += PARALLEL) {
      const results = await pfGetAll<WeeklyReportItem[]>(paths.slice(i, i + PARALLEL));
      for (const rows of results) {
        if (!rows) { failedMonths++; continue; }
        for (const r of rows) {
          if (!r.status || !OWNED_STATUSES.has(r.status)) continue;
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

    return NextResponse.json({ items, managers, failedMonths, generatedAt: new Date().toISOString() });
  } catch (e) {
    return NextResponse.json({ error: `Couldn't load statuses: ${errorMessage(e)}` }, { status: 500 });
  }
}

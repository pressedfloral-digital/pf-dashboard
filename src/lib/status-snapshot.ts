import { pfGet, fmtDate } from '@/lib/pf-api';
import { supabase } from '@/lib/supabase';

interface WeeklyReportItem {
  orderNumber?:        string | number | null;
  shopifyOrderNumber?: string | number | null;
  variantTitle?:       string | null;
  status:              string;
  location?:           string | null;
  orderDateUpdated?:   string | null;
  uuid?:               string | null;
}

function isWeeklyReportItem(value: unknown): value is WeeklyReportItem {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;

  const { orderNumber, shopifyOrderNumber, variantTitle, status, location, orderDateUpdated, uuid } =
    value as Record<string, unknown>;
  // Skipping even one unidentifiable row could mark its saved history as stale.
  const number = orderNumber ?? shopifyOrderNumber;
  if (typeof status !== 'string' || !status.trim() || !String(number ?? '').trim()) return false;
  return [orderNumber, shopifyOrderNumber].every(num => num == null || typeof num === 'string' || typeof num === 'number')
    && [variantTitle, location, uuid].every(field => field == null || typeof field === 'string')
    && (orderDateUpdated == null || (typeof orderDateUpdated === 'string' && Number.isFinite(Date.parse(orderDateUpdated))));
}

export async function runStatusSnapshot(): Promise<{
  scanned: number; inserted: number; deleted: number; error?: string;
}> {
  const paths: string[] = [];
  const today = new Date();
  for (let m = 0; m < 12; m++) {
    const firstOfMonth = new Date(today.getFullYear(), today.getMonth() - m, 1);
    const lastOfMonth  = m === 0 ? today : new Date(today.getFullYear(), today.getMonth() - m + 1, 0);
    paths.push(`/OrderProducts/WeeklyReport?startDate=${fmtDate(firstOfMonth)}&endDate=${fmtDate(lastOfMonth)}&pageSize=1000`);
  }

  const seen           = new Set<string>();
  const liveKeys       = new Set<string>();
  const variantCounter = new Map<string, number>();
  const now            = new Date().toISOString();

  const records: {
    order_product_key: string; order_num: string; variant_title: string | null;
    status: string; location: string; entered_at: string; staff_name: string | null;
  }[] = [];

  // Reconcile saved history only after every monthly report has been read successfully.
  const incomplete = { scanned: 0, inserted: 0, deleted: 0, error: 'Status snapshot could not load a complete monthly report.' };
  for (const path of paths) {
    try {
      const items = await pfGet<unknown>(path);
      if (!Array.isArray(items) || !items.every(isWeeklyReportItem)) return incomplete;

      items.forEach(item => {
        const num = String(item.orderNumber ?? item.shopifyOrderNumber);

        // Build a unique key per order product.
        // If UUID is available, use it (handles identical variants correctly).
        // Otherwise use variant+counter so duplicate variants each get their own row.
        let opKey: string;
        if (item.uuid) {
          opKey = `${num}|${item.uuid}`;
        } else {
          const cKey = `${num}|${item.variantTitle ?? ''}|${item.status}`;
          const cnt  = variantCounter.get(cKey) ?? 0;
          variantCounter.set(cKey, cnt + 1);
          opKey = cnt === 0
            ? `${num}|${item.variantTitle ?? ''}`
            : `${num}|${item.variantTitle ?? ''}|${cnt}`;
        }

        const key = `${opKey}|||${item.status}`;
        if (seen.has(key)) return;
        seen.add(key);
        liveKeys.add(key);

        records.push({
          order_product_key: opKey,
          order_num:         num,
          variant_title:     item.variantTitle ?? null,
          status:            item.status,
          location:          item.location ?? '',
          entered_at:        item.orderDateUpdated ?? now,
          staff_name:        null,
        });
      });
    } catch {
      return incomplete;
    }
  }

  if (!records.length) return { scanned: 0, inserted: 0, deleted: 0 };

  // Delete stale rows
  let deleted = 0;
  try {
    const { data: existingRows } = await supabase
      .from('order_status_history')
      .select('id, order_product_key, status');
    if (existingRows?.length) {
      const staleIds = existingRows
        .filter(r => !liveKeys.has(`${r.order_product_key}|||${r.status}`))
        .map(r => r.id);
      if (staleIds.length > 0) {
        const BATCH = 500;
        for (let i = 0; i < staleIds.length; i += BATCH) {
          await supabase.from('order_status_history').delete().in('id', staleIds.slice(i, i + BATCH));
        }
        deleted = staleIds.length;
      }
    }
  } catch { /* non-fatal */ }

  // Upsert new rows (preserve existing entered_at)
  const { error: upsertError } = await supabase
    .from('order_status_history')
    .upsert(records, { onConflict: 'order_product_key,status', ignoreDuplicates: true });

  if (upsertError) return { scanned: records.length, inserted: 0, deleted, error: upsertError.message };

  // Update location on existing blank rows
  const locationUpdates = records.filter(r => r.location !== '').map(r => ({
    order_product_key: r.order_product_key,
    status:            r.status,
    location:          r.location,
    staff_name:        r.staff_name,
  }));
  if (locationUpdates.length) {
    await supabase.from('order_status_history')
      .upsert(locationUpdates, { onConflict: 'order_product_key,status', ignoreDuplicates: false });
  }

  return { scanned: records.length, inserted: records.length, deleted };
}

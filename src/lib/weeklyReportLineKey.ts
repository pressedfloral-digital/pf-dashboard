/**
 * Keys for WeeklyReport rows, one per order product.
 *
 * WeeklyReport returns one row per order product (orderProductUuid), so two
 * identical lines on an order (two of the same frame in the same status) are
 * two rows and both count. The key is the same one status-snapshot.ts stores
 * in order_status_history.order_product_key: `${orderNumber}|${variantTitle}`,
 * with `|1`, `|2`… appended for the 2nd, 3rd… identical line in the same
 * status. A row whose orderProductUuid was already seen gets null.
 */
export interface WeeklyReportLine {
  orderProductUuid?: string;
  variantTitle?:     string | null;
  status?:           string;
}

/** A keyer for one pass over the report (all months together). */
export function weeklyReportLineKeyer(): (orderNumber: string, item: WeeklyReportLine) => string | null {
  const seen = new Set<string>();
  const counter = new Map<string, number>();
  return (orderNumber, item) => {
    if (item.orderProductUuid) {
      if (seen.has(item.orderProductUuid)) return null;
      seen.add(item.orderProductUuid);
    }
    const base = `${orderNumber}|${item.variantTitle ?? ''}`;
    const cKey = `${base}|${item.status ?? ''}`;
    const cnt = counter.get(cKey) ?? 0;
    counter.set(cKey, cnt + 1);
    return cnt === 0 ? base : `${base}|${cnt}`;
  };
}

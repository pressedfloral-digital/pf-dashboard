// Decides how a Historicals edit (POST /api/actuals, type 'team') labels a
// team_member_week_actuals row. orders_source='manual' means a person entered
// the order count, and the production sync
// (src/app/api/cron/sync-production-actuals) never overwrites it. 'auto' means
// the sync owns the count. The sync never touches actual_hours either way.

/** Departments whose order counts the production sync fills in. Resin
 *  follows the same rule as Design (its sync lands in PR #174); until then
 *  nothing writes synced_orders for Resin, so it is never admin-locked. */
const SYNCED_DEPARTMENTS = new Set(['preservation', 'design', 'fulfillment', 'resin']);

export interface ExistingActualsRow {
  actual_orders: number | string | null;
  orders_source: string | null;
  synced_orders?: number | string | null;
}

export interface OrdersSourcePlan {
  /** The edit changes a count the sync wrote, and the caller isn't an admin. */
  needsAdmin: boolean;
  ordersSource: 'auto' | 'manual';
}

export function planOrdersSource(args: {
  existing: ExistingActualsRow | null | undefined;
  department: string;
  actualOrders: number;
  /** The person typed in the orders cell (even if the number didn't change). */
  ordersEdited: boolean;
  isAdmin: boolean;
}): OrdersSourcePlan {
  const { existing, department, actualOrders, ordersEdited, isAdmin } = args;
  const ordersChanged = Number(existing?.actual_orders ?? 0) !== Number(actualOrders);
  // Only a count the sync actually wrote is protected. A row merely labelled
  // 'auto' (e.g. created by an hours-only edit before any sync ran) has no
  // synced count to protect.
  const syncOwned = existing?.orders_source === 'auto' && existing.synced_orders != null;

  if (syncOwned && ordersChanged && !isAdmin) return { needsAdmin: true, ordersSource: 'auto' };

  if (ordersChanged || (ordersEdited && (!syncOwned || isAdmin))) {
    return { needsAdmin: false, ordersSource: 'manual' };
  }
  if (existing?.orders_source === 'manual' || existing?.orders_source === 'auto') {
    return { needsAdmin: false, ordersSource: existing.orders_source };
  }
  // A new row from an hours-only edit: leave the count to the sync where
  // there is one, so entering hours early never freezes orders at 0.
  return {
    needsAdmin: false,
    ordersSource: SYNCED_DEPARTMENTS.has(department.toLowerCase()) ? 'auto' : 'manual',
  };
}

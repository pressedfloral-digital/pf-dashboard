// How far back Historicals can be edited: typed hours and orders
// (/api/actuals) and order-number adjustments to a synced count
// (/api/order-adjustments). One window for both, so a week's orders and
// hours lock together. Admins are exempt from the adjustment window only;
// /api/actuals holds everyone to its window.
//
// No server imports here — HistoricalsSection uses it client-side.

/** Days after a week's Monday that it stays editable. */
export const HISTORICALS_EDIT_WINDOW_DAYS = 31;

/** Resin's hours and typed counts stay editable longer: its queue-based
 *  turnaround means actuals often get entered further after the fact. */
export const RESIN_EDIT_WINDOW_DAYS = 62;

/** The edit window for a department's hours and typed counts. */
export function editWindowDaysFor(department: string | undefined): number {
  return department?.toLowerCase() === 'resin' ? RESIN_EDIT_WINDOW_DAYS : HISTORICALS_EDIT_WINDOW_DAYS;
}

/** True if the week starting on `weekOf` (YYYY-MM-DD Monday) is still inside
 *  a `windowDays` edit window at `now` (ms since epoch). */
export function isWithinEditWindow(
  weekOf: string,
  now: number = Date.now(),
  windowDays: number = HISTORICALS_EDIT_WINDOW_DAYS,
): boolean {
  const daysAgo = (now - new Date(`${weekOf}T12:00:00`).getTime()) / 86_400_000;
  return daysAgo <= windowDays;
}

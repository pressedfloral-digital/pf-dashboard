// How far back Historicals can be edited: typed hours and orders
// (/api/actuals) and order-number adjustments to a synced count
// (/api/order-adjustments). One window for both, so a manager who can fix a
// week's orders can also fix its hours. Admins are exempt from the adjustment
// window only; /api/actuals holds everyone to this window.
//
// No server imports here — HistoricalsSection uses it client-side.

/** Days after a week's Monday that it stays editable (about two months). */
export const HISTORICALS_EDIT_WINDOW_DAYS = 62;

/** True if the week starting on `weekOf` (YYYY-MM-DD Monday) is still inside
 *  the edit window at `now` (ms since epoch). */
export function isWithinEditWindow(weekOf: string, now: number = Date.now()): boolean {
  const daysAgo = (now - new Date(`${weekOf}T12:00:00`).getTime()) / 86_400_000;
  return daysAgo <= HISTORICALS_EDIT_WINDOW_DAYS;
}

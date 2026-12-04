// When a Historicals week stops being editable by managers and GMs. Admins are
// never locked out — callers check the role first.
//
// Shared by /api/actuals, /api/order-adjustments and HistoricalsSection so the
// page and the server always agree. No server imports here.

/** Managers can edit a month through this day of the following month. */
export const LAST_EDIT_DAY = 7;
// Resin's queue-based turnaround means its actuals often get entered further
// after the fact, so it keeps its own rolling window.
const RESIN_EDIT_WINDOW_DAYS = 62;

export const HISTORICALS_LOCKED_MESSAGE = 'This month is locked — ask an admin to change it';

// Both locations lock at midnight Mountain time, wherever the code is running.
const mountainDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit',
});

/**
 * Whether `weekOf` (a Monday, YYYY-MM-DD) is locked for non-admins. A week
 * belongs to the month its Monday falls in, as in the Historicals table.
 */
export function isHistoricalsWeekLocked(weekOf: string, department?: string, now: Date = new Date()): boolean {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(weekOf);
  if (!match) return true;
  if (department?.toLowerCase() === 'resin') {
    return (now.getTime() - new Date(`${weekOf}T12:00:00`).getTime()) / 86_400_000 > RESIN_EDIT_WINDOW_DAYS;
  }
  // match[2] is 1-based and Date.UTC's month is 0-based, so this is next month.
  const lastEditDate = new Date(Date.UTC(Number(match[1]), Number(match[2]), LAST_EDIT_DAY)).toISOString().slice(0, 10);
  return mountainDate.format(now) > lastEditDate;
}

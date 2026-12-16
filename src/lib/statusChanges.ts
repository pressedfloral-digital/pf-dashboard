import { pfGet } from '@/lib/pf-api';
import { supabase } from '@/lib/supabase';
import { retryDropped } from '@/lib/retryDropped';
import { STATUS_LOG_START, type LatestChange, type StatusLog, type UsualTime } from '@/lib/statusOwnership';

// When each order product entered its status. The PF API logs every status
// change and serves them oldest first from /OrderProducts/Changes; each page
// is slow, so /api/cron/sync-status-changes copies them into
// pf_status_changes and the Preview tab reads them from there.

const CURSOR_NAME = 'status_changes';
const PAGE_SIZE = 1000;

// Each run re-reads the last few minutes, in case a change was saved to the
// PF database just after one with a later timestamp had been read.
const OVERLAP_MS = 5 * 60_000;

// "Usual" time in a status covers projects that left it in this many days.
const USUAL_WINDOW_DAYS = 90;

interface ChangeRow {
  historyUuid:        string;
  orderProductUuid:   string;
  status:             string;
  location:           string | null;
  effectiveAt:        string;
  enteredAt:          string;
  isStatusTransition: boolean;
}

interface ChangesPage {
  changes:         ChangeRow[];
  nextCursor:      string;
  nextHistoryUuid: string | null;
  done:            boolean;
}

/**
 * Reads the Changes feed forward from the saved cursor until it's caught up
 * or `budgetMs` runs out. The first copy takes several runs; each one picks
 * up where the last stopped.
 */
export async function syncStatusChanges(budgetMs: number): Promise<{ cursor: string; pages: number; saved: number; done: boolean }> {
  const startedAt = Date.now();
  const { data: row, error } = await supabase.from('pf_sync_cursors').select('cursor_at').eq('name', CURSOR_NAME).maybeSingle();
  if (error) throw error;
  let cursor = row
    ? new Date(new Date(row.cursor_at).getTime() - OVERLAP_MS).toISOString()
    : STATUS_LOG_START;
  let afterUuid: string | null = null;
  let pages = 0, saved = 0, done = false;

  while (!done && Date.now() - startedAt < budgetMs) {
    const after: string = afterUuid ? `&afterUuid=${afterUuid}` : '';
    const requestedAt = new Date().toISOString();
    const page: ChangesPage = await pfGet<ChangesPage>(
      `/OrderProducts/Changes?since=${encodeURIComponent(cursor)}&pageSize=${PAGE_SIZE}${after}`, { fresh: true });
    pages++;
    // Rows that only change who's assigned aren't status changes.
    const rows = page.changes.filter(c => c.isStatusTransition).map(c => ({
      history_uuid:       c.historyUuid,
      order_product_uuid: c.orderProductUuid,
      status:             c.status,
      location:           c.location,
      entered_at:         c.effectiveAt,
      recorded_at:        c.enteredAt,
    }));
    if (rows.length) {
      await retryDropped(async () => {
        const { error } = await supabase.from('pf_status_changes').upsert(rows, { onConflict: 'history_uuid' });
        if (error) throw error;
      });
      saved += rows.length;
    }
    done = page.done;
    if (!done && page.nextCursor === cursor && page.nextHistoryUuid === afterUuid) {
      throw new Error(`Status change feed stopped advancing at ${cursor}`);
    }
    // Once caught up, the copy is current as of this request even if the last
    // change was hours ago (overnight, weekends).
    cursor = done && page.nextCursor < requestedAt ? requestedAt : page.nextCursor;
    afterUuid = page.nextHistoryUuid;
    const reached = cursor;
    await retryDropped(async () => {
      const { error } = await supabase.from('pf_sync_cursors')
        .upsert({ name: CURSOR_NAME, cursor_at: reached, updated_at: new Date().toISOString() }, { onConflict: 'name' });
      if (error) throw error;
    });
  }
  return { cursor, pages, saved, done };
}

// Runs are 30 minutes apart; further behind than this and the copy is still
// being filled (or the cron is failing), so missing entries prove nothing.
const CAUGHT_UP_WITHIN_MS = 2 * 60 * 60_000;

/** How far the copy has got, and the newest status change for each product. */
export async function loadStatusLog(orderProductUuids: string[]): Promise<StatusLog> {
  // Read the cursor first: the changes are then at least as new as it says.
  const { data: row, error } = await supabase.from('pf_sync_cursors').select('cursor_at').eq('name', CURSOR_NAME).maybeSingle();
  if (error) throw error;
  const syncedThrough = row ? new Date(row.cursor_at).toISOString() : null;
  const caughtUp = !!syncedThrough && Date.now() - new Date(syncedThrough).getTime() < CAUGHT_UP_WITHIN_MS;

  const { data, error: latestError } = await supabase.rpc('pf_latest_status_changes', { product_uuids: orderProductUuids });
  if (latestError) throw latestError;
  return { syncedThrough, caughtUp, latest: (data ?? {}) as Record<string, LatestChange> };
}

/** Median days in each status, over projects that left it recently. */
export async function loadUsualTimes(): Promise<UsualTime[]> {
  const leftSince = new Date(Date.now() - USUAL_WINDOW_DAYS * 86_400_000).toISOString();
  const { data, error } = await supabase.rpc('pf_usual_status_days', { left_since: leftSince });
  if (error) throw error;
  return ((data ?? []) as { status: string; location: string | null; median_days: number; stays: number }[])
    .map(r => ({ status: r.status, location: r.location, medianDays: r.median_days, stays: r.stays }));
}

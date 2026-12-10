import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { supabase } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { isoMonday, getWeekMondays } from '@/lib/weekDates';
import { isNonProductionStaff } from '@/lib/nonProductionStaff';
import { projectDept, buildManagerHomeDept, type DesignRosterEntry, type HoursMap, type DailyHoursMap } from '@/lib/scheduleProjection';
import {
  DESIGN_QUEUE_STATUSES, PRESERVATION_STATUSES, DESIGNED_STATUSES, PRESERVATION_WEEKS,
  parseVariant, mondayOf, addWeeks, scheduleLines, matchMaterials, type QueueLine,
} from '@/lib/designInventory';
import { loadKatana } from '@/lib/katana';
import { buildOrderPlan, ORDER_EDITS_KEY, type OrderPlan, type OrderEdits } from '@/lib/katanaPlan';
import { MAX_LEAD_WEEKS } from '@/lib/supplierLeadTimes';
import { resolveOrderUuids } from '@/lib/orderUuids';
import { loadPipelineLines, PIPELINE_STATUSES } from '@/lib/designPipeline';
import { readSavedAddOns, fetchAddOns, ADDONS_REFRESH_HOURS, type SavedAddOns } from '@/lib/orderAddOns';
import { saveSnapshot, loadSnapshot } from '@/lib/inventorySnapshots';

export const maxDuration = 300;

// Orders whose add-ons have never been saved are fetched live, 8 at a time,
// starting no new request after this long into the request; any left over
// show as couldn't-load until the refresh cron reaches them.
const LIVE_ADDON_BUDGET_MS = 150_000;
const LIVE_ADDON_CONCURRENCY = 8;

// With no `through`, the schedule runs until every known order line has a
// week, but never past this many weeks out (in case capacity stays at zero).
const MAX_HORIZON_WEEKS = 104;

// ── GET /api/design-inventory?location=Utah&through=2026-12-31 ───────────────
// Every order line Design is scheduled to work on each week from this week
// through `through` (default: as far out as there are known orders to
// schedule — at least Dec 31 of this year or the longest supplier lead time
// from now, at most MAX_HORIZON_WEEKS), filled oldest-intake-first
// against the saved Design schedule's capacity.
//
// With &saved=1, returns the last successful build for the location instead
// (404 if there isn't one), with current hand edits.
export async function GET(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const startedAt = Date.now();

  const location = req.nextUrl.searchParams.get('location') === 'Georgia' ? 'Georgia' : 'Utah';

  if (req.nextUrl.searchParams.get('saved') === '1') {
    const snapshot = await loadSnapshot<Record<string, unknown>>(location);
    if (!snapshot) return NextResponse.json({ error: 'No saved copy yet' }, { status: 404 });
    const { data: editsRow } = await supabase
      .from('schedule_settings').select('value').eq('location', location).eq('key', ORDER_EDITS_KEY).maybeSingle();
    return NextResponse.json({ ...snapshot, orderEdits: (editsRow?.value ?? {}) as OrderEdits, savedCopy: true });
  }
  const thisWeek = isoMonday(0);
  const leadHorizon = addWeeks(thisWeek, MAX_LEAD_WEEKS);
  const yearEnd = `${thisWeek.slice(0, 4)}-12-31`;
  const throughParam = req.nextUrl.searchParams.get('through');
  // Weeks through here always show; later ones only while orders remain.
  const minThrough = leadHorizon > yearEnd ? leadHorizon : yearEnd;
  const through  = throughParam ?? addWeeks(thisWeek, MAX_HORIZON_WEEKS);

  try {
    // ── 1. Order lines in Preservation or Design ───────────────────────────
    // Katana recipes + stock load alongside; a Katana failure only drops the
    // order list, not the schedule.
    const katanaPromise = loadKatana(location);
    katanaPromise.catch(() => {}); // awaited in step 5
    const pipeline = await loadPipelineLines();
    // A missing month silently drops its orders from the schedule and the
    // order list, so fail instead of showing a confident partial answer.
    if (pipeline.failedMonths > 0) {
      return NextResponse.json({
        error: `the production app didn't return ${pipeline.failedMonths} of ${pipeline.totalMonths} months of orders, so the schedule would be incomplete. Try again in a minute.`,
      }, { status: 503 });
    }
    // Lines with no location in the PF app belong to neither location's
    // schedule or stock; they're listed (on both) so someone can set it.
    const missingLocationLines = pipeline.lines
      .filter(({ item }) => !item.location)
      .map(({ num, item }) => ({ orderNumber: num, product: item.productTitle ?? '', variant: item.variantTitle ?? '', status: item.status ?? '' }))
      .sort((a, b) => a.orderNumber.localeCompare(b.orderNumber, undefined, { numeric: true }));
    const here = pipeline.lines.filter(({ item }) => item.location === location);
    // Already designed, not shipped: their materials come out of stock
    // instead of being scheduled.
    const raw = here.filter(({ item }) => !DESIGNED_STATUSES.has(item.status ?? ''));
    const designedRaw = here.filter(({ item }) => DESIGNED_STATUSES.has(item.status ?? ''));

    // ── 2. Bouquet-received dates (intake week) ────────────────────────────
    // A 2nd identical line's history may be under the plain key (it reached
    // Bouquet Received alone), so look up both and prefer the exact one.
    const receivedAt: Record<string, string> = {};
    const keys = [...new Set(raw.flatMap(r => [r.key, r.baseKey]))];
    for (let i = 0; i < keys.length; i += 200) {
      const { data, error } = await supabase
        .from('order_status_history')
        .select('order_product_key, entered_at')
        .eq('status', 'bouquetReceived')
        .in('order_product_key', keys.slice(i, i + 200));
      if (error) throw error;
      (data ?? []).forEach(r => {
        const d = r.entered_at?.slice(0, 10);
        if (d && (!receivedAt[r.order_product_key] || d < receivedAt[r.order_product_key])) receivedAt[r.order_product_key] = d;
      });
    }

    const lines: QueueLine[] = raw.map(({ key, baseKey, item, num }) => {
      const received = receivedAt[key] ?? receivedAt[baseKey];
      const intakeDate = received ?? item.eventDate?.slice(0, 10) ?? item.originalOrderDate?.slice(0, 10) ?? thisWeek;
      const status = item.status ?? '';
      return {
        orderNumber:  num,
        customer:     item.orderName ?? '',
        product:      item.productTitle ?? '',
        variant:      item.variantTitle ?? '',
        ...parseVariant(item.variantTitle),
        status,
        intakeDate,
        intakeSource: received ? 'bouquetReceived' : 'eventDate',
        designableWeek: DESIGN_QUEUE_STATUSES.has(status) ? thisWeek : addWeeks(mondayOf(intakeDate), PRESERVATION_WEEKS),
      };
    });

    const designedLines: QueueLine[] = designedRaw.map(({ item, num }) => ({
      orderNumber:  num,
      customer:     item.orderName ?? '',
      product:      item.productTitle ?? '',
      variant:      item.variantTitle ?? '',
      ...parseVariant(item.variantTitle),
      status:       item.status ?? '',
      intakeDate:   item.eventDate?.slice(0, 10) ?? item.originalOrderDate?.slice(0, 10) ?? thisWeek,
      intakeSource: 'eventDate',
      designableWeek: thisWeek,
    }));

    // ── 3. Design capacity per week (same projection as /api/kpis) ─────────
    const [{ data: settingsData, error: settingsError }, { data: managerEmpRows }, actualRows] = await Promise.all([
      supabase.from('schedule_settings').select('location,key,value'),
      supabase.from('rippling_employees').select('full_name,location,department,title').eq('active', true),
      fetchAllRows<{ member_name: string; actual_orders: number | null }>((from, to) =>
        supabase
          .from('team_member_week_actuals')
          .select('member_name, actual_orders')
          .eq('location', location)
          .eq('department', 'design')
          .eq('week_of', thisWeek)
          .range(from, to)
      ),
    ]);
    if (settingsError) throw settingsError;
    const settings = settingsData ?? [];
    const get = (key: string) => settings.find(r => r.location === location && r.key === key)?.value ?? {};
    const paidHolidays = (settings.find(r => r.location === 'Global' && r.key === 'paidHolidays')?.value as string[]) ?? [];
    const designRoster = Object.fromEntries(
      Object.entries(get('designRoster') as Record<string, DesignRosterEntry>).filter(([, m]) => !isNonProductionStaff(m.name))
    );
    const managerHomeDept = buildManagerHomeDept(managerEmpRows ?? []);

    const weekOfs = getWeekMondays(thisWeek, through);
    // This week is partly done — whatever Design already logged has left
    // Ready to Frame, so only the rest of the week's capacity is still open.
    const designedThisWeek = actualRows
      .filter(r => !isNonProductionStaff(r.member_name))
      .reduce((s, r) => s + (r.actual_orders ?? 0), 0);
    const allCapacityWeeks = weekOfs.map(weekOf => {
      const scheduled = projectDept(
        designRoster, get('designHours') as HoursMap, get('designDailyHours') as DailyHoursMap,
        [weekOf], location, 'Design', new Set(paidHolidays), 'estimate', get('mgrTotalHours') as HoursMap, managerHomeDept,
      ).production;
      return { weekOf, scheduled, capacity: weekOf === thisWeek ? Math.max(0, scheduled - designedThisWeek) : scheduled };
    });

    const scheduled = scheduleLines(lines, allCapacityWeeks);
    const { unscheduled } = scheduled;
    // Drop the empty weeks after the last order is placed (past minThrough).
    let keep = scheduled.weeks.length;
    if (!throughParam) {
      while (keep > 0 && scheduled.weeks[keep - 1].lines.length === 0 && scheduled.weeks[keep - 1].weekOf > minThrough) keep--;
    }
    const weeks = scheduled.weeks.slice(0, keep);
    const capacityWeeks = allCapacityWeeks.slice(0, keep);

    // ── 4. Backing & glass for every scheduled and designed order ──────────
    const scheduledNums = [...new Set(weeks.flatMap(w => w.lines.map(l => l.orderNumber)))];
    const designedNums = [...new Set(designedLines.map(l => l.orderNumber))];
    // Scheduled orders first, so they get the live-fetch budget first.
    const allNums = [...new Set([...scheduledNums, ...designedNums])];
    // WeeklyReport has order numbers but not the order UUIDs /Orders/{uuid}
    // (the only endpoint returning backing/glass add-ons) needs.
    const orderUuids = await resolveOrderUuids(allNums, PIPELINE_STATUSES);
    // Saved add-ons (kept current by /api/cron/refresh-order-addons); orders
    // never saved are fetched now, within the time budget.
    const { saved, tableOk } = await readSavedAddOns(allNums);
    const neverSaved = allNums.filter(n => !saved[n] && orderUuids[n]);
    const live = await fetchAddOns(neverSaved.map(num => ({ num, uuid: orderUuids[num] })), {
      concurrency: LIVE_ADDON_CONCURRENCY, deadline: startedAt + LIVE_ADDON_BUDGET_MS, save: tableOk,
    });
    const addOnsByOrder: Record<string, SavedAddOns> = { ...saved, ...live.fetched };

    // One set across both, so an order with a designed frame and a scheduled
    // one never pairs both with the same backing or glass. Designed lines
    // pick first: their add-ons are already built in.
    // Within each group, sized lines pick first, so a line with no size (which
    // matches an add-on of any size) can't take a sized frame's add-on.
    const sizedFirst = (ls: QueueLine[]) => [...ls.filter(l => l.size), ...ls.filter(l => !l.size)];
    const usedAddOns = new Set<string>();
    for (const line of sizedFirst(designedLines)) {
      line.materials = matchMaterials(line, addOnsByOrder[line.orderNumber]?.addOns ?? null, usedAddOns);
    }
    let unknownLines = 0;
    for (const line of sizedFirst(weeks.flatMap(w => w.lines))) {
      line.materials = matchMaterials(line, addOnsByOrder[line.orderNumber]?.addOns ?? null, usedAddOns);
      if (line.materials.addOnsUnknown) unknownLines++;
    }
    const fetchedTimes = scheduledNums.map(n => addOnsByOrder[n]?.fetchedAt).filter((t): t is string => !!t).sort();

    // ── 5. What to order: recipes × schedule vs Katana stock ───────────────
    let orderPlan: OrderPlan | null = null;
    let katanaError: string | null = null;
    try {
      orderPlan = buildOrderPlan(await katanaPromise, location, weeks, thisWeek, designedLines);
    } catch (e) {
      katanaError = String(e);
    }

    const payload = {
      location,
      orderPlan,
      katanaError,
      // Hand edits are applied in the browser on top of orderPlan, so they can
      // change without rebuilding the schedule.
      orderEdits: (get(ORDER_EDITS_KEY) ?? {}) as OrderEdits,
      generatedAt: new Date().toISOString(),
      designedThisWeek,
      weeks: weeks.map((w, i) => ({ ...w, scheduled: Math.round(capacityWeeks[i].scheduled) })),
      unscheduledCount: unscheduled.length,
      // Already designed, not shipped — subtracted from Katana stock.
      designedLines,
      through: weeks[weeks.length - 1]?.weekOf ?? thisWeek,
      totals: {
        lines: lines.length,
        inDesignQueue: lines.filter(l => DESIGN_QUEUE_STATUSES.has(l.status)).length,
        inPreservation: lines.filter(l => PRESERVATION_STATUSES.has(l.status)).length,
        intakeFromEventDate: lines.filter(l => l.intakeSource === 'eventDate').length,
        missingLocation: missingLocationLines.length,
      },
      missingLocationLines,
      addOns: {
        orders:        scheduledNums.length,
        unknownOrders: scheduledNums.filter(n => !addOnsByOrder[n]).length,
        unknownLines,
        oldestFetchedAt: fetchedTimes[0] ?? null,
        newestFetchedAt: fetchedTimes[fetchedTimes.length - 1] ?? null,
        refreshHours:  ADDONS_REFRESH_HOURS,
      },
    };
    // A build without Katana isn't a successful one: keep the last saved copy
    // (which has the order list) rather than replace it.
    if (orderPlan) await saveSnapshot(location, payload);
    return NextResponse.json(payload);
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

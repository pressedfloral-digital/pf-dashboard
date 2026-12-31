/**
 * Direct Pressed Floral assignment counts using the same attribution and
 * UTC calendar as Support Assistant, excluding non-production products.
 *
 * Preservation and Fulfillment count the order products a user currently holds,
 * by that department's assignment timestamp, so reassigning moves them. Design
 * counts finished work: a frame belongs to whoever first completed it, on that
 * date, and reassigning it later does not move the credit.
 */
import { pfGet, pfPost } from '@/lib/pf-api';
import { assignmentDates, createSingleFlight, sumCounts, validateBatch, zeroCounts, type BatchResponse, type Counts } from '@/lib/assignment-batch';
import { bloomStockKeyFromTitle, type BloomStockDesignRow } from '@/lib/bloomStock';

export type AssignmentDepartment = 'preservation' | 'design' | 'fulfillment';
/** Departments the weekly Historicals sync writes: the three stages plus Resin. */
export type ActualsCountKey = keyof AssignmentCounts;

const ASSIGNMENT_DEPARTMENTS: AssignmentDepartment[] = ['preservation', 'design', 'fulfillment'];

// Resin jewelry has its own workflow in the production app (workflow profiles
// resinNoBlooms / resinSendMyOwn / resinRecreation) and counts only in Resin —
// never Preservation, Design or Fulfillment. The API's counts include it, so
// the dashboard takes it back out (see resinCreditsByAccountDay), and the
// per-person lists drop its rows.
const RESIN_PROFILE_ORDINALS = new Set(['2', '3', '4']);

export function isResinWorkflow(workflowProfile: string | number | null | undefined): boolean {
  const value = String(workflowProfile ?? '').trim();
  return value.toLowerCase().startsWith('resin') || RESIN_PROFILE_ORDINALS.has(value);
}

// Products the PF API's batch counts leave out for every department, even
// though staff are assigned to them. Matched on the product title,
// case-insensitively, to mirror that filter. Preservation and Design leave them
// out of Historicals, ratios and CPO too; Fulfillment's weekly actuals add them
// back (see computeWeeklyActualCounts).
const EXCLUDED_PRODUCT_TITLES = ['bloom arrangement recreation'];

export function isExcludedFromCounts(productTitle: string | null | undefined): boolean {
  const title = productTitle?.trim().toLowerCase() ?? '';
  return EXCLUDED_PRODUCT_TITLES.some(t => title.includes(t));
}

export interface AssignmentCounts {
  preservation: number;
  design: number;
  fulfillment: number;
  /** Resin pieces the person made (held the design stage of), by that stage's date. */
  resin: number;
}

export interface AssignmentCountRow {
  staff: string;
  userUuid: string;
  counts: AssignmentCounts;
}

interface BaseUserDTO {
  uuid?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}

interface UserPage {
  items?: BaseUserDTO[] | null;
}

interface AssignableStaff {
  uuid: string;
  name: string;
}

// The production app keeps the name that was on the user's account when it
// was created. The schedule roster follows current Rippling names. Keep this
// bridge aligned with production-counts.ts until employee identity moves to a
// shared external-id table.
const STAFF_NAME_ALIASES: Record<string, string> = {
  'Kathryn Hill': 'Kathryn Sonntag',
  'Chloe Leonard': 'Chloe Jensen',
  'Izabella De Prima': 'Bella Potter',
  // Bella DePrima is now Bella Potter (renamed in Rippling ~2026-11-16).
  'Bella DePrima': 'Bella Potter',
  'Mia Legas': 'Mia Legas Boots',
  'Katelyn Wilson': 'Katelyn Hunger',
  'Laderica': 'Laderica Woods',
  'Kale': 'Kale Haug',
  'Lucy': 'Lucy Elcock',
  'Allie': 'Allie Seegrist',
  'Cydnei Gay': 'Cyd Gay',
  'Cyd G': 'Cyd Gay',
  'Emma Swenson': 'Emma Van Dyke',
};

export function canonicalAssignmentStaffName(name: string): string {
  return STAFF_NAME_ALIASES[name] ?? name;
}

export function normalizeAssignmentStaffName(name: string): string {
  return canonicalAssignmentStaffName(name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase();
}

let staffCache: { expiresAt: number; staff: AssignableStaff[] } | null = null;

/** Fetches the same Admin/Manager/Staff directory used by Support Assistant. */
const directoryFlight = createSingleFlight<AssignableStaff[]>(0, 1);
export function fetchAssignableStaff(): Promise<AssignableStaff[]> {
  return directoryFlight('directory', loadAssignableStaff);
}
async function loadAssignableStaff(): Promise<AssignableStaff[]> {
  if (staffCache && Date.now() < staffCache.expiresAt) return staffCache.staff;

  const pageSize = 50; // .NET validates this as the maximum page size.
  const users: BaseUserDTO[] = [];
  for (let pageNumber = 1; pageNumber <= 200; pageNumber++) {
    const page = await pfPost<UserPage>('/User/WithRole', {
      pageNumber,
      pageSize,
      roles: ['admin', 'manager', 'staff'],
    }, { timeoutMs: 25000, retry: false });
    if (!Array.isArray(page.items)) throw new Error('Incomplete staff directory.');
    const items = page.items;
    users.push(...items);
    if (items.length < pageSize) break;
    if (pageNumber === 200) throw new Error('Staff directory exceeds supported size.');
  }

  const byUuid = new Map<string, AssignableStaff>();
  users.forEach(user => {
    const uuid = user.uuid?.trim();
    const name = `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim();
    if (uuid && name) byUuid.set(uuid, { uuid, name: canonicalAssignmentStaffName(name) });
  });

  const staff = [...byUuid.values()].sort((a, b) => a.name.localeCompare(b.name));
  staffCache = { staff, expiresAt: Date.now() + 10 * 60 * 1000 };
  return staff;
}

function rangeBounds(start: string, end: string): { startDate: string; endDate: string } {
  return {
    // Support Assistant constructs these as server-local calendar boundaries;
    // both deployed Node services run in UTC, so use explicit UTC here.
    startDate: `${start}T00:00:00.000Z`,
    endDate: `${end}T23:59:59.999Z`,
  };
}

// Some people have more than one production-app account under the same name
// (e.g. a personal-email login alongside their work one), and orders can land
// on either. Every lookup resolves a name to all of its accounts and sums
// them — picking just one silently undercounts, or zeroes, that person.
interface StaffTarget {
  requestedName: string;
  accounts: AssignableStaff[];
}

function accountsByName(staff: AssignableStaff[]): Map<string, AssignableStaff[]> {
  const byName = new Map<string, AssignableStaff[]>();
  staff.forEach(person => {
    const key = normalizeAssignmentStaffName(person.name);
    if (key) byName.set(key, [...(byName.get(key) ?? []), person]);
  });
  return byName;
}

function resolveRequestedStaff(
  staff: AssignableStaff[],
  requestedNames?: string[],
): { targets: StaffTarget[]; unmatched: string[] } {
  const byName = accountsByName(staff);
  if (!requestedNames) {
    return {
      targets: [...byName.values()].map(accounts => ({ requestedName: accounts[0].name, accounts })),
      unmatched: [],
    };
  }

  const targets: StaffTarget[] = [];
  const unmatched: string[] = [];
  [...new Set(requestedNames.map(name => name.trim()).filter(Boolean))].forEach(requestedName => {
    const accounts = byName.get(normalizeAssignmentStaffName(requestedName));
    if (accounts) targets.push({ requestedName, accounts });
    else unmatched.push(requestedName);
  });
  return { targets, unmatched };
}

export interface DailyAssignmentCountRow {
  staff: string;
  userUuid: string;
  /** Preservation, Design and Fulfillment, with resin pieces already taken out. */
  days: Record<string, Counts>;
  /** Resin pieces credited to the person each day — see resinCreditsByAccountDay. */
  resinDays: Record<string, number>;
}

const batchFlight = createSingleFlight<BatchResponse>(5 * 60 * 1000);
const resinCreditFlight = createSingleFlight<Map<string, Counts>>(5 * 60 * 1000);

/** One request for every account, date and department. No legacy fan-out fallback. */
export async function computeDailyAssignmentCounts(
  start: string, end: string, requestedNames?: string[],
): Promise<{ rows: DailyAssignmentCountRow[]; unmatched: string[]; refreshedAt: string }> {
  const dates = assignmentDates(start, end);
  const { targets, unmatched } = resolveRequestedStaff(await fetchAssignableStaff(), requestedNames);
  const users = [...new Set(targets.flatMap(t => t.accounts.map(a => a.uuid.toLowerCase())))].sort();
  if (users.length > 200) throw new Error('Assignment reports are limited to 200 accounts.');
  if (!users.length) return { rows: [], unmatched, refreshedAt: new Date().toISOString() };
  const result = await batchFlight(JSON.stringify([start, end, users]), async () => {
    const response = await pfPost<BatchResponse>('/OrderProducts/ForUser/Counts/Batch', {
      start, end, userUuids: users,
    }, { timeoutMs: 25000, retry: false });
    validateBatch(response, users, dates);
    return response;
  });
  const counts = validateBatch(result, users, dates);
  const resin = await resinCreditFlight(JSON.stringify([start, end, users]), () => resinCreditsByAccountDay(users, dates, counts));
  const withoutResin = (key: string): Counts => {
    const count = counts.get(key)!;
    const credit = resin.get(key);
    if (!credit) return count;
    return {
      preservation: Math.max(0, count.preservation - credit.preservation),
      design:       Math.max(0, count.design - credit.design),
      fulfillment:  Math.max(0, count.fulfillment - credit.fulfillment),
    };
  };
  // Resin counts a piece once, for whoever made it: the design-stage credit
  // taken out of Design above. The same piece's preservation and packing
  // credits are only removed from those departments, never added here.
  const resinMade = (key: string) => resin.get(key)?.design ?? 0;
  const rows = targets.map(target => ({
    staff: target.requestedName,
    userUuid: target.accounts[0].uuid,
    days: Object.fromEntries(dates.map(date => [date, sumCounts(target.accounts.map(account =>
      withoutResin(`${account.uuid.toLowerCase()}/${date}`),
    ))])),
    resinDays: Object.fromEntries(dates.map(date => [date, target.accounts.reduce((sum, account) =>
      sum + resinMade(`${account.uuid.toLowerCase()}/${date}`), 0)])),
  }));
  return { rows, unmatched, refreshedAt: result.refreshedAt };
}

/** Historical weekly totals use exactly the same daily snapshot as the dashboard. */
export async function computeAssignmentCounts(start: string, end: string, requestedNames?: string[]) {
  const result = await computeDailyAssignmentCounts(start, end, requestedNames);
  return {
    rows: result.rows.map(row => ({
      staff: row.staff,
      userUuid: row.userUuid,
      counts: {
        ...sumCounts(Object.values(row.days)),
        resin: Object.values(row.resinDays).reduce((a, b) => a + b, 0),
      } satisfies AssignmentCounts,
    })),
    unmatched: result.unmatched,
  };
}

/**
 * The weekly totals written to Historicals: the batch counts, plus the excluded
 * products each person fulfilled, which the batch can't include. Only people
 * with a Fulfillment count that week are checked, to keep the list requests
 * bounded, so someone who fulfilled nothing but these products stays at zero.
 * Kept out of the live This Week counts, which refresh too often for this.
 */
export async function computeWeeklyActualCounts(start: string, end: string) {
  const result = await computeAssignmentCounts(start, end);
  const byName = new Map(result.rows.map(row => [row.staff, row]));
  const names = result.rows.filter(row => row.counts.fulfillment > 0).map(row => row.staff);
  const { targets } = resolveRequestedStaff(await fetchAssignableStaff(), names);
  for (const target of targets) {
    byName.get(target.requestedName)!.counts.fulfillment += await countFulfilledExcludedProducts(target.accounts, start, end);
  }
  return result;
}

export interface AssignedOrderProduct {
  uuid: string;
  orderName: string;
  productTitle: string | null;
  variantTitle: string | null;
  status: string | null;
  clientName: string | null;
  eventDate: string | null;
  /** Other stages this person also holds on the product — see deptOrderProducts. */
  otherStages: AssignmentDepartment[];
  /** A product that never counts — see isExcludedFromCounts. */
  excluded: boolean;
}

interface OrderProductSummaryDTO {
  uuid: string;
  shopifyOrderName?: string | null;
  shopifyOrderNumber?: string | null;
  productTitle?: string | null;
  variantTitle?: string | null;
  status?: string | number | null;
  clientFirstName?: string | null;
  clientLastName?: string | null;
  eventDate?: string | null;
  assignedToUserUuid?: string | null;
  preservationUserUuid?: string | null;
  fulfillmentUserUuid?: string | null;
  workflowProfile?: string | number | null;
}

interface OrderProductSummaryPage {
  items?: OrderProductSummaryDTO[] | null;
  totalPages?: number | null;
}

const DEPT_USER_FIELD: Record<AssignmentDepartment, keyof OrderProductSummaryDTO> = {
  preservation: 'preservationUserUuid',
  design: 'assignedToUserUuid',
  fulfillment: 'fulfillmentUserUuid',
};

interface ListedOrderProduct {
  account: AssignableStaff;
  row: OrderProductSummaryDTO;
}

interface DeptOrderProduct {
  row: OrderProductSummaryDTO;
  otherStages: AssignmentDepartment[];
}

// The /ForUser list has no ORDER BY, so its pages aren't stable: a week with
// more than one page (50 rows) comes back with some products repeated on
// page 2 and others never returned at all (one Oct 26 2026 Preservation week:
// five repeats, five missing, #57736 among them). Asking one day at a time
// keeps almost every request to a single page, and de-duplicating by uuid
// stops a repeat from showing twice when a day still runs past one page.
//
// designCredit lists the frames the person is credited with designing that day,
// by the same rule as the counts, whoever holds them now. Otherwise the list is
// what the person holds, across all three stages.
async function listOrderProductsForAccountDay(account: { uuid: string }, day: string, designCredit = false): Promise<OrderProductSummaryDTO[]> {
  const rows: OrderProductSummaryDTO[] = [];
  const pageSize = 50;
  for (let pageNumber = 1; pageNumber <= 40; pageNumber++) {
    const page = await pfPost<OrderProductSummaryPage>('/OrderProducts/ForUser', {
      userUuid: account.uuid,
      activeStatusesOnly: false,
      assignedThisWeek: false,
      ...rangeBounds(day, day),
      ...(designCredit ? { designCredit } : {}),
      pageNumber,
      pageSize,
    });
    const items = page.items ?? [];
    rows.push(...items);
    if (items.length < pageSize || (page.totalPages != null && pageNumber >= page.totalPages)) break;
  }
  return rows;
}

/** The order products behind a person's Design count for one day. */
async function listDesignCredits(accounts: AssignableStaff[], day: string): Promise<DeptOrderProduct[]> {
  const perAccount = await Promise.all(accounts.map(account => listOrderProductsForAccountDay(account, day, true)));
  return perAccount.flat()
    .filter(row => !isResinWorkflow(row.workflowProfile))
    .map(row => ({ row, otherStages: [] })); // the rule already dates Design alone
}

async function listTargetOrderProducts(
  accounts: AssignableStaff[],
  start: string,
  end: string,
): Promise<ListedOrderProduct[]> {
  const days = assignmentDates(start, end);
  const listed: ListedOrderProduct[] = [];
  for (const account of accounts) {
    const perDay = await Promise.all(days.map(day => listOrderProductsForAccountDay(account, day)));
    const seen = new Set<string>();
    for (const row of perDay.flat()) {
      const key = row.uuid?.toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      listed.push({ account, row });
    }
  }
  return listed;
}

// Keeps only rows where the person holds the requested department's role
// (the list spans all three roles).
function deptOrderProducts(listed: ListedOrderProduct[], department: AssignmentDepartment): DeptOrderProduct[] {
  const rows: DeptOrderProduct[] = [];
  for (const { account, row } of listed) {
    if (isResinWorkflow(row.workflowProfile)) continue;
    const mine = (d: AssignmentDepartment) =>
      String(row[DEPT_USER_FIELD[d]] ?? '').toLowerCase() === account.uuid.toLowerCase();
    if (!mine(department)) continue;
    // The API's date filter matches if ANY of the person's stage assignments
    // falls in range, while the counts endpoint checks only this stage's date
    // — and the list doesn't return per-stage dates. So when someone holds
    // more than one stage of a product, it may be here because of the other
    // stage (e.g. preserved last month, fulfilled today). Flag it rather than
    // guess.
    const otherStages = ASSIGNMENT_DEPARTMENTS.filter(d => d !== department && mine(d));
    rows.push({ row, otherStages });
  }
  return rows;
}

interface OrderProductHistoryEntry {
  status?: string | null;
  effectiveAt?: string | null;
  isStatusTransition?: boolean | null;
}

// The list can return a product because of a different stage the person holds
// (see deptOrderProducts). Design is credited at Frame Completed and Fulfillment
// at Ready To Package, so that history says which it was. A redone frame reaches
// Frame Completed more than once and Design's date is usually the first, so any
// entry in range counts. With no such entry, the list's answer stands.
async function stageCompletedInRange(uuid: string, stageStatus: RegExp, start: string, end: string): Promise<boolean> {
  const detail = await pfGet<{ history?: OrderProductHistoryEntry[] | null }>(`/OrderProducts/Details/${uuid}`);
  const days = (detail.history ?? [])
    .filter(h => h.isStatusTransition && stageStatus.test(h.status ?? '') && h.effectiveAt)
    .map(h => new Date(h.effectiveAt!).toISOString().slice(0, 10));
  return days.length === 0 || days.some(day => day >= start && day <= end);
}

async function countFulfilledExcludedProducts(accounts: AssignableStaff[], start: string, end: string): Promise<number> {
  let count = 0;
  for (const { row, otherStages } of deptOrderProducts(await listTargetOrderProducts(accounts, start, end), 'fulfillment')) {
    if (!isExcludedFromCounts(row.productTitle)) continue;
    if (otherStages.length > 0 && !await stageCompletedInRange(row.uuid, /ready.?to.?package/i, start, end)) continue;
    count++;
  }
  return count;
}

/**
 * Bloom Stock Products credited to each person in a date range — the same
 * attribution and UTC calendar as Design's count (designer on the order
 * product, by its design assignment date), narrowed to these products by
 * title. The counts endpoint can't filter by product, hence the list.
 */
export async function fetchBloomStockDesignRows(
  names: string[],
  start: string,
  end: string,
): Promise<{ rows: BloomStockDesignRow[]; resolved: string[]; unmatched: string[] }> {
  const { targets, unmatched } = resolveRequestedStaff(await fetchAssignableStaff(), names);
  const rows: BloomStockDesignRow[] = [];
  for (const target of targets) {
    for (const { row, otherStages } of deptOrderProducts(await listTargetOrderProducts(target.accounts, start, end), 'design')) {
      const productKey = bloomStockKeyFromTitle(row.productTitle);
      if (!productKey) continue;
      if (otherStages.length > 0 && !await stageCompletedInRange(row.uuid, /frame.?completed/i, start, end)) continue;
      rows.push({
        orderProductUuid: row.uuid,
        orderName: row.shopifyOrderName || `#${row.shopifyOrderNumber}`,
        productKey,
        member: target.requestedName,
      });
    }
  }
  return { rows, resolved: targets.map(t => t.requestedName), unmatched };
}

/**
 * The order products behind one person's assignment count for a date range —
 * the drill-down for Historicals' "synced" cells. Uses the list counterpart of
 * the /ForUser/Counts endpoint. Excluded products (isExcludedFromCounts) are
 * returned flagged so the drill-down can show them as not counted.
 */
export async function fetchAssignedOrderProducts(
  name: string,
  department: AssignmentDepartment,
  start: string,
  end: string,
): Promise<{ matched: boolean; items: AssignedOrderProduct[] }> {
  const { targets } = resolveRequestedStaff(await fetchAssignableStaff(), [name]);
  const accounts = targets[0]?.accounts ?? [];
  if (accounts.length === 0) return { matched: false, items: [] };

  // One request per day, then drop repeats. Over a whole week the list's
  // pages can overlap once someone has more than a page of products, so the
  // same product came back twice while others were skipped — the drill-down
  // disagreed with the count. A product can also match on two days (when it
  // holds more than one stage), so the first day it appears wins.
  const seen = new Set<string>();
  const rows: DeptOrderProduct[] = [];
  for (const day of assignmentDates(start, end)) {
    const listed = department === 'design'
      ? await listDesignCredits(accounts, day)
      : deptOrderProducts(await listTargetOrderProducts(accounts, day, day), department);
    for (const r of listed) {
      if (seen.has(r.row.uuid)) continue;
      seen.add(r.row.uuid);
      rows.push(r);
    }
  }
  const items = rows
    .map(({ row, otherStages }) => ({
      uuid: row.uuid,
      orderName: row.shopifyOrderName || (row.shopifyOrderNumber ? `#${row.shopifyOrderNumber}` : '—'),
      productTitle: row.productTitle ?? null,
      variantTitle: row.variantTitle ?? null,
      status: row.status == null ? null : String(row.status),
      clientName: [row.clientFirstName, row.clientLastName].filter(Boolean).join(' ') || null,
      eventDate: row.eventDate ? row.eventDate.slice(0, 10) : null,
      otherStages,
      excluded: isExcludedFromCounts(row.productTitle),
    }))
    .sort((a, b) => a.orderName.localeCompare(b.orderName, undefined, { numeric: true }));
  return { matched: true, items };
}

// ── Resin, taken back out of the department counts ──────────────────────────
// The batch counts credit a resin piece to whoever holds its design,
// preservation or fulfillment stage, like any frame. Resin counts only in
// Resin, so each credit is found and subtracted, using only what the API
// already returns (no API change):
//   1. Every resin piece and who holds each stage now (search by workflow).
//   2. For each person holding a resin stage, their list for each day the
//      batch counted something in one of those departments. The list returns
//      a product on a day when one of the person's stage dates is that day.
//   3. A person holding one stage of the piece: that stage, that day. Holding
//      two (e.g. designed and packed it): the product history snapshots who
//      held each stage after every change, which dates each stage.

interface ResinPiece {
  /** Lowercased user uuid holding each stage now, or null. */
  holders: Record<AssignmentDepartment, string | null>;
}

const resinPieceFlight = createSingleFlight<Map<string, ResinPiece>>(10 * 60 * 1000, 1);

/** Every resin piece in the production app, keyed by lowercased order-product uuid. */
export function fetchResinPieces(): Promise<Map<string, ResinPiece>> {
  return resinPieceFlight('resin', loadResinPieces);
}

async function loadResinPieces(): Promise<Map<string, ResinPiece>> {
  const pageSize = 50; // .NET validates this as the maximum page size.
  const page = (pageNumber: number) => pfPost<OrderProductSummaryPage>('/OrderProducts/Search', {
    searchTerm: '', workflowFamily: 'resin', pageNumber, pageSize,
  });
  const first = await page(1);
  const pages = [first];
  const totalPages = first.totalPages ?? 1;
  if (totalPages > 200) throw new Error('Resin piece list exceeds supported size.');
  for (let next = 2; next <= totalPages; next += 5) {
    const batch = Array.from({ length: Math.min(5, totalPages - next + 1) }, (_, i) => page(next + i));
    pages.push(...await Promise.all(batch));
  }
  const pieces = new Map<string, ResinPiece>();
  for (const row of pages.flatMap(p => p.items ?? [])) {
    if (!row.uuid) continue;
    const holder = (d: AssignmentDepartment) => String(row[DEPT_USER_FIELD[d]] ?? '').toLowerCase() || null;
    pieces.set(row.uuid.toLowerCase(), {
      holders: { preservation: holder('preservation'), design: holder('design'), fulfillment: holder('fulfillment') },
    });
  }
  return pieces;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }));
  return results;
}

interface StageSnapshot {
  dateCreated?: string | null;
  effectiveAt?: string | null;
  assignedToUserUuid?: string | null;
  preservationUserUuid?: string | null;
  fulfillmentUserUuid?: string | null;
}

/** UTC day each stage was last handed to `account`, from the history snapshots. */
async function resinStageDays(uuid: string, account: string, stages: AssignmentDepartment[]): Promise<Partial<Record<AssignmentDepartment, string>>> {
  const detail = await pfGet<{ history?: StageSnapshot[] | null }>(`/OrderProducts/Details/${uuid}`);
  const history = [...(detail.history ?? [])]
    .filter(h => h.dateCreated ?? h.effectiveAt)
    .sort((a, b) => String(a.dateCreated ?? a.effectiveAt).localeCompare(String(b.dateCreated ?? b.effectiveAt)));
  const days: Partial<Record<AssignmentDepartment, string>> = {};
  for (const stage of stages) {
    const field = DEPT_USER_FIELD[stage] as keyof StageSnapshot;
    let held = false;
    for (const h of history) {
      const holds = String(h[field] ?? '').toLowerCase() === account;
      if (holds && !held) days[stage] = new Date(String(h.dateCreated ?? h.effectiveAt)).toISOString().slice(0, 10);
      held = holds;
    }
  }
  return days;
}

/** Resin credits inside the batch counts, keyed like them (`account/day`). */
async function resinCreditsByAccountDay(users: string[], dates: string[], counts: Map<string, Counts>): Promise<Map<string, Counts>> {
  const pieces = await fetchResinPieces();
  const wanted = new Set(users);
  // Departments each requested account holds on at least one resin piece.
  const heldDepts = new Map<string, Set<AssignmentDepartment>>();
  for (const piece of pieces.values()) {
    for (const d of ASSIGNMENT_DEPARTMENTS) {
      const holder = piece.holders[d];
      if (holder && wanted.has(holder)) heldDepts.set(holder, (heldDepts.get(holder) ?? new Set()).add(d));
    }
  }
  // Only days where the batch counted something those pieces could explain.
  const lookups = [...heldDepts].flatMap(([account, depts]) => dates
    .filter(day => [...depts].some(d => (counts.get(`${account}/${day}`)?.[d] ?? 0) > 0))
    .map(day => ({ account, day })));

  const credits = new Map<string, Counts>();
  const credit = (account: string, day: string, d: AssignmentDepartment) => {
    if (!dates.includes(day)) return;
    const key = `${account}/${day}`;
    const c = credits.get(key) ?? zeroCounts();
    c[d]++;
    credits.set(key, c);
  };
  // Products where the account holds more than one stage, with the days they appeared.
  const multi = new Map<string, { account: string; uuid: string; stages: AssignmentDepartment[]; days: string[] }>();

  const lists = await mapLimit(lookups, 5, ({ account, day }) => listOrderProductsForAccountDay({ uuid: account }, day));
  lookups.forEach(({ account, day }, i) => {
    const seen = new Set<string>();
    for (const row of lists[i]) {
      const uuid = row.uuid?.toLowerCase();
      if (!uuid || seen.has(uuid)) continue;
      seen.add(uuid);
      if (!pieces.has(uuid) && !isResinWorkflow(row.workflowProfile)) continue;
      const stages = ASSIGNMENT_DEPARTMENTS.filter(d => String(row[DEPT_USER_FIELD[d]] ?? '').toLowerCase() === account);
      if (stages.length === 1) credit(account, day, stages[0]);
      else if (stages.length > 1) {
        const key = `${account}/${uuid}`;
        const entry = multi.get(key) ?? { account, uuid, stages, days: [] };
        entry.days.push(day);
        multi.set(key, entry);
      }
    }
  });

  await mapLimit([...multi.values()], 5, async ({ account, uuid, stages, days }) => {
    const stageDays = await resinStageDays(uuid, account, stages);
    for (const stage of stages) {
      // No snapshot for the hand-off: credit the first day it appeared.
      const day = stageDays[stage] ?? [...days].sort()[0];
      if (days.includes(day)) credit(account, day, stage);
    }
  });
  return credits;
}

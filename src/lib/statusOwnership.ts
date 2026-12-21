// Status ownership for the Preview tab: which pipeline statuses each
// department owns, and how long the projects sitting in them have waited.
//
// Department → statuses matches the Department Dashboard (PipelineSection),
// except Glued: Design owns it here, Fulfillment there.
// "Order Received" (the intake queue) isn't owned by a department there, so
// it isn't here either.

import type { Decision, FlagKey } from './projectFlags';

export const DEPARTMENTS = ['Preservation', 'Design', 'Fulfillment'] as const;
export type Department = typeof DEPARTMENTS[number];

export const DEPT_STATUSES: Record<Department, string[]> = {
  Preservation: ['bouquetReceived', 'checkedOn', 'progress', 'almostReadyToFrame'],
  Design:       ['readyToFrame', 'frameCompleted', 'disapproved', 'approved', 'glued'],
  Fulfillment:  ['readyToSeal', 'readyToPackage', 'readyToFulfill', 'preparingToBeShipped'],
};

export const STATUS_LABELS: Record<string, string> = {
  bouquetReceived:      'Bouquet Received',
  checkedOn:            'Checked On',
  progress:             'In Progress',
  almostReadyToFrame:   'Almost Ready to Frame',
  readyToFrame:         'Ready to Frame',
  frameCompleted:       'No Response',
  approved:             'Approved',
  disapproved:          'Disapproved',
  readyToSeal:          'Ready to Seal',
  glued:                'Glued',
  readyToPackage:       'Ready to Package',
  readyToFulfill:       'Ready to Fulfill',
  preparingToBeShipped: 'Preparing to Ship',
};

export const OWNED_STATUSES = new Set(Object.values(DEPT_STATUSES).flat());

export function departmentForStatus(status: string): Department | null {
  for (const d of DEPARTMENTS) if (DEPT_STATUSES[d].includes(status)) return d;
  return null;
}

/** Profile department text ("design", "Design ") → Department, or null. */
export function normalizeDepartment(value: string | null | undefined): Department | null {
  const v = (value ?? '').trim().toLowerCase();
  return DEPARTMENTS.find(d => d.toLowerCase() === v) ?? null;
}

/**
 * What a manager owns. Department managers own their department's statuses
 * at their location; GMs and admins own every department at theirs. A null
 * location means both locations.
 */
export interface OwnershipScope {
  location:    string | null;
  departments: Department[];
}

export function scopeForProfile(p: { role: string | null; location: string | null; department: string | null }): OwnershipScope {
  const dept = normalizeDepartment(p.department);
  if (p.role === 'manager' && dept) return { location: p.location, departments: [dept] };
  return { location: p.role === 'admin' ? null : p.location, departments: [...DEPARTMENTS] };
}

/** One order product currently sitting in an owned status. */
export interface StatusItem {
  key:       string;   // order product key (same as order_status_history)
  num:       string;   // order / project number
  name:      string;   // customer name on the order
  variant:   string;
  status:    string;
  location:  string;   // '' when the API has none
  orderDate: string;   // YYYY-MM-DD
  eventDate: string;   // YYYY-MM-DD
  since:     string | null; // ISO timestamp it entered the status; null if unknown
  /** True when it entered the status some time before `since`, so days are a minimum. */
  sinceIsAtLeast: boolean;
  product:   string;
  flag:      FlagKey | null;  // why it may not be real work (projectFlags.ts)
  decision:  Decision | null; // what someone decided when reviewing it
  shopifyId: string | null;   // for the Shopify admin link
  uuid:      string | null;   // orderProductUuid, to save a review against
}

// ── Status log ───────────────────────────────────────────────────────────────
// The PF API's status changes, copied into Supabase by src/lib/statusChanges.ts.

/** The copy starts here. Anything that hasn't moved since is older than this. */
export const STATUS_LOG_START = '2026-01-01T00:00:00.000Z';

export interface LatestChange { status: string; entered_at: string }

export interface StatusLog {
  syncedThrough: string | null; // null before the first run
  caughtUp:      boolean;       // false while the first copy is still running
  latest:        Record<string, LatestChange>; // by orderProductUuid
}

/**
 * When a project entered the status it's in now. The order's own update date
 * is no substitute when the log can't say: it rarely moves with the status,
 * so it's usually close to the order date.
 */
export function enteredStatus(
  item: { orderProductUuid?: string; status: string; orderedAt?: string | null },
  log: StatusLog,
): Pick<StatusItem, 'since' | 'sinceIsAtLeast'> {
  const last = item.orderProductUuid ? log.latest[item.orderProductUuid] : undefined;
  if (last?.status === item.status) return { since: last.entered_at, sinceIsAtLeast: false };
  if (item.orderProductUuid && log.caughtUp) {
    // Moved after the copy last ran, minutes ago.
    if (last) return { since: log.syncedThrough, sinceIsAtLeast: false };
    // Hasn't moved since the log began.
    if (item.orderedAt && item.orderedAt < STATUS_LOG_START) return { since: STATUS_LOG_START, sinceIsAtLeast: true };
  }
  return { since: null, sinceIsAtLeast: false };
}

/** Median days in a status, over projects that recently left it. */
export interface UsualTime {
  status:     string;
  location:   string | null; // null = both locations together
  medianDays: number;
  stays:      number;
}

// Too few finished stays to call anything usual.
const MIN_USUAL_STAYS = 10;

export function usualDays(usual: UsualTime[], status: string, location: string | null): number | null {
  const row = usual.find(u => u.status === status && u.location === location);
  return row && row.stays >= MIN_USUAL_STAYS ? row.medianDays : null;
}

const DAY_MS = 86_400_000;

/** Whole + fractional days between `since` and `now`; null if unknown. */
export function daysSince(since: string | null, now: number): number | null {
  if (!since) return null;
  const t = new Date(since).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, (now - t) / DAY_MS);
}

export interface StatusSummary {
  status:  string;
  count:   number;
  avgDays: number | null; // over items with a known `since`
  maxDays: number | null;
  /** True when some waits are minimums, so the average is too. */
  atLeast: boolean;
  /** Projects left out of the average because their start is unknown. */
  unknown: number;
}

export function inScope(item: StatusItem, scope: OwnershipScope): boolean {
  const dept = departmentForStatus(item.status);
  if (!dept || !scope.departments.includes(dept)) return false;
  return !scope.location || item.location === scope.location;
}

/** Count, average and longest wait for each status, in `statuses` order. */
export function summarize(items: StatusItem[], statuses: string[], now: number): StatusSummary[] {
  return statuses.map(status => {
    const here = items.filter(i => i.status === status);
    const days = here.map(i => daysSince(i.since, now)).filter((d): d is number => d !== null);
    return {
      status,
      count:   here.length,
      avgDays: days.length ? days.reduce((a, b) => a + b, 0) / days.length : null,
      maxDays: days.length ? Math.max(...days) : null,
      atLeast: here.some(i => i.sinceIsAtLeast),
      unknown: here.length - days.length,
    };
  });
}

/** Staff fields on an /OrderProducts/Search item. */
export interface StaffFields {
  assignedToUserFirstName?: string;
  assignedToUserLastName?: string;
  preservationUserFirstName?: string;
  preservationUserLastName?: string;
  fulfillmentUserFirstName?: string;
  fulfillmentUserLastName?: string;
}

/** The person responsible for a project in `status`: designer, preserver or fulfiller. */
export function staffForStatus(item: StaffFields, status: string): string {
  const dept = departmentForStatus(status);
  const [fn, ln] =
    dept === 'Preservation' ? [item.preservationUserFirstName, item.preservationUserLastName] :
    dept === 'Design'       ? [item.assignedToUserFirstName, item.assignedToUserLastName] :
                              [item.fulfillmentUserFirstName, item.fulfillmentUserLastName];
  return `${fn ?? ''} ${ln ?? ''}`.trim();
}

// Status ownership for the Preview tab: which pipeline statuses each
// department owns, and how long the projects sitting in them have waited.
//
// Department → statuses matches the Department Dashboard (PipelineSection).
// "Order Received" (the intake queue) isn't owned by a department there, so
// it isn't here either.

export const DEPARTMENTS = ['Preservation', 'Design', 'Fulfillment'] as const;
export type Department = typeof DEPARTMENTS[number];

export const DEPT_STATUSES: Record<Department, string[]> = {
  Preservation: ['bouquetReceived', 'checkedOn', 'progress', 'almostReadyToFrame'],
  Design:       ['readyToFrame', 'frameCompleted', 'disapproved', 'approved'],
  Fulfillment:  ['readyToSeal', 'glued', 'readyToPackage', 'readyToFulfill', 'preparingToBeShipped'],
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
  since:     string | null; // ISO timestamp the status is counted from
  /** True when `since` is the order date because the API had no update date. */
  sinceIsOrderDate: boolean;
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

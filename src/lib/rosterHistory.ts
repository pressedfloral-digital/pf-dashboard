// Past weeks read the roster as it stood THAT week, not as it stands today.
//
// roster_member_history (see the 20261201120000 migration) records each
// Scheduling roster member's goal inputs — ratio, role tier, manager flag,
// pay, removed — whenever one changes, dated by the week it was saved in.
// A change counts from that week on; weeks that had already finished keep
// what they had.
//
// The table starts with one 'backfill' row per member (today's values, dated
// 2000-01-03). Nothing older was ever recorded, so a backfill row is treated
// as "no history": those weeks keep using the live roster (and, for a past
// window's own ratio, trailing actuals) exactly as before.
//
// Client-safe: no server imports.

export const HISTORY_ROSTER_KEYS = ['designRoster', 'presRoster', 'ffRoster', 'resinRoster'] as const;
export type HistoryRosterKey = typeof HISTORY_ROSTER_KEYS[number];

export const ROSTER_KEY_DEPT: Record<HistoryRosterKey, 'Design' | 'Preservation' | 'Fulfillment' | 'Resin'> = {
  designRoster: 'Design',
  presRoster:   'Preservation',
  ffRoster:     'Fulfillment',
  resinRoster:  'Resin',
};

// Design and Resin rosters call the hourly rate `hourlyRate`; Preservation
// and Fulfillment call it `rate`.
const RATE_FIELD: Record<HistoryRosterKey, 'hourlyRate' | 'rate'> = {
  designRoster: 'hourlyRate',
  presRoster:   'rate',
  ffRoster:     'rate',
  resinRoster:  'hourlyRate',
};

export interface RosterHistoryRow {
  location:       string;
  roster_key:     string;
  member_id:      string;
  effective_week: string;   // ISO Monday
  name:           string | null;
  ratio:          number | string | null;   // numeric columns can come back as strings
  role:           string | null;
  is_manager:     boolean | null;
  pay_type:       string | null;
  hourly_rate:    number | string | null;
  annual_salary:  number | string | null;
  removed:        boolean | null;
  source:         string;
}

// Each member's rows, oldest first.
export type RosterHistory = Map<string, RosterHistoryRow[]>;

const histKey = (location: string, rosterKey: string, memberId: string) => `${location}|${rosterKey}|${memberId}`;

export function indexRosterHistory(rows: RosterHistoryRow[]): RosterHistory {
  const out: RosterHistory = new Map();
  for (const r of rows) {
    const k = histKey(r.location, r.roster_key, r.member_id);
    const list = out.get(k);
    if (list) list.push(r); else out.set(k, [r]);
  }
  for (const list of out.values()) list.sort((a, b) => a.effective_week.localeCompare(b.effective_week));
  return out;
}

/** The member's recorded values for `week`, or null when there's no real history for it. */
export function memberAsOf(
  history:   RosterHistory,
  location:  string,
  rosterKey: string,
  memberId:  string,
  week:      string,
): RosterHistoryRow | null {
  const list = history.get(histKey(location, rosterKey, memberId));
  if (!list) return null;
  let found: RosterHistoryRow | null = null;
  for (const r of list) {
    if (r.effective_week > week) break;
    found = r;
  }
  return found && found.source !== 'backfill' ? found : null;
}

const num = (v: number | string | null): number | undefined => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
};

type Member = Record<string, unknown> & { id?: string };

function overlay(rosterKey: HistoryRosterKey, member: Member, row: RosterHistoryRow): Member {
  return {
    ...member,
    name:         row.name ?? member.name,
    ratio:        num(row.ratio),
    role:         row.role ?? undefined,
    isManager:    row.is_manager ?? false,
    payType:      row.pay_type ?? undefined,
    [RATE_FIELD[rosterKey]]: num(row.hourly_rate),
    annualSalary: num(row.annual_salary),
    _removed:     row.removed ?? false,
    // Tells projectDept this member's ratio is the one saved that week, so
    // Goal uses it rather than a trailing-actual stand-in.
    _asOfHistory: true,
  };
}

/**
 * The roster value (object keyed by member id, or Resin's array) with each
 * member's goal inputs replaced by what they were in `week`. Members with no
 * real history for that week are left as they are live. Schedule templates,
 * dates and everything else are untouched.
 */
export function rosterAsOf(
  value:     unknown,
  history:   RosterHistory,
  location:  string,
  rosterKey: HistoryRosterKey,
  week:      string,
): unknown {
  if (history.size === 0 || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map(m => {
      if (!m || typeof m !== 'object' || typeof (m as Member).id !== 'string') return m;
      const row = memberAsOf(history, location, rosterKey, (m as Member).id!, week);
      return row ? overlay(rosterKey, m as Member, row) : m;
    });
  }
  let out: Record<string, unknown> | null = null;
  for (const [id, m] of Object.entries(value as Record<string, unknown>)) {
    if (!m || typeof m !== 'object') continue;
    const row = memberAsOf(history, location, rosterKey, id, week);
    if (!row) continue;
    out ??= { ...(value as Record<string, unknown>) };
    out[id] = overlay(rosterKey, m as Member, row);
  }
  return out ?? value;
}

export interface RosterSettingLike { location: string; key: string; value: unknown }

/**
 * Whether `name` was a manager on `dept`'s roster at `location` in `week` —
 * used to keep managers' hours and production out of the actual ratio.
 * Live roster flag for weeks with no history (as before); the recorded flag
 * otherwise, so flagging someone a manager today doesn't change last
 * quarter's ratio. `name` is matched trimmed and lowercased.
 */
export type ManagerLookup = (location: string, dept: string, name: string, week: string) => boolean;

// Resin's actual ratio has never left managers out, so it isn't looked up.
const MANAGER_ROSTER_KEYS: readonly string[] = ['designRoster', 'presRoster', 'ffRoster'];

export function buildManagerLookup(rosterRows: RosterSettingLike[], history: RosterHistory): ManagerLookup {
  // location|dept -> member id -> live member (name, isManager)
  const live = new Map<string, Map<string, { key: HistoryRosterKey; name?: string; isManager?: boolean }>>();
  for (const row of rosterRows) {
    if (!MANAGER_ROSTER_KEYS.includes(row.key)) continue;
    const key = row.key as HistoryRosterKey;
    const dept = ROSTER_KEY_DEPT[key];
    const members = new Map<string, { key: HistoryRosterKey; name?: string; isManager?: boolean }>();
    const v = row.value;
    const entries: [string, Member][] = Array.isArray(v)
      ? (v as Member[]).filter(m => m && typeof m.id === 'string').map(m => [m.id!, m])
      : v && typeof v === 'object' ? Object.entries(v as Record<string, Member>).filter(([, m]) => m && typeof m === 'object') : [];
    for (const [id, m] of entries) {
      members.set(id, { key, name: typeof m.name === 'string' ? m.name : undefined, isManager: !!m.isManager });
    }
    live.set(`${row.location}|${dept}`, members);
  }
  // Members who are only in history (deleted from the roster since).
  for (const list of history.values()) {
    const r = list[0];
    if (!MANAGER_ROSTER_KEYS.includes(r.roster_key)) continue;
    const key = r.roster_key as HistoryRosterKey;
    const ldKey = `${r.location}|${ROSTER_KEY_DEPT[key]}`;
    if (!live.has(ldKey)) live.set(ldKey, new Map());
    const members = live.get(ldKey)!;
    if (!members.has(r.member_id)) members.set(r.member_id, { key });
  }

  const cache = new Map<string, boolean>();
  return (location, dept, name, week) => {
    const target = name.trim().toLowerCase();
    const ck = `${location}|${dept}|${target}|${week}`;
    const hit = cache.get(ck);
    if (hit !== undefined) return hit;
    let result = false;
    const members = live.get(`${location}|${dept}`);
    if (members) {
      for (const [id, m] of members) {
        const row = memberAsOf(history, location, m.key, id, week);
        const memberName = (row?.name ?? m.name ?? '').trim().toLowerCase();
        if (memberName !== target) continue;
        if (row ? !!row.is_manager : !!m.isManager) { result = true; break; }
      }
    }
    cache.set(ck, result);
    return result;
  };
}

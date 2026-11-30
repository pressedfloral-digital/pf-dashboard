'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import type { DailyHoursMap, ScheduleRule } from '@/lib/scheduleResolution';
import type { UnavailabilityEntry } from './Unavailability';
import { diffOps, applyOps, deepEqual } from '@/lib/settingsPatch';
export type { DailyHoursMap, ScheduleRule };

export interface DesignerRoster {
  [designerId: string]: {
    ratio: number; payType: 'hourly' | 'salary';
    hourlyRate: number; annualSalary: number; name: string;
    isManager?: boolean;
    role?: 'specialist' | 'senior' | 'master';
    // Soft-delete flag: excludes this member from the active roster (schedule
    // grid, future editing) while keeping their historical scheduled hours
    // intact for past-period goal/CPO calculations.
    _removed?: boolean;
    // Row position on the schedule grids (drag to reorder); unset sorts last.
    _order?: number;
    // Standard Mon-Sun hours (index 0=Monday..6=Sunday) — the base "This Week"
    // falls back to wherever no explicit daily override exists. See
    // src/lib/scheduleResolution.ts.
    standardWeeklyHours?: number[];
    // Manager-only: standard Mon-Sun TOTAL hours (production + managerial).
    // Mirrors standardWeeklyHours but for mgrTotalHours/mgrTotalDailyHours —
    // weeks/days with no explicit total override fall back to this template
    // instead of silently collapsing to the production hours. Without this,
    // a manager's non-production time vanishes from any week nobody
    // remembered to hand-enter a total for.
    standardTotalWeeklyHours?: number[];
    // Employment window, both ISO 'YYYY-MM-DD' and inclusive. When set,
    // scheduled hours resolve to 0 for any day outside [startDate, endDate]
    // regardless of template/override — see resolveDayHours/resolveWeekHours.
    startDate?: string;
    endDate?:   string;
    // Date-bounded, toggleable replacements for standardWeeklyHours (e.g.
    // "Feb–May: Mon/Wed/Fri only") — see ScheduleRule in scheduleResolution.ts.
    scheduleRules?: ScheduleRule[];
    // ISO dates marked off on the Time Off calendar — see EmploymentWindow.daysOff.
    daysOff?: string[];
    // ISO date → hours off that day (partial day off) — see EmploymentWindow.hoursOff.
    hoursOff?: Record<string, number>;
  };
}

export interface PresSettings {
  dateFrom?: string;
  dateTo?:   string;
  dayPcts?:  number[];
  // Daily Flow tab: Mon–Fri arrival mix (%) and hand-typed Monday carry-in per week.
  flowDayPcts?: number[];
  flowCarryIn?: Record<string, { ut?: number; ga?: number }>;
  utPct?:    number;
  gaPct?:    number;
  unkPct?:   number;
  // Per-week manual overrides: weekOf ISO → { ut, ga }
  weekOverrides?: Record<string, { ut: number; ga: number }>;
}

export interface TeamRoster {
  [memberId: string]: {
    ratio: number; rate: number; name: string; payType?: 'hourly'|'salary'; annualSalary?: number;
    // Recent pace (hours per unit over their last few complete weeks), kept
    // current automatically — Preservation only, see syncRosterRatios.
    // Forecasts use it; Goal uses `ratio`, which only a manager changes.
    recentRatio?: number; recentRatioWeek?: string;
    isManager?: boolean; role?: 'specialist'|'senior'|'master'; _removed?: boolean; _order?: number;
    // Standard Mon-Sun hours (index 0=Monday..6=Sunday) — see DesignerRoster.
    standardWeeklyHours?: number[];
    // Manager-only standard Mon-Sun TOTAL hours — see DesignerRoster.
    standardTotalWeeklyHours?: number[];
    // Employment window — see DesignerRoster.
    startDate?: string;
    endDate?:   string;
    // Schedule rules — see DesignerRoster.
    scheduleRules?: ScheduleRule[];
    // ISO dates marked off on the Time Off calendar — see EmploymentWindow.daysOff.
    daysOff?: string[];
    // ISO date → hours off that day (partial day off) — see EmploymentWindow.hoursOff.
    hoursOff?: Record<string, number>;
  };
}

// memberId → { isoMonday → hours }. Week-of-year is anchored to a calendar
// date, not an integer offset, so entries never silently drift as time passes.
export type WeeklyHoursMap = Record<string, Record<string, number>>;

// personId → { defaultHours, overrides: { isoDate → hours } }
export interface MasterAvailability {
  [personId: string]: { defaultHours: number; overrides: Record<string, number> };
}

export interface ScheduleSettings {
  designHours:        WeeklyHoursMap;
  designRoster:       DesignerRoster;
  presHours:          WeeklyHoursMap;
  presRoster:         TeamRoster;
  presSettings:       PresSettings;
  ffHours:            WeeklyHoursMap;
  ffRoster:           TeamRoster;
  masterAvailability: MasterAvailability;
  avgIntake:          number;
  // What-if planning on the Queue & Turnaround tab: weekIso → hours/week for a
  // hypothetical new hire starting that week — carries forward into every
  // later week and adds directly onto Scheduled to produce Planned.
  newHireHours:          Record<string, number>;
  // Same idea as newHireHours, but for the Fulfillment Queue & Turnaround
  // tab's hiring what-if — kept separate so a hypothetical design hire and a
  // hypothetical fulfillment hire don't collide under one key.
  ffNewHireHours:        Record<string, number>;
  // Same idea, for Preservation's Queue & Turnaround tab.
  presNewHireHours:      Record<string, number>;
  weeklyEstimates:    Record<string, { ut: number; ga: number }>;
  // Per-week multiplier applied to same-week-last-year intake to auto-project
  // future "bouquets received" when no manual weeklyEstimates override exists.
  weeklyMultipliers:  Record<string, { ut: number; ga: number }>;
  // Manager total hours (production + managerial) — parallel to dept hours maps
  mgrTotalHours:      WeeklyHoursMap;
  mgrTotalDailyHours: DailyHoursMap;
  designDailyHours:   DailyHoursMap;
  presDailyHours:     DailyHoursMap;
  presCheckHours:     DailyHoursMap;
  // Per-person check counts on the Preservation This Week grid, keyed like
  // presCheckHours; null = take the automatic share of that day's checks.
  presCheckCounts:    DailyHoursMap;
  ffDailyHours:       DailyHoursMap;
  // Resin scheduling
  resinRoster:        unknown;
  resinHours:         Record<string, Record<string, number>>;
  resinDailyHours:    DailyHoursMap;
  // Manually-confirmed front of the resin queue (ISO Monday of the intake
  // week currently being worked) — resin_queue is live-synced from Shopify
  // so there's no accumulated-baseline drift to correct the way Design's
  // DESIGNED_BASELINE needs, but old stuck-open orders (tagging mistakes,
  // abandoned line items) can otherwise anchor the FIFO simulation to a
  // straggler instead of where the team actually is. Cohorts older than this
  // are excluded from the turnaround math and surfaced separately for
  // investigation instead.
  resinQueueFrontWeek: string | null;
  // Same idea as newHireHours, for Resin's Queue & Turnaround tab.
  resinNewHireHours:   Record<string, number>;
  // Utah Bloom Stock Products department (handprint/paw/footprint frames +
  // bloom recreations) — see src/lib/bloomStock.ts and BloomStockPage.tsx.
  // Roster is BloomStockMember[] (null = defaults); daily hours keyed
  // `${weekIso}-${memberId}`.
  bloomStockRoster:       unknown;
  bloomStockDailyHours:   DailyHoursMap;
  bloomStockRatio:        number | null;
  // Manual per-week order estimates (ISO Monday → items), overriding the
  // seasonal forecast — same role as Design's weeklyEstimates.
  bloomStockWeeklyEstimates: Record<string, number>;
  bloomStockScenarios:    unknown;
  bloomStockDeadline:     unknown;
  // Manually-confirmed front of the Design queue — replaces the hardcoded
  // DESIGNED_BASELINE calibration in SchedulePage. weekOf is the ISO Monday
  // of the intake week being worked and remaining how many of its bouquets
  // are still undesigned, as of setWeek (ISO Monday of the week it was set);
  // setWeekLogged is how much design output setWeek had already logged at
  // that moment, so only output logged afterward advances the front.
  designQueueFront: { weekOf: string; remaining: number; setWeek: string; setWeekLogged: number } | null;
  // Unavailability / preferred-hours markers for the schedule grids — visual
  // only, never changes scheduled hours or pay. See Unavailability.tsx.
  unavailability: UnavailabilityEntry[];
}

const DEFAULTS: ScheduleSettings = {
  designHours: {}, designRoster: {},
  presHours: {}, presRoster: {},
  presSettings: { weekOverrides: {} },
  ffHours: {}, ffRoster: {},
  masterAvailability: {},
  avgIntake: 45,
  newHireHours: {},
  ffNewHireHours: {},
  presNewHireHours: {},
  weeklyEstimates: {},
  weeklyMultipliers: {},
  mgrTotalHours: {},
  mgrTotalDailyHours: {},
  designDailyHours: {},
  presDailyHours: {},
  presCheckHours: {},
  presCheckCounts: {},
  ffDailyHours: {},
  resinRoster: null,
  resinHours: {},
  resinDailyHours: {},
  resinQueueFrontWeek: null,
  resinNewHireHours: {},
  bloomStockRoster: null,
  bloomStockDailyHours: {},
  bloomStockRatio: null,
  bloomStockWeeklyEstimates: {},
  bloomStockScenarios: [],
  bloomStockDeadline: null,
  designQueueFront: null,
  unavailability: [],
};

const KEYS: (keyof ScheduleSettings)[] = [
  'designHours','designRoster','presHours','presRoster','presSettings',
  'ffHours','ffRoster','masterAvailability','avgIntake','newHireHours','ffNewHireHours','presNewHireHours','weeklyEstimates','weeklyMultipliers',
  'mgrTotalHours','mgrTotalDailyHours','designDailyHours','ffDailyHours','presDailyHours','presCheckHours','presCheckCounts',
  'resinRoster','resinHours','resinDailyHours','resinQueueFrontWeek','resinNewHireHours',
  'bloomStockRoster','bloomStockDailyHours','bloomStockRatio','bloomStockWeeklyEstimates','bloomStockScenarios','bloomStockDeadline',
  'designQueueFront','unavailability',
];

// Settings stored as lists, where order matters (Bloom Stock reorders by
// position), so they can't be merged entry by entry: they're saved whole, and
// the save is refused if someone else changed the list since this tab's copy.
const LIST_KEYS = new Set<keyof ScheduleSettings>(['resinRoster', 'bloomStockRoster', 'bloomStockScenarios', 'unavailability']);
// How often an open, visible tab checks for other people's changes.
const REFRESH_MS = 60_000;
// Coming back to the tab refreshes too, at most this often.
const FOCUS_REFRESH_MIN_MS = 5_000;

type Key = keyof ScheduleSettings;

function normalizeKey(key: Key, raw: unknown): unknown {
  if (raw === undefined || raw === null && DEFAULTS[key] !== null) return DEFAULTS[key];
  // Migrate weeklyEstimates from flat number to {ut, ga} shape
  if (key === 'weeklyEstimates' && typeof raw === 'object' && !Array.isArray(raw)) {
    const migrated: Record<string, { ut: number; ga: number }> = {};
    Object.entries(raw as Record<string, unknown>).forEach(([week, val]) => {
      migrated[week] = typeof val === 'number' ? { ut: val, ga: 0 } : val as { ut: number; ga: number };
    });
    return migrated;
  }
  return raw;
}

// canEdit = false makes the settings read-only: edits are ignored instead of
// changing the screen and then failing to save (the server rejects them).
//
// Edits are also ignored until this location's settings have loaded
// successfully — saving on top of a failed load would write defaults (or,
// after a location switch, the other location's data) over the real thing.
// A failed load sets `loadError` and keeps editing blocked until `reload()`
// succeeds.
//
// Saves send only what changed since the last value this tab got from the
// server (see src/lib/settingsPatch.ts), so two people editing different
// people or days don't overwrite each other. The tab also re-reads settings
// every minute while visible and when it regains focus; newer values from
// the server are merged under any edits that haven't saved yet.
export function useScheduleSettings(location: 'Utah' | 'Georgia', canEdit = true) {
  const [settings,  setSettings]  = useState<ScheduleSettings>(DEFAULTS);
  const [loading,   setLoading]   = useState(true);
  // Which location `settings` currently holds — `loading` alone still reads
  // false for the first render after a location switch. Only set by a
  // successful load.
  const [loadedLocation, setLoadedLocation] = useState<'Utah' | 'Georgia' | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [saveState, setSaveState] = useState<'idle'|'saving'|'saved'|'error'>('idle');
  // The server's reason when a save fails (e.g. no permission for this location).
  const [saveError, setSaveError] = useState<string | null>(null);

  // What the screen shows, readable without waiting for a render.
  const settingsRef = useRef<ScheduleSettings>(DEFAULTS);
  // Per key, the last value received from the server (normalized like
  // `settings`); `settingsRef` minus `baseRef` = this tab's unsaved edits.
  const baseRef     = useRef<Partial<Record<Key, unknown>>>({});
  // Per key, the server version `baseRef` holds.
  const versionsRef = useRef<Partial<Record<Key, number>>>({});
  // List keys only: the version this tab's unsaved edits were made against.
  const editVersionRef = useRef<Partial<Record<Key, number>>>({});
  const timers      = useRef<Partial<Record<Key, ReturnType<typeof setTimeout>>>>({});
  const inflight    = useRef<Partial<Record<Key, boolean>>>({});
  const resend      = useRef<Partial<Record<Key, boolean>>>({});
  // Which location the refs hold, and a counter bumped on every load so
  // responses meant for an earlier load are dropped.
  const dataLocRef  = useRef<'Utah' | 'Georgia' | null>(null);
  const genRef      = useRef(0);
  const lastRefresh = useRef(0);
  // Read inside update() so a blocked edit is decided on the latest state,
  // not a stale render's.
  const readyRef = useRef(false);
  const ready = !loading && !loadError && loadedLocation === location;
  readyRef.current = ready;

  const commit = useCallback((next: ScheduleSettings) => {
    settingsRef.current = next;
    setSettings(next);
  }, []);

  // Take a server value for one key, keeping any unsaved local edits on top.
  const receive = useCallback((key: Key, raw: unknown, version: number, discardLocal = false) => {
    if (!discardLocal && version < (versionsRef.current[key] ?? 0)) return;
    const server = normalizeKey(key, raw);
    const local = discardLocal ? [] : diffOps(baseRef.current[key], settingsRef.current[key]);
    baseRef.current[key] = server;
    versionsRef.current[key] = version;
    const next = local.length ? applyOps(server, local) : server;
    if (!deepEqual(next, settingsRef.current[key])) {
      commit({ ...settingsRef.current, [key]: next } as ScheduleSettings);
    }
  }, [commit]);

  const send = useCallback(async (key: Key, keepalive = false) => {
    const loc = dataLocRef.current;
    if (!loc) return;
    if (inflight.current[key]) { resend.current[key] = true; return; }
    const ops = diffOps(baseRef.current[key], settingsRef.current[key]);
    if (ops.length === 0) return;
    const gen = genRef.current;
    const isList = LIST_KEYS.has(key);
    inflight.current[key] = true;
    setSaveState('saving');
    try {
      const res = await fetch('/api/schedule-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          location: loc, key, ops,
          ...(isList ? { baseVersion: editVersionRef.current[key] ?? versionsRef.current[key] ?? 0 } : {}),
        }),
        keepalive,
      });
      const body = await res.json().catch(() => null) as
        { value?: unknown; version?: number; conflict?: boolean; error?: string } | null;
      // Location switched or reloaded meanwhile — the new load has the result.
      if (gen !== genRef.current) { setSaveState('idle'); return; }
      if (res.status === 409 && body?.conflict) {
        receive(key, body.value, Number(body.version ?? 0), true);
        editVersionRef.current[key] = Number(body.version ?? 0);
        throw new Error(body.error ?? 'Someone else changed this — your edit wasn\'t saved.');
      }
      if (!res.ok || !body || typeof body.version !== 'number') {
        throw new Error(body?.error ?? `Save failed (HTTP ${res.status})`);
      }
      receive(key, body.value, body.version);
      // Anything still unsaved was made on top of what we just saved.
      editVersionRef.current[key] = body.version;
      setSaveError(null);
      setSaveState('saved');
      setTimeout(() => setSaveState('idle'), 1500);
    } catch (e) {
      if (gen !== genRef.current) {
        setSaveError('A save from before the switch may not have gone through — check your last edit.');
        setSaveState('error');
        setTimeout(() => setSaveState('idle'), 5000);
        return;
      }
      setSaveError(e instanceof Error && e.message !== 'Failed to fetch' ? e.message : 'Save failed — check connection');
      setSaveState('error');
      setTimeout(() => setSaveState('idle'), 5000);
    } finally {
      inflight.current[key] = false;
      if (resend.current[key] && gen === genRef.current) {
        resend.current[key] = false;
        void send(key);
      }
    }
  }, [receive]);

  // Send anything still waiting on its debounce — before a location switch
  // or reload replaces the refs, and on unmount.
  const flush = useCallback(() => {
    (Object.keys(timers.current) as Key[]).forEach(key => {
      const t = timers.current[key];
      if (!t) return;
      clearTimeout(t);
      delete timers.current[key];
      void send(key, true);
    });
  }, [send]);

  useEffect(() => {
    // Guards against an out-of-order response: if `location` changes again
    // before this fetch resolves, the effect cleanup below flips `cancelled`
    // so a slower stale-location response can't land after the newer one.
    let cancelled = false;
    const gen = ++genRef.current;
    setLoading(true);
    setLoadError(null);
    // Block edits immediately — `settings` still holds the previous
    // location's data until this load lands.
    readyRef.current = false;
    fetch(`/api/schedule-settings?location=${location}&versions=1`)
      .then(async r => {
        const body = await r.json().catch(() => null) as
          { settings?: Record<string, unknown>; versions?: Record<string, number>; error?: string } | null;
        if (!r.ok || !body || typeof body.settings !== 'object' || body.settings === null) {
          throw new Error(typeof body?.error === 'string' ? body.error : `HTTP ${r.status}`);
        }
        return { data: body.settings, versions: body.versions ?? {} };
      })
      .then(({ data, versions }) => {
        if (cancelled || gen !== genRef.current) return;
        // Start from defaults, not the previous state: after a location
        // switch the previous state is the other location's settings.
        const next = { ...DEFAULTS } as Record<Key, unknown>;
        baseRef.current = {};
        versionsRef.current = {};
        editVersionRef.current = {};
        inflight.current = {};
        resend.current = {};
        KEYS.forEach(k => {
          next[k] = normalizeKey(k, data[k]);
          baseRef.current[k] = next[k];
          versionsRef.current[k] = Number(versions[k] ?? 0);
        });
        dataLocRef.current = location;
        lastRefresh.current = Date.now();
        commit(next as unknown as ScheduleSettings);
        setLoadedLocation(location);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        const msg = e instanceof Error && e.message !== 'Failed to fetch' ? e.message : 'check connection';
        setLoadError(`Couldn't load saved settings (${msg}) — editing is paused so nothing gets overwritten.`);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; flush(); };
  }, [location, reloadToken, commit, flush]);

  // Pick up other people's changes while the tab stays open.
  useEffect(() => {
    if (!ready) return;
    const gen = genRef.current;
    let busy = false;
    const refresh = async () => {
      if (busy || document.visibilityState !== 'visible') return;
      busy = true;
      lastRefresh.current = Date.now();
      try {
        const r = await fetch(`/api/schedule-settings?location=${location}&versions=1`);
        if (!r.ok) return;
        const body = await r.json() as { settings?: Record<string, unknown>; versions?: Record<string, number> };
        if (gen !== genRef.current || !body.settings) return;
        KEYS.forEach(k => {
          const v = Number(body.versions?.[k] ?? 0);
          if (v > (versionsRef.current[k] ?? 0)) receive(k, body.settings![k], v);
        });
      } catch { /* try again next time */ } finally { busy = false; }
    };
    const onFocus = () => {
      if (Date.now() - lastRefresh.current >= FOCUS_REFRESH_MIN_MS) void refresh();
    };
    const id = setInterval(refresh, REFRESH_MS);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      clearInterval(id);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [ready, location, receive]);

  const reload = useCallback(() => setReloadToken(t => t + 1), []);

  const update = useCallback(<K extends keyof ScheduleSettings>(key: K, value: ScheduleSettings[K]) => {
    if (!canEdit || !readyRef.current) return;
    // A list key's first unsaved edit is made against the version we have now.
    if (LIST_KEYS.has(key) && deepEqual(baseRef.current[key], settingsRef.current[key])) {
      editVersionRef.current[key] = versionsRef.current[key] ?? 0;
    }
    commit({ ...settingsRef.current, [key]: value });
    const t = timers.current[key];
    if (t) clearTimeout(t);
    timers.current[key] = setTimeout(() => {
      delete timers.current[key];
      void send(key);
    }, 500);
  }, [canEdit, commit, send]);

  return { settings, loading, loadedLocation, loadError, ready, reload, saveState, saveError, update };
}

// Paid holidays: one shared calendar for both locations (staff are paid but
// produce nothing that day), stored under a location-agnostic 'Global' row
// so it applies regardless of which location/department is being viewed.
export function usePaidHolidays() {
  const [holidays, setHolidays] = useState<string[]>([]);
  const [loading,  setLoading]  = useState(true);
  const [saveState, setSaveState] = useState<'idle'|'saving'|'saved'|'error'>('idle');

  useEffect(() => {
    setLoading(true);
    fetch('/api/schedule-settings?location=Global')
      .then(r => r.json())
      .then((data: { paidHolidays?: string[] }) => setHolidays(data.paidHolidays ?? []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const persist = useCallback(async (next: string[]) => {
    setSaveState('saving');
    try {
      const res = await fetch('/api/schedule-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ location: 'Global', key: 'paidHolidays', value: next }),
      });
      if (!res.ok) throw new Error('Save failed');
      setSaveState('saved');
      setTimeout(() => setSaveState('idle'), 1500);
    } catch {
      setSaveState('error');
      setTimeout(() => setSaveState('idle'), 3000);
    }
  }, []);

  const addHoliday = useCallback((isoDateStr: string) => {
    setHolidays(prev => {
      if (prev.includes(isoDateStr)) return prev;
      const next = [...prev, isoDateStr].sort();
      persist(next);
      return next;
    });
  }, [persist]);

  const removeHoliday = useCallback((isoDateStr: string) => {
    setHolidays(prev => {
      const next = prev.filter(d => d !== isoDateStr);
      persist(next);
      return next;
    });
  }, [persist]);

  return { holidays, loading, saveState, addHoliday, removeHoliday };
}

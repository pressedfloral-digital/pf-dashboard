import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { syncRosterRoles } from '@/lib/rosterRoleSync';
import { getAccess, forbidden } from '@/lib/routeAccess';
import { canEditLocation } from '@/lib/permissions';
import { applySettingsPatch, type PatchResult } from '@/lib/settingsPatchServer';
import type { SettingsOp } from '@/lib/settingsPatch';

// Roster saves used to post the *entire* roster from the saving tab's memory,
// so a tab open since before a Rippling role/isManager/rate sync could revert
// those fields. Saves now send only the fields that changed, but a stale tab
// that edits one of the synced fields itself can still put an old value back
// — re-running the sync after any roster-key save keeps those self-healing.
const ROSTER_KEYS = new Set(['designRoster', 'presRoster', 'ffRoster', 'resinRoster']);

// GET /api/schedule-settings?location=Utah
// Returns all settings for a location as a flat object { key: value }.
// With &versions=1: { settings: { key: value }, versions: { key: version } } —
// used by useScheduleSettings to tell newer server values from older ones.
export async function GET(req: NextRequest) {
  const access = await getAccess();
  if (access instanceof NextResponse) return access;
  // Rosters include pay rates — only roles that can open Scheduling read them.
  if (!access.permissions.canViewScheduling) return forbidden('You don\'t have access to schedule settings');

  const location = req.nextUrl.searchParams.get('location') ?? 'Utah';
  const withVersions = req.nextUrl.searchParams.get('versions') === '1';

  const { data, error } = await supabase
    .from('schedule_settings')
    .select(withVersions ? 'key, value, version' : 'key, value')
    .eq('location', location);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const rows = (data ?? []) as unknown as { key: string; value: unknown; version?: number }[];
  const result: Record<string, unknown> = {};
  rows.forEach(row => { result[row.key] = row.value; });
  if (!withVersions) return NextResponse.json(result);

  const versions: Record<string, number> = {};
  rows.forEach(row => { versions[row.key] = Number(row.version ?? 0); });
  return NextResponse.json({ settings: result, versions });
}

function parseOps(raw: unknown): SettingsOp[] | null {
  if (!Array.isArray(raw)) return null;
  const ops: SettingsOp[] = [];
  for (const o of raw) {
    if (!o || typeof o !== 'object') return null;
    const { op, path, value } = o as { op?: unknown; path?: unknown; value?: unknown };
    if (!Array.isArray(path) || !path.every(p => typeof p === 'string')) return null;
    if (op === 'delete') ops.push({ op, path });
    else if (op === 'set') ops.push({ op, path, value: value === undefined ? null : value });
    else return null;
  }
  return ops;
}

// POST /api/schedule-settings
// Body: { location, key, ops, baseVersion? }  — path-level changes (see
//         src/lib/settingsPatch.ts), applied to the current value under a row
//         lock so concurrent editors don't overwrite each other. With
//         baseVersion, the save is refused (409) if the row has changed since.
//   or: { location, key, value }              — replace the whole value
//         (older callers: paid holidays, growth settings).
// Returns { ok, value, version } — the saved value, including anyone else's
// changes — or 409 { conflict, value, version, error }.
export async function POST(req: NextRequest) {
  const access = await getAccess();
  if (access instanceof NextResponse) return access;
  const { userId } = access;

  let body: { location?: string; key?: string; value?: unknown; ops?: unknown; baseVersion?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
  const { location, key } = body;

  if (!location || !key) {
    return NextResponse.json({ error: 'location and key required' }, { status: 400 });
  }
  if (!canEditLocation(access.permissions, location)) {
    return forbidden(location === 'Global'
      ? 'Only admins and managers can change shared settings'
      : `You can't edit ${location}'s schedule settings`);
  }

  let ops: SettingsOp[];
  if (body.ops !== undefined) {
    const parsed = parseOps(body.ops);
    if (!parsed) return NextResponse.json({ error: 'ops must be a list of { op, path, value }' }, { status: 400 });
    ops = parsed;
  } else if ('value' in body) {
    ops = [{ op: 'set', path: [], value: body.value ?? null }];
  } else {
    return NextResponse.json({ error: 'ops or value required' }, { status: 400 });
  }
  const baseVersion = typeof body.baseVersion === 'number' && Number.isInteger(body.baseVersion) ? body.baseVersion : null;

  let saved: PatchResult;
  try {
    saved = await applySettingsPatch(supabase, { location, key, ops, updatedBy: userId, expectedVersion: baseVersion });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Save failed' }, { status: 500 });
  }
  if (saved.conflict) {
    return NextResponse.json(
      { conflict: true, value: saved.value, version: saved.version, error: 'Someone else changed this since you loaded it — your edit wasn\'t saved. The latest version is now showing.' },
      { status: 409 },
    );
  }

  if (ROSTER_KEYS.has(key)) {
    try {
      const { updated } = await syncRosterRoles(supabase);
      if (updated.some(u => u.location === location && u.roster === key)) {
        const { data } = await supabase.from('schedule_settings').select('value, version')
          .eq('location', location).eq('key', key).maybeSingle();
        if (data) saved = { value: data.value, version: Number(data.version), conflict: false };
      }
    } catch { /* best-effort — the save itself already succeeded */ }
  }

  return NextResponse.json({ ok: true, value: saved.value, version: saved.version });
}

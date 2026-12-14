import { NextRequest, NextResponse } from 'next/server';
import { auth, currentUser } from '@clerk/nextjs/server';
import { supabase } from '@/lib/supabase';
import { DEFAULT_SETTINGS, LOCATIONS, type Adjustment, type Location, type Settings } from '@/lib/supplyPo';
import {
  KEYS, access, writeSetting, loadSettings, loadTargets, loadPlan, loadAdjustments, loadRuns, loadQueue,
} from '@/lib/supplyPoData';

// ── GET /api/supply-po ───────────────────────────────────────────────────────
// Everything the Supply PO setup screen shows before a build: settings,
// spending targets, the uploaded plan sheet, manual adjustments, logged POs,
// and when each location's Design schedule was last saved.
export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const [acc, settings, targets, plan, utAdj, gaAdj, runs, utQ, gaQ] = await Promise.all([
      access(userId), loadSettings(), loadTargets(), loadPlan(),
      loadAdjustments('Utah'), loadAdjustments('Georgia'), loadRuns(), loadQueue('Utah'), loadQueue('Georgia'),
    ]);
    return NextResponse.json({
      settings,
      defaults: DEFAULT_SETTINGS,
      targets: targets.targets,
      targetsEdited: targets.edited,
      plan: plan ? {
        fileName: plan.fileName, uploadedAt: plan.uploadedAt, uploadedBy: plan.uploadedBy,
        weeks: plan.forecast.length, firstWeek: plan.forecast[0]?.weekOf ?? null,
        lastWeek: plan.forecast[plan.forecast.length - 1]?.weekOf ?? null, skus: Object.keys(plan.prices).length,
      } : null,
      adjustments: { Utah: utAdj, Georgia: gaAdj },
      runs: runs.runs,
      runsError: runs.error,
      queue: {
        Utah:    utQ ? { generatedAt: utQ.generatedAt, rows: utQ.rows.length, designed: utQ.designed?.length ?? null } : null,
        Georgia: gaQ ? { generatedAt: gaQ.generatedAt, rows: gaQ.rows.length, designed: gaQ.designed?.length ?? null } : null,
      },
      access: { isAdmin: acc.isAdmin, canEditUtah: acc.canEdit('Utah'), canEditGeorgia: acc.canEdit('Georgia') },
    });
  } catch (e) {
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 500 });
  }
}

// ── POST /api/supply-po ──────────────────────────────────────────────────────
// { action, ... } — saves settings/targets (admin), manual adjustments
// (admin or that location's GM/manager), or logs a PO made outside the tool
// (admin). Returns the saved value.
type Body =
  | { action: 'saveSettings'; settings: Partial<Settings> }
  | { action: 'saveTargets'; targets: { date: string; target: number }[] }
  | { action: 'resetTargets' }
  | { action: 'saveAdjustment'; location: Location; adjustment: Omit<Adjustment, 'id' | 'by'> & { id?: string } }
  | { action: 'clearAdjustment'; location: Location; id: string }
  | { action: 'logRun'; kind: 'manual_cycle' | 'off_cycle'; poDate: string; total: number; note?: string }
  | { action: 'deleteRun'; id: string };

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export async function POST(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  let body: Body;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
  const acc = await access(userId);
  const user = await currentUser();
  const who = user?.fullName || user?.primaryEmailAddress?.emailAddress || 'dashboard user';
  const adminOnly = () => NextResponse.json({ error: 'Only admins can change this' }, { status: 403 });

  try {
    switch (body.action) {
      case 'saveSettings': {
        if (!acc.isAdmin) return adminOnly();
        const s = body.settings ?? {};
        const cur = await loadSettings();
        const pos = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : fallback);
        const next: Settings = {
          ...cur,
          planningLeadWeeks: {
            'Border and Square': pos(s.planningLeadWeeks?.['Border and Square'], cur.planningLeadWeeks['Border and Square']),
            'InLine Ovals':      pos(s.planningLeadWeeks?.['InLine Ovals'], cur.planningLeadWeeks['InLine Ovals']),
          },
          actualLeadWeeks: {
            'Border and Square': pos(s.actualLeadWeeks?.['Border and Square'], cur.actualLeadWeeks['Border and Square']),
            'InLine Ovals':      pos(s.actualLeadWeeks?.['InLine Ovals'], cur.actualLeadWeeks['InLine Ovals']),
          },
          movedCoverWeeks: pos(s.movedCoverWeeks, cur.movedCoverWeeks),
          minCoverWeeks:   pos(s.minCoverWeeks, cur.minCoverWeeks),
          maxCoverWeeks:   pos(s.maxCoverWeeks, cur.maxCoverWeeks),
          overshootPct:    s.overshootPct === null ? null : pos(s.overshootPct, cur.overshootPct ?? 3),
          minPerLocation:  pos(s.minPerLocation, cur.minPerLocation),
          firstFullWeek:   typeof s.firstFullWeek === 'string' && ISO.test(s.firstFullWeek) ? s.firstFullWeek : cur.firstFullWeek,
          fullWeekPct:     pos(s.fullWeekPct, cur.fullWeekPct),
          horizonWeeks:    Math.max(40, pos(s.horizonWeeks, cur.horizonWeeks)),
          shareWindowWeeks: Math.max(1, pos(s.shareWindowWeeks, cur.shareWindowWeeks)),
          shareWindowLagWeeks: pos(s.shareWindowLagWeeks, cur.shareWindowLagWeeks),
          neededSoonWeeks: pos(s.neededSoonWeeks, cur.neededSoonWeeks),
          fillFrom:        s.fillFrom === 'cover4' ? 'cover4' : s.fillFrom === 'coverMinus1' ? 'coverMinus1' : cur.fillFrom,
          excludeBoutonnieres: false,  // regression-only; never saved on
          legacyHangingHardware: false, // regression-only; never saved on
        };
        if (next.maxCoverWeeks < next.minCoverWeeks) return NextResponse.json({ error: 'Max cover must be at least min cover' }, { status: 400 });
        await writeSetting('Global', KEYS.settings, next, userId);
        return NextResponse.json(next);
      }
      case 'saveTargets': {
        if (!acc.isAdmin) return adminOnly();
        const rows = (body.targets ?? []).map(t => ({ date: String(t.date), target: Number(t.target) }));
        if (!rows.length || rows.some(t => !ISO.test(t.date) || !(t.target >= 0))) {
          return NextResponse.json({ error: 'Each target needs a YYYY-MM-DD date and an amount of 0 or more' }, { status: 400 });
        }
        if (new Set(rows.map(r => r.date)).size !== rows.length) return NextResponse.json({ error: 'Each PO date can appear once' }, { status: 400 });
        rows.sort((a, b) => a.date.localeCompare(b.date));
        await writeSetting('Global', KEYS.targets, rows, userId);
        return NextResponse.json(rows);
      }
      case 'resetTargets': {
        if (!acc.isAdmin) return adminOnly();
        const { error } = await supabase.from('schedule_settings').delete().eq('location', 'Global').eq('key', KEYS.targets);
        if (error) throw new Error(error.message);
        return NextResponse.json((await loadTargets()).targets);
      }
      case 'saveAdjustment': {
        const loc = LOCATIONS.find(l => l === body.location);
        if (!loc) return NextResponse.json({ error: 'location must be Utah or Georgia' }, { status: 400 });
        if (!acc.canEdit(loc)) return NextResponse.json({ error: `You don't have permission to adjust ${loc}` }, { status: 403 });
        const a = body.adjustment;
        const sku = String(a?.sku ?? '').trim();
        const qty = Number(a?.qty);
        if (!sku || !Number.isFinite(qty) || qty === 0) return NextResponse.json({ error: 'An adjustment needs a SKU and a non-zero quantity' }, { status: 400 });
        if (!String(a.note ?? '').trim()) return NextResponse.json({ error: 'Add a note saying why' }, { status: 400 });
        const list = await loadAdjustments(loc);
        const entry: Adjustment = {
          id: a.id || crypto.randomUUID(), sku, qty, note: String(a.note).trim(),
          date: ISO.test(a.date ?? '') ? a.date : new Date().toISOString().slice(0, 10), by: who,
        };
        const next = a.id && list.some(x => x.id === a.id) ? list.map(x => (x.id === a.id ? entry : x)) : [...list, entry];
        await writeSetting(loc, KEYS.adjustments, next, userId);
        return NextResponse.json(next);
      }
      case 'clearAdjustment': {
        const loc = LOCATIONS.find(l => l === body.location);
        if (!loc) return NextResponse.json({ error: 'location must be Utah or Georgia' }, { status: 400 });
        if (!acc.canEdit(loc)) return NextResponse.json({ error: `You don't have permission to adjust ${loc}` }, { status: 403 });
        const next = (await loadAdjustments(loc)).filter(x => x.id !== body.id);
        await writeSetting(loc, KEYS.adjustments, next, userId);
        return NextResponse.json(next);
      }
      case 'logRun': {
        if (!acc.isAdmin) return adminOnly();
        if (!ISO.test(body.poDate ?? '') || !(Number(body.total) > 0)) return NextResponse.json({ error: 'Give a PO date and a total over $0' }, { status: 400 });
        if (body.kind !== 'manual_cycle' && body.kind !== 'off_cycle') return NextResponse.json({ error: 'Unknown kind' }, { status: 400 });
        const { data, error } = await supabase.from('supply_po_runs').insert({
          kind: body.kind, po_date: body.poDate, total: Number(body.total), note: body.note?.trim() || null, created_by: who,
        }).select('id').single();
        if (error) throw new Error(error.message);
        return NextResponse.json(data);
      }
      case 'deleteRun': {
        if (!acc.isAdmin) return adminOnly();
        // Only hand-logged entries; a cycle's record points at real Katana Drafts.
        const { error } = await supabase.from('supply_po_runs').delete().eq('id', body.id).neq('kind', 'cycle');
        if (error) throw new Error(error.message);
        return NextResponse.json({ ok: true });
      }
      default:
        return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 500 });
  }
}

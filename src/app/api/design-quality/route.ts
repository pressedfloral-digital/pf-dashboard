import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { requireGrader, loadWeek, fillPieces, type DesignerRow, type PieceRow, errorMessage } from '@/lib/designQuality';
import { isMondayIso, lastCompletedWeekOf, loadDesignerWeeks } from '@/lib/designQualitySelection';
import { MAX_PIECES, piecesForHours } from '@/lib/designQualityRubric';

export const maxDuration = 300;

async function generatedWeeks(): Promise<string[]> {
  const { data, error } = await supabase
    .from('design_quality_designers')
    .select('week_of')
    .order('week_of', { ascending: false })
    .limit(2000);
  if (error) throw error;
  return [...new Set((data ?? []).map(r => r.week_of as string))].slice(0, 26);
}

// GET /api/design-quality?week=YYYY-MM-DD (a Monday; defaults to last full week)
export async function GET(req: NextRequest) {
  const grader = await requireGrader();
  if (grader instanceof NextResponse) return grader;

  const weekOf = req.nextUrl.searchParams.get('week') ?? lastCompletedWeekOf();
  if (!isMondayIso(weekOf)) return NextResponse.json({ error: 'week must be a Monday (YYYY-MM-DD)' }, { status: 400 });

  try {
    const [week, weeks] = await Promise.all([loadWeek(weekOf), generatedWeeks()]);
    return NextResponse.json({ ...week, defaultWeek: lastCompletedWeekOf(), generatedWeeks: weeks });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

// POST /api/design-quality { weekOf, allowMissingHours? }
// Picks this week's frames. Safe to run again — the "Refresh hours &
// designers" button does exactly that:
//   - designers not set up yet are added with their own random picks;
//   - for designers already set up, hours are refreshed and, when hours
//     arrived (or went up) since the last run, their frame count is raised to
//     what the new hours call for. A count is never lowered here, and grades
//     are never touched.
// If nobody has hours uploaded for the week yet, the first pick is refused
// with code NO_HOURS (everyone would get 1 frame) unless allowMissingHours.
export async function POST(req: NextRequest) {
  const grader = await requireGrader();
  if (grader instanceof NextResponse) return grader;

  const { weekOf, allowMissingHours } = (await req.json().catch(() => ({}))) as { weekOf?: string; allowMissingHours?: boolean };
  if (!weekOf || !isMondayIso(weekOf)) return NextResponse.json({ error: 'weekOf must be a Monday (YYYY-MM-DD)' }, { status: 400 });
  if (weekOf > lastCompletedWeekOf()) {
    return NextResponse.json({ error: 'That week isn’t over yet — frames can be picked once it ends on Sunday.' }, { status: 400 });
  }

  try {
    const { designers: found, hoursUploaded } = await loadDesignerWeeks(weekOf);

    const { data: existingRows, error: existingErr } = await supabase
      .from('design_quality_designers')
      .select('*')
      .eq('week_of', weekOf);
    if (existingErr) throw existingErr;
    const existingByName = new Map((existingRows as DesignerRow[]).map(d => [d.designer_name, d]));

    const newDesigners = found.filter(d => !existingByName.has(d.designerName));
    if (!hoursUploaded && newDesigners.length && !allowMissingHours) {
      return NextResponse.json({
        error: 'No hours are uploaded for this week yet, so every designer would get 1 frame. Upload the week’s Rippling hours first, or pick anyway and click “Refresh hours & designers” once they’re in.',
        code: 'NO_HOURS',
      }, { status: 409 });
    }

    let added = 0;
    let refreshed = 0;
    const raised: string[] = [];
    for (const d of found) {
      const existing = existingByName.get(d.designerName);
      if (existing) {
        const update: Record<string, unknown> = {
          candidate_frames: d.frames,
          frames_available: d.frames.length,
          updated_at: new Date().toISOString(),
        };
        if (!existing.location && d.location) update.location = d.location;
        const oldHours = existing.hours === null ? null : Number(existing.hours);
        const hoursChanged = d.hours !== null && d.hours !== oldHours;
        if (hoursChanged) update.hours = d.hours;
        // Only react to new hours information, so a count the grader lowered
        // on purpose isn't bumped back up on every refresh.
        const target = hoursChanged && !existing.excluded
          ? Math.min(MAX_PIECES, piecesForHours(d.hours ?? 0), d.frames.length)
          : existing.target_count;
        if (target > existing.target_count) update.target_count = target;
        const { data: updated, error } = await supabase
          .from('design_quality_designers')
          .update(update)
          .eq('id', existing.id)
          .select('*')
          .single();
        if (error) throw error;
        if (target > existing.target_count) {
          const { data: pieces, error: pErr } = await supabase
            .from('design_quality_pieces').select('*').eq('designer_id', existing.id);
          if (pErr) throw pErr;
          await fillPieces(updated as DesignerRow, pieces as PieceRow[]);
          raised.push(`${d.designerName} ${existing.target_count}→${target}`);
        }
        refreshed++;
        continue;
      }
      const target = Math.min(MAX_PIECES, piecesForHours(d.hours ?? 0), d.frames.length);
      const { data: inserted, error } = await supabase
        .from('design_quality_designers')
        .insert({
          week_of: weekOf,
          designer_name: d.designerName,
          location: d.location,
          hours: d.hours,
          frames_available: d.frames.length,
          candidate_frames: d.frames,
          target_count: target,
          created_by: grader.userId,
        })
        .select('*')
        .single();
      if (error) throw error;
      await fillPieces(inserted as DesignerRow, [] as PieceRow[]);
      added++;
    }

    const week = await loadWeek(weekOf);
    return NextResponse.json({
      ...week, added, refreshed, raised, hoursUploaded,
      generatedWeeks: await generatedWeeks(), defaultWeek: lastCompletedWeekOf(),
    });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

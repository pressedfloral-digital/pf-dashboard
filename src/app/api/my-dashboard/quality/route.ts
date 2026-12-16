import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { designerKey, errorMessage, requireOwnName } from '@/lib/designQuality';
import type { MyFrame } from '@/lib/designQualityMine';

// GET /api/my-dashboard/quality
// The signed-in designer's own graded frames since Jan 1 of last year. Frames
// still being graded, and weeks they were skipped for, are left out.
// ?memberName= is for "View as", and only graders can pass someone else's.
export async function GET(req: NextRequest) {
  const who = await requireOwnName(req.nextUrl.searchParams.get('memberName'));
  if (who instanceof NextResponse) return who;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
  if (!who.name) return NextResponse.json({ linked: false, frames: [], today });

  const since = `${Number(today.slice(0, 4)) - 1}-01-01`;
  try {
    const designers = await fetchAllRows<{ id: number; designer_name: string }>((from, to) =>
      supabase.from('design_quality_designers')
        .select('id, designer_name')
        .gte('week_of', since)
        .eq('excluded', false)
        .order('id')
        .range(from, to));
    const key = designerKey(who.name);
    const ids = designers.filter(d => designerKey(d.designer_name) === key).map(d => d.id);
    if (!ids.length) return NextResponse.json({ linked: true, frames: [], today });

    const { data, error } = await supabase
      .from('design_quality_pieces')
      .select('id, week_of, order_num, variant_title, scores, criterion_notes, notes')
      .in('designer_id', ids)
      .not('completed_at', 'is', null)
      .order('week_of', { ascending: false })
      .order('slot');
    if (error) throw error;
    const frames: MyFrame[] = data.map(p => ({
      id: p.id,
      weekOf: p.week_of,
      orderNum: p.order_num,
      variantTitle: p.variant_title,
      scores: p.scores ?? {},
      criterionNotes: p.criterion_notes ?? {},
      notes: p.notes,
    }));
    return NextResponse.json({ linked: true, frames, today });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

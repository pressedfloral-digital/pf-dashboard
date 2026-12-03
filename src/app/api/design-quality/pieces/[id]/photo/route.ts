import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { pfGet } from '@/lib/pf-api';
import { errorMessage, requireGrader } from '@/lib/designQuality';

interface Upload { uploadType?: string; isImage?: boolean; dateUploaded: string; blobUri?: string | null }

// GET /api/design-quality/pieces/:id/photo
// Sends the browser to the first design photo uploaded for the frame, which is
// the one that gets graded. The PF app's link is signed and expires in about
// 20 minutes, so it's looked up fresh each time.
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const grader = await requireGrader();
  if (grader instanceof NextResponse) return grader;
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id)) return NextResponse.json({ error: 'Bad id' }, { status: 400 });
  try {
    const { data, error } = await supabase.from('design_quality_pieces').select('order_product_uuid').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const details = await pfGet<{ orderProductUploads?: Upload[] | null }>(
      `/OrderProducts/Details/${encodeURIComponent(data.order_product_uuid)}`, { fresh: true });
    const first = (details.orderProductUploads ?? [])
      .filter(u => u.uploadType === 'frame' && u.isImage && u.blobUri)
      .sort((a, b) => a.dateUploaded.localeCompare(b.dateUploaded))[0];
    if (!first?.blobUri) return NextResponse.json({ error: 'No design photo for this frame' }, { status: 404 });
    const res = NextResponse.redirect(first.blobUri, 302);
    res.headers.set('Cache-Control', 'private, no-store');
    return res;
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 502 });
  }
}

import { NextRequest, NextResponse } from 'next/server';
import { requirePreviewAccess } from '@/lib/previewAccess';
import { getAccess } from '@/lib/routeAccess';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/errorMessage';
import { retryDropped } from '@/lib/retryDropped';
import { FLAGS, VERDICTS, type FlagKey, type Verdict } from '@/lib/projectFlags';
import { OWNED_STATUSES } from '@/lib/statusOwnership';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// ── POST /api/preview/status-ownership/reviews ───────────────────────────────
// Marks a project in "Needs review" as fine, or excludes it, for the reason
// and status shown.
// Body: { id, verdict, flag, status }, where id is the orderProductUuid
export async function POST(req: NextRequest) {
  const denied = await requirePreviewAccess();
  if (denied) return denied;
  const access = await getAccess();
  if (access instanceof NextResponse) return access;

  const body = await req.json().catch(() => null) as { id?: unknown; verdict?: unknown; flag?: unknown; status?: unknown } | null;
  const { id, verdict, flag, status } = body ?? {};
  if (typeof id !== 'string' || !UUID.test(id)
    || !VERDICTS.includes(verdict as Verdict)
    || typeof flag !== 'string' || !Object.hasOwn(FLAGS, flag) || FLAGS[flag as FlagKey].action !== 'review'
    || typeof status !== 'string' || !OWNED_STATUSES.has(status)) {
    return NextResponse.json({ error: 'Unknown project, decision, reason or status' }, { status: 400 });
  }
  const at = new Date().toISOString();
  try {
    await retryDropped(async () => {
      const { error } = await supabase.from('pf_project_reviews').upsert({
        order_product_uuid: id, verdict, flag, status, cleared_by: access.userId, cleared_by_name: access.name, cleared_at: at,
      }, { onConflict: 'order_product_uuid' });
      if (error) throw error;
    });
    return NextResponse.json({ decision: { verdict, by: access.name, at } });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

// ── DELETE /api/preview/status-ownership/reviews?id=<orderProductUuid> ───────
// Undoes it: the project goes back to "Needs review".
export async function DELETE(req: NextRequest) {
  const denied = await requirePreviewAccess();
  if (denied) return denied;
  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!UUID.test(id)) return NextResponse.json({ error: 'Unknown project' }, { status: 400 });
  try {
    await retryDropped(async () => {
      const { error } = await supabase.from('pf_project_reviews').delete().eq('order_product_uuid', id);
      if (error) throw error;
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

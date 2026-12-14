import { NextRequest, NextResponse } from 'next/server';
import { auth, currentUser } from '@clerk/nextjs/server';
import { parsePlanWorkbook } from '@/lib/supplyPoPlan';
import { KEYS, access, writeSetting } from '@/lib/supplyPoData';

// ── POST /api/supply-po/plan ─────────────────────────────────────────────────
// Upload the "Supply PO Plan – UT + GA 12-month options" workbook (.xlsx,
// multipart field "file"). Saves its Design Forecast weeks and the median
// Unit cost per SKU from Recommended PO Lines; replaces the previous upload.
export async function POST(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const acc = await access(userId);
  if (!acc.canEdit('Utah') && !acc.canEdit('Georgia')) return NextResponse.json({ error: 'You don\'t have permission to upload the plan' }, { status: 403 });

  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) return NextResponse.json({ error: 'Attach the plan workbook as "file"' }, { status: 400 });
  if (file.size > 20 * 1024 * 1024) return NextResponse.json({ error: 'That file is over 20 MB' }, { status: 400 });

  try {
    const user = await currentUser();
    const plan = parsePlanWorkbook(await file.arrayBuffer(), {
      fileName: file.name,
      uploadedBy: user?.fullName || user?.primaryEmailAddress?.emailAddress || 'dashboard user',
    });
    await writeSetting('Global', KEYS.plan, plan, userId);
    return NextResponse.json({
      fileName: plan.fileName, uploadedAt: plan.uploadedAt, uploadedBy: plan.uploadedBy,
      weeks: plan.forecast.length, firstWeek: plan.forecast[0]?.weekOf ?? null,
      lastWeek: plan.forecast[plan.forecast.length - 1]?.weekOf ?? null, skus: Object.keys(plan.prices).length,
    });
  } catch (e) {
    return NextResponse.json({ error: `Couldn't read the plan: ${e instanceof Error ? e.message : e}` }, { status: 400 });
  }
}

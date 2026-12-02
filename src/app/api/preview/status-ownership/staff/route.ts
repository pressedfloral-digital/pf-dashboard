import { NextRequest, NextResponse } from 'next/server';
import { requirePreviewAccess } from '@/lib/previewAccess';
import { pfPost } from '@/lib/pf-api';
import { OWNED_STATUSES, staffForStatus, type StaffFields } from '@/lib/statusOwnership';

export const maxDuration = 60;

// Who's assigned to each project in one status, for the drill-down. Looked
// up only when a status is opened, since it's one API search per order.
const MAX_ORDERS = 400;
const BATCH = 50;

export async function POST(req: NextRequest) {
  const denied = await requirePreviewAccess();
  if (denied) return denied;

  const body = await req.json().catch(() => null) as { status?: string; nums?: unknown } | null;
  const status = body?.status;
  if (!status || !OWNED_STATUSES.has(status)) {
    return NextResponse.json({ error: 'Unknown status' }, { status: 400 });
  }
  const nums = Array.isArray(body?.nums)
    ? [...new Set(body.nums.filter((n): n is string => typeof n === 'string' && /^[\w-]{1,32}$/.test(n)))].slice(0, MAX_ORDERS)
    : [];

  const staff: Record<string, string> = {};
  for (let i = 0; i < nums.length; i += BATCH) {
    const batch = nums.slice(i, i + BATCH);
    const results = await Promise.all(batch.map(num =>
      pfPost<{ items?: StaffFields[] }>('/OrderProducts/Search', {
        searchTerm: num, pageNumber: 1, pageSize: 1, workflowFamily: 'frames',
      }).catch(() => null),
    ));
    results.forEach((data, j) => {
      const item = data?.items?.[0];
      if (item) staff[batch[j]] = staffForStatus(item, status);
    });
  }

  return NextResponse.json({ staff });
}

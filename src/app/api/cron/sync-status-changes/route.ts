import { NextRequest, NextResponse } from 'next/server';
import { syncStatusChanges } from '@/lib/statusChanges';
import { hasBearerSecret } from '@/lib/bearerSecret';
import { errorMessage } from '@/lib/errorMessage';

export const maxDuration = 300;

// No new page starts after the budget; the first copy resumes next run.
const BUDGET_MS = 240_000;

// ── GET /api/cron/sync-status-changes ────────────────────────────────────────
// Copies status changes from the PF API into pf_status_changes, for days in
// status on the Preview tab. Runs every 30 minutes.
export async function GET(req: NextRequest) {
  if (!hasBearerSecret(req.headers.get('authorization'), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    return NextResponse.json(await syncStatusChanges(BUDGET_MS));
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

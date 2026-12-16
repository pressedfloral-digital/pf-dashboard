import { NextRequest, NextResponse } from 'next/server';
import { syncShopifyChecks } from '@/lib/shopifyChecks';
import { hasBearerSecret } from '@/lib/bearerSecret';
import { errorMessage } from '@/lib/errorMessage';

export const maxDuration = 300;

// No new lookup starts after the budget; what is left goes first next run.
const BUDGET_MS = 240_000;

// ── GET /api/cron/sync-shopify-checks ───────────────────────────────────────────────────────────────────────────────
// Saves what Shopify says about every active order into
// pf_shopify_order_checks, for the Preview tab's flags. Runs every 4 hours.
export async function GET(req: NextRequest) {
  if (!hasBearerSecret(req.headers.get('authorization'), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    return NextResponse.json(await syncShopifyChecks(BUDGET_MS));
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

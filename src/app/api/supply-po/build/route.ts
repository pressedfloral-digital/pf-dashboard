import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { buildCycle, targetFor, LOCATIONS, type Location, type LocationInput } from '@/lib/supplyPo';
import {
  loadSettings, loadTargets, loadPlan, loadAdjustments, loadQueue, loadSupplyInventory, type SupplyInventory,
} from '@/lib/supplyPoData';

export const maxDuration = 300;

interface Body {
  poDate:       string;          // YYYY-MM-DD
  cycleTarget?: number | null;   // override of the curve's target
  utahTarget?:  number | null;   // override of the location split (Georgia gets the rest)
}

// ── POST /api/supply-po/build ────────────────────────────────────────────────
// Builds both locations' Supply POs for a PO date from live Katana stock, the
// Inventory tab's last saved Design schedule, the uploaded plan sheet and the
// manual adjustments. Read-only: nothing is saved and nothing goes to Katana.
export async function POST(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  let body: Body;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.poDate ?? '')) return NextResponse.json({ error: 'poDate must be YYYY-MM-DD' }, { status: 400 });

  try {
    const [settings, { targets }, plan] = await Promise.all([loadSettings(), loadTargets(), loadPlan()]);
    const planTarget = targetFor(targets, body.poDate);
    const override = body.cycleTarget !== undefined && body.cycleTarget !== null && Number.isFinite(Number(body.cycleTarget));
    if (!planTarget && !override) {
      return NextResponse.json({ error: `No spending target on or before ${body.poDate}. Enter a cycle target.` }, { status: 400 });
    }
    const cycleTarget = override ? Number(body.cycleTarget) : planTarget!.target;

    const locations = {} as Record<Location, LocationInput>;
    const katana = {} as Record<Location, SupplyInventory>;
    const queueAsOf = {} as Record<Location, string>;
    const noDesigned: Location[] = [];
    for (const loc of LOCATIONS) {
      const queue = await loadQueue(loc);
      if (!queue) {
        return NextResponse.json({ error: `No saved Design schedule for ${loc} yet. Open Inventory → ${loc} once so it builds, then try again.` }, { status: 409 });
      }
      // One location at a time: the catalog pages are cached, so the second
      // load only fetches that location's stock (Katana allows 60 req/min).
      katana[loc] = await loadSupplyInventory(loc);
      locations[loc] = {
        inventory: katana[loc].inventory, queue: queue.rows, adjustments: await loadAdjustments(loc), knownSkus: katana[loc].knownSkus,
        designed: queue.designed ?? [],
      };
      if (!queue.designed) noDesigned.push(loc);
      queueAsOf[loc] = queue.generatedAt;
    }

    const result = buildCycle({
      poDate: body.poDate, cycleTarget, utahTarget: body.utahTarget ?? null,
      locations, forecast: plan?.forecast ?? [], planPrices: plan?.prices ?? {}, settings,
    });

    // Katana's own price per stock unit, which the Draft will carry.
    const katanaPrices = Object.fromEntries(LOCATIONS.map(loc => [loc, Object.fromEntries(
      [...result.locations[loc].lines].map(l => [l.sku, katana[loc].variants[l.sku]?.purchasePrice ?? 0]),
    )]));

    return NextResponse.json({
      result,
      planTarget,
      katanaPrices,
      asOf: {
        katana: Object.fromEntries(LOCATIONS.map(l => [l, katana[l].loadedAt])),
        queue: queueAsOf,
        plan: plan ? { fileName: plan.fileName, uploadedAt: plan.uploadedAt } : null,
      },
      warnings: [
        ...(plan ? [] : ['No plan sheet uploaded: no forecast top-up past the queue, and prices fall back to Katana average cost.']),
        ...noDesigned.map(l => `${l}'s saved schedule predates designed-piece tracking, so designed, not-shipped frames aren't subtracted from stock. Reload ${l} on the Inventory tab and rebuild.`),
      ],
    });
  } catch (e) {
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 502 });
  }
}

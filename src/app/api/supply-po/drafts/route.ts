import { NextRequest, NextResponse } from 'next/server';
import { auth, currentUser } from '@clerk/nextjs/server';
import { supabase } from '@/lib/supabase';
import { nextPurchaseOrderNumber, createDraftPurchaseOrder, type NewPurchaseOrder, type NewPurchaseOrderRow } from '@/lib/katana';
import { GROUPS, overCap, addWeeksIso, BS, INLINE, SUPPLIED_WITH_FRAME, type Location, type Supplier } from '@/lib/supplyPo';
import { access, loadSettings, loadSupplyInventory, type SupplyInventory } from '@/lib/supplyPoData';

export const maxDuration = 120;

interface LineIn { location: Location; sku: string; orderFrom: Supplier; qty: number; unit: number }

interface Body {
  poDate:       string;
  dryRun:       boolean;
  cycleTarget:  number;
  planTarget:   number | null;
  approvedOverTarget?: boolean;
  allowSecondRun?:     boolean;   // a cycle was already created for this PO date
  lines:        LineIn[];
  inputs?:      unknown;          // split, adjustments, data timestamps — saved with the run
}

const round4 = (n: number) => Math.round(n * 10000) / 10000;

// Katana's purchase_uom is at most 7 characters.
const uomOk = (u: string | null | undefined) => !!u && u.length <= 7;

// ── POST /api/supply-po/drafts ───────────────────────────────────────────────
// One Katana purchase order per location × supplier with lines, always as a
// DRAFT (createDraftPurchaseOrder refuses anything Katana doesn't keep as a
// Draft). Nothing is sent to a supplier. dryRun returns the exact payloads
// without calling Katana's create endpoint. Admins only.
export async function POST(req: NextRequest) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const acc = await access(userId);
  if (!acc.isAdmin) return NextResponse.json({ error: 'Only admins can create Katana Drafts' }, { status: 403 });

  let body: Body;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.poDate ?? '')) return NextResponse.json({ error: 'poDate must be YYYY-MM-DD' }, { status: 400 });
  const cycleTarget = Number(body.cycleTarget);
  if (!(cycleTarget >= 0)) return NextResponse.json({ error: 'cycleTarget is required' }, { status: 400 });
  const lines = (body.lines ?? []).filter(l =>
    (l.location === 'Utah' || l.location === 'Georgia') && (l.orderFrom === BS || l.orderFrom === INLINE)
    && typeof l.sku === 'string' && Number.isInteger(Number(l.qty)) && Number(l.qty) > 0);
  if (!lines.length) return NextResponse.json({ error: 'No lines with a quantity' }, { status: 400 });
  const bundled = lines.filter(l => SUPPLIED_WITH_FRAME.has(l.sku)).map(l => l.sku);
  if (bundled.length) {
    return NextResponse.json({ error: `${[...new Set(bundled)].join(', ')} ships with the frames and is never ordered on its own. Rebuild the cycle.` }, { status: 400 });
  }

  const settings = await loadSettings();
  const total = lines.reduce((t, l) => t + Number(l.qty) * (Number(l.unit) || 0), 0);
  if (overCap(total, cycleTarget, settings.overshootPct) && !body.approvedOverTarget) {
    return NextResponse.json({
      error: `This cycle is $${Math.round(total).toLocaleString()} against a $${Math.round(cycleTarget).toLocaleString()} target. Approve going over the target first.`,
      needsApproval: true,
    }, { status: 409 });
  }

  if (!body.dryRun && !body.allowSecondRun) {
    const { data: prior } = await supabase.from('supply_po_runs').select('id, katana_pos').eq('kind', 'cycle').eq('po_date', body.poDate).limit(1);
    if (prior?.length) {
      return NextResponse.json({ error: `Drafts were already created for the ${body.poDate} cycle. Confirm to create another set.`, alreadyCreated: true }, { status: 409 });
    }
  }

  try {
    const user = await currentUser();
    const who = user?.fullName || user?.primaryEmailAddress?.emailAddress || 'dashboard user';
    const katana: Partial<Record<Location, SupplyInventory>> = {};

    // Build every payload first, so a bad SKU stops the run before anything is created.
    const pos: { group: string; label: string; estTotal: number; payload: Omit<NewPurchaseOrder, 'order_no'> & { supplierName: string } }[] = [];
    for (const g of GROUPS) {
      const ls = lines.filter(l => l.location === g.location && l.orderFrom === g.supplier).sort((a, b) => a.sku.localeCompare(b.sku));
      if (!ls.length) continue;
      const k = katana[g.location] ??= await loadSupplyInventory(g.location);
      const supplierId = k.supplierIds[g.supplier];
      if (!supplierId) throw new Error(`No Katana supplier named ${g.supplier}`);
      const arrival = `${addWeeksIso(body.poDate, settings.actualLeadWeeks[g.supplier])}T12:00:00.000Z`;
      const rows: NewPurchaseOrderRow[] = ls.map(l => {
        const v = k.variants[l.sku];
        if (!v) throw new Error(`${l.sku} isn't a ${g.location} Katana item from Border and Square or InLine Ovals`);
        // Katana's price per stock unit; our estimate only if Katana has none.
        const price = v.purchasePrice > 0 ? v.purchasePrice : Number(l.unit) || 0;
        if (v.purchaseUom && v.conversion) {
          return {
            variant_id: v.variantId, quantity: Math.ceil(Number(l.qty) / v.conversion),
            price_per_unit: round4(price * v.conversion), purchase_uom: v.purchaseUom, purchase_uom_conversion_rate: v.conversion, arrival_date: arrival,
          };
        }
        return {
          variant_id: v.variantId, quantity: Number(l.qty), price_per_unit: round4(price),
          ...(uomOk(v.uom) ? { purchase_uom: v.uom } : {}), arrival_date: arrival,
        };
      });
      pos.push({
        group: g.key, label: g.label, estTotal: ls.reduce((t, l) => t + Number(l.qty) * (Number(l.unit) || 0), 0),
        payload: {
          supplierName: g.supplier, supplier_id: supplierId, location_id: k.locationId, expected_arrival_date: arrival,
          additional_info: `DRAFT from the Department Dashboard Supply PO Builder, ${g.label}, cycle PO date ${body.poDate} `
            + `(cycle target $${Math.round(cycleTarget).toLocaleString()}). Built by ${who} on ${new Date().toISOString().slice(0, 10)}. Review before sending.`,
          purchase_order_rows: rows,
        },
      });
    }

    const katanaTotal = (p: (typeof pos)[number]) => p.payload.purchase_order_rows.reduce((t, r) => t + r.quantity * r.price_per_unit, 0);

    if (body.dryRun) {
      return NextResponse.json({
        dryRun: true,
        pos: pos.map(p => ({ group: p.group, label: p.label, estTotal: p.estTotal, katanaTotal: katanaTotal(p), payload: { ...p.payload, status: 'DRAFT' } })),
      });
    }

    let n = await nextPurchaseOrderNumber();
    const created: { id: number; order_no: string; group: string; katana_total: number | null }[] = [];
    let failure: string | null = null;
    for (const p of pos) {
      const { supplierName, ...rest } = p.payload;
      const location = GROUPS.find(g => g.key === p.group)!.location;
      try {
        const po = await createDraftPurchaseOrder({ ...rest, order_no: `PO-${n++} ${supplierName} ${location}` });
        created.push({ id: po.id, order_no: po.order_no, group: p.group, katana_total: po.total ?? null });
      } catch (e) {
        failure = `${p.label}: ${e instanceof Error ? e.message : e}`;
        break;
      }
    }

    const byGroup = Object.fromEntries(pos.map(p => [p.group, Math.round(p.estTotal * 100) / 100]));
    let recordError: string | null = null;
    if (created.length) {
      const { error } = await supabase.from('supply_po_runs').insert({
        kind: 'cycle', po_date: body.poDate, plan_target: body.planTarget, cycle_target: cycleTarget,
        total: Math.round(pos.filter(p => created.some(c => c.group === p.group)).reduce((t, p) => t + p.estTotal, 0) * 100) / 100,
        by_group: byGroup, katana_pos: created, inputs: body.inputs ?? null,
        lines: lines.filter(l => created.some(c => GROUPS.find(g => g.key === c.group && g.location === l.location && g.supplier === l.orderFrom))),
        note: failure ? `Partial: ${failure}` : null, created_by: who,
      });
      if (error) recordError = error.message;
    }

    return NextResponse.json({ created, failure, recordError }, { status: failure && !created.length ? 502 : 200 });
  } catch (e) {
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 502 });
  }
}

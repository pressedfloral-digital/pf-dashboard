// Server-side loaders for the Supply PO Builder: Katana stock per location,
// the Inventory tab's last saved Design schedule (the same rows as its CSV),
// and the builder's saved settings, targets, adjustments and plan sheet.

import { supabase } from './supabase';
import { loadKatana, type KatanaData } from './katana';
import { sizeLabel, type QueueLine } from './designInventory';
import { loadSnapshot } from './inventorySnapshots';
import {
  BS, INLINE, DEFAULT_SETTINGS, SEED_TARGETS,
  type Adjustment, type InvItem, type Location, type QueueRow, type Settings, type Supplier,
} from './supplyPo';
import type { PlanData } from './supplyPoPlan';

// ── schedule_settings keys ───────────────────────────────────────────────────

export const KEYS = {
  settings:    'supplyPoSettings',     // Global
  targets:     'supplyPoTargets',      // Global
  plan:        'supplyPoPlan',         // Global
  adjustments: 'supplyPoAdjustments',  // per location
} as const;

async function readSetting<T>(location: string, key: string): Promise<T | null> {
  const { data, error } = await supabase.from('schedule_settings').select('value')
    .eq('location', location).eq('key', key).maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.value as T) ?? null;
}

export async function writeSetting(location: string, key: string, value: unknown, userId: string): Promise<void> {
  const { error } = await supabase.from('schedule_settings').upsert(
    { location, key, value, updated_by: userId, updated_at: new Date().toISOString() },
    { onConflict: 'location,key' },
  );
  if (error) throw new Error(error.message);
}

export async function loadSettings(): Promise<Settings> {
  const saved = await readSetting<Partial<Settings>>('Global', KEYS.settings);
  return {
    ...DEFAULT_SETTINGS, ...saved,
    planningLeadWeeks: { ...DEFAULT_SETTINGS.planningLeadWeeks, ...saved?.planningLeadWeeks },
    actualLeadWeeks:   { ...DEFAULT_SETTINGS.actualLeadWeeks, ...saved?.actualLeadWeeks },
  };
}

export async function loadTargets(): Promise<{ targets: { date: string; target: number }[]; edited: boolean }> {
  const saved = await readSetting<{ date: string; target: number }[]>('Global', KEYS.targets);
  return saved?.length ? { targets: saved, edited: true } : { targets: SEED_TARGETS, edited: false };
}

export const loadPlan = () => readSetting<PlanData>('Global', KEYS.plan);

export async function loadAdjustments(location: Location): Promise<Adjustment[]> {
  return (await readSetting<Adjustment[]>(location, KEYS.adjustments)) ?? [];
}

// ── Permissions ──────────────────────────────────────────────────────────────

export interface Access { isAdmin: boolean; canEdit: (location: Location) => boolean }

export async function access(userId: string): Promise<Access> {
  const { data: profile } = await supabase.from('user_profiles').select('role, location').eq('clerk_user_id', userId).single();
  const isAdmin = profile?.role === 'admin';
  return {
    isAdmin,
    // Same rule as the Inventory tab's order list and Katana PO button.
    canEdit: loc => isAdmin || ((profile?.role === 'general_manager' || profile?.role === 'manager') && profile?.location === loc),
  };
}

// ── Katana ───────────────────────────────────────────────────────────────────

export function supplierOf(name: string | null | undefined): Supplier | null {
  const n = (name ?? '').trim();
  if (/^border\s*(and|&)\s*square/i.test(n)) return BS;
  if (/^in\s*line\s*oval/i.test(n)) return INLINE;
  return null;
}

export interface VariantMeta {
  variantId:   number;
  uom:         string;
  purchaseUom: string | null;
  conversion:  number | null;   // stock units per purchase unit
  purchasePrice: number;        // Katana's price per stock unit
}

export interface SupplyInventory {
  inventory:  InvItem[];
  knownSkus:  string[];
  variants:   Record<string, VariantMeta>;
  locationId: number;
  supplierIds: Partial<Record<Supplier, number>>;
  loadedAt:   string;
}

export function toSupplyInventory(k: KatanaData): SupplyInventory {
  const supplierName = new Map(k.suppliers.map(s => [s.id, s.name]));
  const stock = new Map(k.stock.filter(s => s.location_id === k.locationId).map(s => [s.variant_id, s]));
  const inventory: InvItem[] = [];
  const knownSkus: string[] = [];
  const variants: Record<string, VariantMeta> = {};
  for (const item of [...k.materials, ...k.products]) {
    if (item.deleted_at || item.archived_at) continue;
    const supplier = supplierOf(item.default_supplier_id ? supplierName.get(item.default_supplier_id) : null);
    for (const v of item.variants) {
      const sku = v.sku?.trim();
      if (!sku) continue;
      knownSkus.push(sku);
      if (!supplier || variants[sku]) continue;
      const s = stock.get(v.id);
      const conversion = Number(item.purchase_uom_conversion_rate);
      variants[sku] = {
        variantId: v.id, uom: item.uom,
        purchaseUom: item.purchase_uom && conversion > 0 ? item.purchase_uom : null,
        conversion: item.purchase_uom && conversion > 0 ? conversion : null,
        purchasePrice: Number(v.purchase_price ?? 0),
      };
      inventory.push({
        sku, supplier,
        name: [item.name, v.config_attributes.map(a => a.config_value).join(' / ')].filter(Boolean).join(' · '),
        variantId: v.id,
        inStock:  Number(s?.quantity_in_stock ?? 0) || 0,
        expected: Number(s?.quantity_expected ?? 0) || 0,
        safety:   Number(s?.safety_stock_level ?? 0) || 0,
        avgCost:  Number(s?.average_cost ?? 0) || 0,
      });
    }
  }
  const supplierIds: Partial<Record<Supplier, number>> = {};
  for (const s of k.suppliers) { const sup = supplierOf(s.name); if (sup && !supplierIds[sup]) supplierIds[sup] = s.id; }
  return { inventory, knownSkus, variants, locationId: k.locationId, supplierIds, loadedAt: new Date().toISOString() };
}

export async function loadSupplyInventory(location: Location): Promise<SupplyInventory> {
  return toSupplyInventory(await loadKatana(location));
}

// ── Design queue (the Inventory tab's saved schedule) ────────────────────────

interface SnapshotShape {
  generatedAt: string;
  weeks: { weekOf: string; lines: QueueLine[] }[];
  // Already designed, not shipped. Absent on copies saved before the
  // Inventory tab tracked them.
  designedLines?: QueueLine[];
}

function toRow(l: QueueLine, designWeek: string): QueueRow {
  return {
    designWeek,
    orderNumber:  l.orderNumber,
    product:      l.product,
    shape:        l.shape,
    size:         l.materials?.sizeLabel ?? sizeLabel(l),
    color:        l.finish,
    otherOptions: l.options,
    backing:      l.materials?.backing ?? '',
    glass:        l.materials?.glass ?? '',
    intakeDate:   l.intakeDate,
    intakeSource: l.intakeSource === 'bouquetReceived' ? 'Bouquet received' : 'Event date (est.)',
  };
}

// The same columns the Inventory tab's "Download CSV" writes. A product with
// no backing/glass is "N/A" there, which the reference read as empty.
export function queueRows(snapshot: SnapshotShape): QueueRow[] {
  return snapshot.weeks.flatMap(w => w.lines.map(l => toRow(l, w.weekOf)));
}

export interface SavedQueue {
  rows:        QueueRow[];
  // Designed, not-shipped pieces whose parts come out of Katana stock;
  // null when the saved copy predates them.
  designed:    QueueRow[] | null;
  generatedAt: string;
}

export async function loadQueue(location: Location): Promise<SavedQueue | null> {
  const snap = await loadSnapshot<SnapshotShape>(location);
  if (!snap?.weeks) return null;
  return {
    rows: queueRows(snap),
    designed: snap.designedLines ? snap.designedLines.map(l => toRow(l, '')) : null,
    generatedAt: snap.generatedAt,
  };
}

// ── Run history ──────────────────────────────────────────────────────────────

export interface RunRecord {
  id:           string;
  kind:         'cycle' | 'manual_cycle' | 'off_cycle';
  po_date:      string;
  plan_target:  number | null;
  cycle_target: number | null;
  total:        number;
  by_group:     Record<string, number>;
  katana_pos:   { id: number; order_no: string; group: string; katana_total: number | null }[];
  note:         string | null;
  created_by:   string;
  created_at:   string;
}

export async function loadRuns(): Promise<{ runs: RunRecord[]; error: string | null }> {
  const { data, error } = await supabase.from('supply_po_runs')
    .select('id, kind, po_date, plan_target, cycle_target, total, by_group, katana_pos, note, created_by, created_at')
    .order('po_date', { ascending: false }).order('created_at', { ascending: false }).limit(200);
  if (error) return { runs: [], error: error.message };
  return { runs: (data ?? []).map(r => ({ ...r, total: Number(r.total), plan_target: r.plan_target === null ? null : Number(r.plan_target), cycle_target: r.cycle_target === null ? null : Number(r.cycle_target) })) as RunRecord[], error: null };
}

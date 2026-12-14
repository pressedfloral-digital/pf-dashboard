import { NextRequest, NextResponse } from 'next/server';
import { getAccess, forbidden } from '@/lib/routeAccess';

// GET /api/katana/inventory-items[?category=Component%20-%20Resin]
// Every active Katana material and product as a flat list of names, used to
// suggest items in the Resin "Mess-ups" inventory field so everyone logs the
// same item names Katana uses. Server-side only — the API key never reaches
// the browser. Same key names as src/lib/katana.ts.
//
// Katana caps pages at 250 rows and allows 60 requests a minute, so the
// result is cached for an hour.

const KATANA_URL = 'https://api.katanamrp.com/v1';
const PAGE_SIZE = 250;
const REVALIDATE = 3600;

interface RawVariant { sku: string | null; config_attributes?: { config_name: string; config_value: string }[] }
interface RawItem {
  name: string;
  uom: string;
  category_name: string | null;
  archived_at: string | null;
  deleted_at: string | null;
  variants?: RawVariant[];
}

export interface InventoryItemOption {
  name:     string;          // "Heart mold (Large)" — item name plus variant options
  uom:      string;          // Katana unit of measure, e.g. "oz", "pcs"
  category: string | null;
  kind:     'material' | 'product';
}

async function getAll(path: string, key: string): Promise<RawItem[]> {
  const rows: RawItem[] = [];
  for (let page = 1; page <= 40; page++) {
    const res = await fetch(`${KATANA_URL}${path}?limit=${PAGE_SIZE}&page=${page}`, {
      headers: { Authorization: `Bearer ${key}` },
      next: { revalidate: REVALIDATE },
    });
    if (!res.ok) throw new Error(`Katana GET ${path} → ${res.status}`);
    const json = await res.json() as { data?: RawItem[] };
    rows.push(...(json.data ?? []));
    let totalPages = 1;
    try { totalPages = Number(JSON.parse(res.headers.get('x-pagination') ?? '{}').total_pages) || 1; } catch {}
    if (page >= totalPages) break;
  }
  return rows;
}

function toOptions(items: RawItem[], kind: 'material' | 'product'): InventoryItemOption[] {
  const out: InventoryItemOption[] = [];
  for (const item of items) {
    if (item.archived_at || item.deleted_at) continue;
    const variants = item.variants ?? [];
    const labelled = variants
      .map(v => (v.config_attributes ?? []).map(c => c.config_value).filter(Boolean).join(' / '))
      .filter(Boolean);
    if (labelled.length === 0) {
      out.push({ name: item.name.trim(), uom: item.uom, category: item.category_name, kind });
    } else {
      for (const opt of labelled) out.push({ name: `${item.name.trim()} (${opt})`, uom: item.uom, category: item.category_name, kind });
    }
  }
  return out;
}

export async function GET(req: NextRequest) {
  const access = await getAccess();
  if (access instanceof NextResponse) return access;
  if (!access.permissions.canViewScheduling) return forbidden('You don\'t have access to Scheduling');

  const key = process.env.KATANA_API_KEY ?? process.env.Katana_Inventory_API_KEY;
  if (!key) return NextResponse.json({ items: [], configured: false });

  const category = (req.nextUrl.searchParams.get('category') ?? '').trim().toLowerCase();

  try {
    const materials = await getAll('/materials', key);
    const products  = await getAll('/products', key);
    const seen = new Set<string>();
    const items = [...toOptions(materials, 'material'), ...toOptions(products, 'product')]
      // Optional exact Katana category filter (case-insensitive), e.g. the
      // Resin Mess-ups tab only offers "Component - Resin" items.
      .filter(i => !category || (i.category ?? '').trim().toLowerCase() === category)
      .filter(i => {
        const k = i.name.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return NextResponse.json({ items, configured: true });
  } catch (e) {
    return NextResponse.json({ items: [], configured: true, error: String(e) }, { status: 502 });
  }
}

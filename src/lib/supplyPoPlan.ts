// Reads the "Supply PO Plan – UT + GA 12-month options" workbook (uploaded
// as .xlsx) into what the Supply PO Builder needs:
//  - Design Forecast: planned Utah / Georgia lines per week
//  - Recommended PO Lines: median Unit cost per SKU (the price list)
// The spending targets are seeded separately (SEED_TARGETS) and edited on the
// page, so the 12-Month Options tab isn't read here.

import * as XLSX from 'xlsx';
import type { ForecastWeek } from './supplyPo.ts';

export interface PlanData {
  forecast:   ForecastWeek[];
  prices:     Record<string, number>;
  fileName:   string;
  uploadedAt: string;
  uploadedBy: string;
}

type Cell = string | number | Date | null | undefined;

function isoDate(v: Cell): string | null {
  if (v instanceof Date) return new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate())).toISOString().slice(0, 10);
  if (typeof v === 'number') {
    const d = XLSX.SSF.parse_date_code(v);
    return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : null;
  }
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
  }
  return null;
}

const num = (v: Cell): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[$,]/g, ''));
  return Number.isFinite(n) ? n : null;
};

// Rows of a sheet starting at the first row that has every `need` header.
function table(wb: XLSX.WorkBook, sheet: string, need: string[]): Record<string, Cell>[] {
  const name = wb.SheetNames.find(n => n.trim().toLowerCase() === sheet.toLowerCase());
  if (!name) throw new Error(`The plan workbook has no "${sheet}" tab`);
  const rows = XLSX.utils.sheet_to_json<Cell[]>(wb.Sheets[name], { header: 1, raw: true, defval: null });
  const h = rows.findIndex(r => need.every(n => r.some(c => typeof c === 'string' && c.trim() === n)));
  if (h < 0) throw new Error(`"${sheet}" needs columns: ${need.join(', ')}`);
  const headers = rows[h].map(c => (typeof c === 'string' ? c.trim() : ''));
  return rows.slice(h + 1).map(r => Object.fromEntries(headers.map((k, i) => [k, r[i]])));
}

export function parsePlanWorkbook(buf: ArrayBuffer | Buffer, meta: { fileName: string; uploadedBy: string }): PlanData {
  const wb = XLSX.read(buf, { type: buf instanceof ArrayBuffer ? 'array' : 'buffer', cellDates: true });

  const forecast: ForecastWeek[] = [];
  for (const r of table(wb, 'Design Forecast', ['Week of', 'Utah lines', 'Georgia lines'])) {
    const weekOf = isoDate(r['Week of']);
    if (!weekOf) continue;
    forecast.push({ weekOf, Utah: num(r['Utah lines']), Georgia: num(r['Georgia lines']) });
  }
  if (!forecast.length) throw new Error('"Design Forecast" has no weeks');

  const bySku = new Map<string, number[]>();
  for (const r of table(wb, 'Recommended PO Lines', ['SKU', 'Unit cost'])) {
    const sku = typeof r.SKU === 'string' ? r.SKU.trim() : r.SKU != null ? String(r.SKU) : '';
    const cost = num(r['Unit cost']);
    if (!sku || cost === null) continue;
    bySku.set(sku, [...(bySku.get(sku) ?? []), cost]);
  }
  const prices: Record<string, number> = {};
  bySku.forEach((v, sku) => {
    const s = [...v].sort((a, b) => a - b), m = Math.floor(s.length / 2);
    prices[sku] = s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  });

  return { forecast, prices, fileName: meta.fileName, uploadedAt: new Date().toISOString(), uploadedBy: meta.uploadedBy };
}

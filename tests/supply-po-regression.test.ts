// Regression: reproduce the Dec 3, 2026 cycle built by hand with the Python
// reference (boutonnieres excluded, original settings).
//
// Put these in tests/fixtures/supply-po-dec3/ (gitignored: real stock data):
//   utah-queue.csv, georgia-queue.csv        Inventory tab "Download CSV" from Dec 3
//   utah-katana.xlsx, georgia-katana.xlsx    Katana InventoryItems exports from Dec 3
//   plan.xlsx                                the Supply PO Plan workbook used then
// The test skips until they're there.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import {
  buildCycle, buildTimeline, groupLines, DEFAULT_SETTINGS, BS, INLINE,
  type QueueRow, type InvItem, type LocationInput, type Location, type Settings,
} from '../src/lib/supplyPo.ts';
import { parsePlanWorkbook } from '../src/lib/supplyPoPlan.ts';

const DIR = join(import.meta.dirname, 'fixtures', 'supply-po-dec3');
const FILES = ['utah-queue.csv', 'georgia-queue.csv', 'utah-katana.xlsx', 'georgia-katana.xlsx', 'plan.xlsx'];
const missing = FILES.filter(f => !existsSync(join(DIR, f)));
const skip = missing.length ? `fixtures missing in tests/fixtures/supply-po-dec3: ${missing.join(', ')}` : false;

// pandas reads '', 'N/A' and friends as NaN, which model.py's s() turns into ''.
const NA = new Set(['', 'N/A', 'NA', 'n/a', 'NaN', 'nan', 'null', 'NULL', '#N/A']);
const str = (v: unknown) => (v === null || v === undefined || NA.has(String(v).trim()) ? '' : String(v));
const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

function sheetRows(file: string): Record<string, unknown>[] {
  const buf = readFileSync(join(DIR, file));
  const wb = file.endsWith('.csv') ? XLSX.read(buf.toString('utf8'), { type: 'string', raw: true }) : XLSX.read(buf, { type: 'buffer' });
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true });
}

function queue(file: string): QueueRow[] {
  return sheetRows(file).map(r => ({
    designWeek: str(r['Design week']).slice(0, 10), orderNumber: str(r['Order #']), product: str(r['Product']),
    shape: str(r['Shape']), size: str(r['Size']), color: str(r['Moulding / Color']), otherOptions: str(r['Other options']),
    backing: str(r['Backing']), glass: str(r['Glass']), intakeDate: str(r['Intake date']).slice(0, 10), intakeSource: str(r['Intake date source']),
  }));
}

function katana(file: string): { inv: InvItem[]; known: string[] } {
  const rows = sheetRows(file);
  const known = rows.map(r => str(r['Variant code / SKU'])).filter(Boolean);
  const inv = rows
    .filter(r => r['Default supplier'] === BS || r['Default supplier'] === INLINE)
    .map(r => ({
      sku: str(r['Variant code / SKU']), name: str(r['Name'] ?? r['Item name'] ?? r['Variant code / SKU']), variantId: null,
      supplier: r['Default supplier'] as InvItem['supplier'],
      inStock: n(r['In stock']), expected: n(r['Expected']), safety: n(r['Safety stock']), avgCost: n(r['Average cost']),
    }));
  return { inv, known };
}

function loadLocation(loc: 'utah' | 'georgia'): LocationInput {
  const { inv, known } = katana(`${loc}-katana.xlsx`);
  return { inventory: inv, queue: queue(`${loc}-queue.csv`), adjustments: [], knownSkus: known };
}

// pandas sort_values(kind='quicksort') on the run-low dates: numpy's
// introsort argsort (unstable — ties land in a specific, non-input order),
// with NaT appended last in input order. Reproduces which tied lines the
// Python fill added first.
function numpyArgsort(v: number[]): number[] {
  const t = v.map((_, i) => i);
  const stack: [number, number, number][] = [];
  let pl = 0, pr = v.length - 1, cdepth = (Math.floor(Math.log2(Math.max(1, v.length)))) * 2;
  const sw = (a: number, b: number) => { const x = t[a]; t[a] = t[b]; t[b] = x; };
  for (;;) {
    if (cdepth < 0) throw new Error('heapsort fallback not ported');
    while (pr - pl > 15) {
      const pm = pl + ((pr - pl) >> 1);
      if (v[t[pm]] < v[t[pl]]) sw(pm, pl);
      if (v[t[pr]] < v[t[pm]]) sw(pr, pm);
      if (v[t[pm]] < v[t[pl]]) sw(pm, pl);
      const vp = v[t[pm]];
      let pi = pl, pj = pr - 1;
      sw(pm, pj);
      for (;;) {
        do pi++; while (v[t[pi]] < vp);
        do pj--; while (vp < v[t[pj]]);
        if (pi >= pj) break;
        sw(pi, pj);
      }
      sw(pi, pr - 1);
      cdepth--;
      if (pi - pl < pr - pi) { stack.push([pi + 1, pr, cdepth]); pr = pi - 1; }
      else { stack.push([pl, pi - 1, cdepth]); pl = pi + 1; }
    }
    for (let pi = pl + 1; pi <= pr; pi++) {
      const vi = t[pi], x = v[vi];
      let pj = pi;
      while (pj > pl && x < v[t[pj - 1]]) { t[pj] = t[pj - 1]; pj--; }
      t[pj] = vi;
    }
    const next = stack.pop();
    if (!next) break;
    [pl, pr, cdepth] = next;
  }
  return t;
}
const pandasOrder = (runLows: (string | null)[]) => {
  const idx = runLows.map((_, i) => i);
  const dated = idx.filter(i => runLows[i] !== null);
  return [...numpyArgsort(dated.map(i => Date.parse(runLows[i]!))).map(j => dated[j]), ...idx.filter(i => runLows[i] === null)];
};

const ORIGINAL: Partial<Settings> = { legacyHangingHardware: true, excludeBoutonnieres: true, fillFrom: 'cover4', overshootPct: null, firstFullWeek: '2027-01-04' };

test('Dec 3 cycle reproduces the hand-built POs', { skip }, () => {
  const plan = parsePlanWorkbook(readFileSync(join(DIR, 'plan.xlsx')), { fileName: 'plan.xlsx', uploadedBy: 'test' });
  const r = buildCycle({
    poDate: '2026-12-03', cycleTarget: 25907, bouquets: { Utah: 1143, Georgia: 1181 },
    locations: { Utah: loadLocation('utah'), Georgia: loadLocation('georgia') },
    forecast: plan.forecast, planPrices: plan.prices, settings: ORIGINAL, fillOrder: pandasOrder,
  });
  const groups = Object.fromEntries(groupLines([...r.locations.Utah.lines, ...r.locations.Georgia.lines]).map(g => [g.key, g]));
  const expect: Record<string, [number, number]> = { 'UT-BS': [12875, 43], 'GA-BS': [12364, 61], 'GA-IL': [1406, 3] };
  for (const [key, [total, lines]] of Object.entries(expect)) {
    const g = groups[key];
    assert.ok(Math.abs(g.total - total) <= 1, `${key} total ${g.total.toFixed(2)} vs ${total}`);
    assert.equal(g.lines.length, lines, `${key} lines`);
  }
  assert.equal(groups['UT-IL'].lines.length, 0);
  assert.ok(Math.abs(r.total - 26645) <= 1, `total ${r.total.toFixed(2)} vs 26645`);
  assert.equal(r.locations.Utah.cover, 20);
  assert.equal(r.locations.Georgia.cover, 16);
});

test('with boutonnieres, Georgia FC-RCT-68-SB has ~29 units of demand over 26 weeks', { skip }, () => {
  const plan = parsePlanWorkbook(readFileSync(join(DIR, 'plan.xlsx')), { fileName: 'plan.xlsx', uploadedBy: 'test' });
  const ga = loadLocation('georgia');
  const fc = new Map(plan.forecast.filter(f => f.Georgia !== null).map(f => [f.weekOf, f.Georgia as number]));
  const tl = buildTimeline(ga, new Set(ga.inventory.map(i => i.sku)), fc, '2026-11-30', { ...DEFAULT_SETTINGS, ...ORIGINAL, excludeBoutonnieres: false });
  const units = tl.cum.get('FC-RCT-68-SB')?.[25] ?? 0;
  assert.ok(Math.abs(units - 29) <= 3, `FC-RCT-68-SB 26-week demand ${units.toFixed(1)} vs ~29`);
});

export type { Location };

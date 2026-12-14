// Supply PO review → .xlsx: Summary, "Rush + needed soon", and one tab per
// location × supplier with lines. Line totals and subtotals are live
// formulas, and the Summary reads each tab's subtotal, so editing a quantity
// in Excel updates everything.

import * as XLSX from 'xlsx';
import { groupLines, type CycleResult, type Line } from './supplyPo';

type Row = (string | number | { f: string } | null)[];

function sheet(rows: Row[], widths: number[]): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet(rows.map(r => r.map(c => (c && typeof c === 'object' ? null : c))));
  rows.forEach((r, ri) => r.forEach((c, ci) => {
    if (c && typeof c === 'object') ws[XLSX.utils.encode_cell({ r: ri, c: ci })] = { t: 'n', f: c.f };
  }));
  ws['!cols'] = widths.map(wch => ({ wch }));
  return ws;
}

const quote = (name: string) => `'${name.replace(/'/g, "''")}'`;

export function exportSupplyPo(result: CycleResult, lines: Line[], opts: { planTarget: number | null; katanaPrices: Record<string, Record<string, number>> }): void {
  const wb = XLSX.utils.book_new();
  const groups = groupLines(lines).filter(g => g.lines.length);

  // One tab per PO. Columns: A SKU … I Qty, J Unit cost, K Line total.
  const subtotalRef: Record<string, string> = {};
  const head = ['SKU', 'Description', 'In stock (adj.)', 'Expected', 'Safety', 'Demand to arrival', 'Run-low', 'Flag', 'Qty', 'Unit cost', 'Line total', 'Katana unit price', 'Price source', 'Note'];
  for (const g of groups) {
    const rows: Row[] = [head];
    g.lines.forEach((l, i) => {
      const r = i + 2;
      rows.push([
        l.sku, l.name, l.inStock, l.expected, l.safety, l.demandToArrival, l.runLow ?? '', l.flag ?? '',
        l.qty, Math.round(l.unit * 10000) / 10000, { f: `I${r}*J${r}` },
        opts.katanaPrices[l.location]?.[l.sku] ?? '', l.priceSource,
        [l.moved ? 'InLine part ordered from B&S (4 wks cover)' : '', l.adjustment ? `adjusted ${l.adjustment > 0 ? '+' : ''}${l.adjustment}` : '', l.designedUse ? `${l.designedUse} in designed, not-shipped frames subtracted` : ''].filter(Boolean).join('; '),
      ]);
    });
    const last = g.lines.length + 1;
    rows.push([], ['Subtotal', '', '', '', '', '', '', '', { f: `SUM(I2:I${last})` }, '', { f: `SUM(K2:K${last})` }]);
    subtotalRef[g.key] = `${quote(g.label)}!K${last + 2}`;
    XLSX.utils.book_append_sheet(wb, sheet(rows, [22, 40, 10, 10, 8, 12, 12, 12, 8, 10, 12, 12, 16, 34]), g.label);
  }

  // Summary
  const s: Row[] = [
    ['Supply PO', result.poDate],
    ['Cycle target', result.cycleTarget],
    ['Plan target (curve)', opts.planTarget ?? ''],
    [],
    ['PO', 'Total', 'Lines'],
  ];
  const first = s.length + 1;
  for (const g of groups) s.push([g.label, { f: subtotalRef[g.key] }, g.lines.length]);
  const lastRow = s.length;
  s.push(['Total', { f: `SUM(B${first}:B${lastRow})` }, { f: `SUM(C${first}:C${lastRow})` }]);
  s.push(['Over / under target', { f: `B${lastRow + 1}-B2` }]);
  s.push([]);
  s.push(['Location', 'Target', 'Bouquets received', 'Cover weeks', 'Need-only spend', 'Need over target?']);
  for (const loc of ['Utah', 'Georgia'] as const) {
    const L = result.locations[loc];
    s.push([loc, Math.round(L.target), result.split.bouquets[loc], L.cover, Math.round(L.needOnly), L.needExceedsTarget ? 'YES' : '']);
  }
  s.push([], ['Bouquets-received window', `${result.split.window.from} to ${result.split.window.to} (exclusive)`]);
  XLSX.utils.book_append_sheet(wb, sheet(s, [26, 14, 18, 12, 16, 16]), 'Summary');
  // Summary first.
  wb.SheetNames.unshift(wb.SheetNames.pop()!);

  // Rush + needed soon
  const rush = lines.filter(l => l.flag).sort((a, b) => (a.runLow ?? '').localeCompare(b.runLow ?? '') || a.sku.localeCompare(b.sku));
  if (rush.length) {
    const r: Row[] = [['Flag', 'Location', 'Order from', 'SKU', 'Description', 'Run-low', 'Arrival', 'In stock (adj.)', 'Expected', 'Qty ordered']];
    for (const l of rush) r.push([l.flag, l.location, l.orderFrom, l.sku, l.name, l.runLow ?? '', l.arrival, l.inStock, l.expected, l.qty]);
    XLSX.utils.book_append_sheet(wb, sheet(r, [12, 9, 18, 22, 40, 12, 12, 12, 10, 10]), 'Rush + needed soon');
    wb.SheetNames.splice(1, 0, wb.SheetNames.pop()!);
  }

  XLSX.writeFile(wb, `supply-po-${result.poDate}.xlsx`);
}

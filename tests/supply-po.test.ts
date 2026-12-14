import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parts, route, family, SZ, priceAll, buildCycle, buildLocation, splitTarget, targetFor, cd, buildTimeline,
  SEED_TARGETS, DEFAULT_SETTINGS, BS, INLINE,
  type QueueRow, type InvItem, type LocationInput, type Settings,
} from '../src/lib/supplyPo.ts';

const row = (r: Partial<QueueRow>): QueueRow => ({
  designWeek: '2026-12-14', orderNumber: '1', product: 'Pressed Frame', shape: 'Rectangle', size: '16x20',
  color: 'Walnut Brown', otherOptions: '', backing: '', glass: '', intakeDate: '', intakeSource: '', ...r,
});
const asMap = (p: [string, number][]) => Object.fromEntries(p);

// ── parts() ──────────────────────────────────────────────────────────────────

test('rectangle: frame, two of each stick, art glass front, linen + foam', () => {
  assert.deepEqual(parts(row({ glass: 'Art Glass', backing: 'Linen' })), [
    ['FC-RCT-1620-WB', 1], ['STK-16-WB', 2], ['STK-20-WB', 2],
    ['RCT-1620-ART-FRONT', 1], ['1620whitelinenrect', 1], ['1620whitefoamrect', 1],
  ]);
});

test('rectangle wide moulding sticks use the base color; premium uses PRM frame', () => {
  assert.deepEqual(asMap(parts(row({ color: 'Natural Wood Wide Moulding', size: '8x10' }))),
    { 'FC-RCT-810-NWWM': 1, 'STK-8-NW': 2, 'STK-10-NW': 2 });
  assert.deepEqual(asMap(parts(row({ color: 'Premium Cherry', size: '11x14' }))),
    { 'FC-RCT-PRM-1114-CHER': 1, 'STK-11-CHER': 2, 'STK-14-CHER': 2 });
});

test('rectangle unknown color: no frame, no sticks', () => {
  assert.deepEqual(parts(row({ color: 'Mystery' })), []);
});

test('glass back when backing is Glass / Floating Paper or glass is a Set', () => {
  assert.deepEqual(asMap(parts(row({ glass: 'Regular Glass', backing: 'Glass' }))),
    { 'FC-RCT-1620-WB': 1, 'STK-16-WB': 2, 'STK-20-WB': 2, 'RCT-1620-REG-FRONT': 1, 'RCT-1620-REG-BACK': 1 });
  assert.equal(asMap(parts(row({ glass: 'Art Glass Set', backing: 'Linen' })))['RCT-1620-ART-BACK'], 1);
  const fp = asMap(parts(row({ glass: 'Art Glass', backing: 'Floating Paper' })));
  assert.equal(fp['RCT-1620-ART-BACK'], 1);
  assert.equal(fp['1620paper'], 1);
});

test('no glass when Glass is empty, Not on order or Couldn\'t load', () => {
  for (const glass of ['', 'Not on order', "Couldn't load"]) {
    assert.ok(!parts(row({ glass })).some(([k]) => k.includes('FRONT')), glass);
  }
});

test('oval: frame, ring; glass SKUs by type', () => {
  assert.deepEqual(parts(row({ shape: 'Oval', color: 'Toasted Walnut', size: '8x10', glass: 'Art Glass', backing: 'Glass' })), [
    ['FC-OVL-810-TW', 1], ['RING-810-TW', 1], ['OVL-810-ART-GLASS', 1], ['OVL-810-ART-GLASS', 1],
  ]);
  assert.deepEqual(asMap(parts(row({ shape: 'Oval', color: 'Black', size: '8x10', glass: 'Regular Glass', backing: 'Glass' }))),
    { 'FC-OVL-810-SB': 1, 'RING-810-SB': 1, 'OVL-810-REG-FRONT': 1, 'OVL-810-REG-BACK': 1 });
});

test('oval Pressed Frame produces no HNGHRD part (hanging hardware ships with the frame)', () => {
  for (const size of Object.keys(SZ)) for (const color of ['Toasted Walnut', 'Antique Gold', 'Black', 'Mystery']) {
    const p = parts(row({ product: 'Pressed Frame', shape: 'Oval', size, color, glass: 'Art Glass', backing: 'Linen' }));
    assert.ok(!p.some(([sku]) => sku === 'HNGHRD'), `${size} ${color}`);
  }
  // Only the regression's legacy mode still counts it.
  assert.ok(parts(row({ shape: 'Oval', color: 'Black', size: '8x10' }), { legacyHangingHardware: true }).some(([sku, n]) => sku === 'HNGHRD' && n === 2));
});

test('black linen: oval gets black foam, rectangle gets white foam', () => {
  assert.deepEqual(asMap(parts(row({ shape: 'Oval', color: 'Antique Gold', size: '11x14', backing: 'Black Linen' }))),
    { 'FC-OVL-1114-AG': 1, 'RING-1114-AG': 1, '1114blacklinenovl': 1, '1114blackfoamoval': 1 });
  assert.deepEqual(asMap(parts(row({ backing: 'Black Linen' }))),
    { 'FC-RCT-1620-WB': 1, 'STK-16-WB': 2, 'STK-20-WB': 2, '1620blacklinenrect': 1, '1620whitefoamrect': 1 });
});

test('paper on linen and linen mat board', () => {
  assert.deepEqual(asMap(parts(row({ backing: 'Paper on Linen', color: '' }))),
    { '1620whitelinenrect': 1, '1620whitefoamrect': 1, '1620paper': 1 });
  assert.deepEqual(asMap(parts(row({ backing: 'Linen Mat Board', color: '' }))),
    { '1620whitelinenrect': 1, '1620whitefoamrect': 1, '1620matboard': 1 });
});

test('Bloom Arrangement Recreation and Custom Pressed Frame map like Pressed Frame', () => {
  for (const product of ['Bloom Arrangement Recreation', 'Custom Pressed Frame']) {
    assert.deepEqual(parts(row({ product })), parts(row({})));
  }
});

test('boutonniere → 6x8 pressed frame; excluded with the regression flag', () => {
  const b = row({ product: 'Boutonniere Frame', size: 'Boutonniere', color: 'Sleek Black', glass: 'Regular Glass', backing: 'Linen' });
  assert.deepEqual(asMap(parts(b)), {
    'FC-RCT-68-SB': 1, 'STK-6-SB': 2, 'STK-8-SB': 2, 'RCT-68-REG-FRONT': 1, '68whitelinenrect': 1, '68whitefoamrect': 1,
  });
  assert.deepEqual(parts(b, { excludeBoutonnieres: true }), []);
});

test('Custom Square Single: backing/glass columns, and the Other options fallback', () => {
  assert.deepEqual(parts(row({ product: 'Custom Square Single', size: 'Custom Square Single', color: 'Walnut Brown', backing: 'Linen', glass: 'Art Glass' })),
    [['FC-SS-88-WB', 1], ['SS-88-ART-FRONT', 1], ['SS-88-LNN-WHL', 1], ['88whitefoamsqr', 1]]);
  assert.deepEqual(parts(row({ product: 'Custom Square Single', color: 'Black', backing: '', glass: '', otherOptions: 'Floating Paper / Art Glass' })),
    [['FC-SS-88-SB', 1], ['SS-88-ART-FRONT', 1], ['SS-88-ART-BACK', 1], ['SS-88-PPR', 1]]);
  assert.deepEqual(parts(row({ product: 'Custom Square Single', color: 'Solid White', backing: 'Glass', glass: 'Regular Glass' })),
    [['FC-SS-88-SW', 1], ['SS-88-REG-FRONT', 1], ['SS-88-REG-BACK', 1]]);
});

test('Custom Mini Frame and Custom Ornament', () => {
  assert.deepEqual(parts(row({ product: 'Custom Mini Frame', color: 'Natural Wood' })),
    [['FC-S-MIN-2525-NW', 1], ['S-2525-REG-FRONT', 1], ['S-2525-REG-BACK', 1]]);
  assert.deepEqual(parts(row({ product: 'Custom Ornament', color: '' })),
    [['ORN-FRAME-TW', 1], ['ORN-GLASS', 1], ['ORN-FOAM', 1], ['ORN-BCK-LIN', 1]]);
  assert.equal(parts(row({ product: 'Custom Ornament', color: 'Antique Gold Floral' }))[0][0], 'ORN-FRAME-AG');
  assert.equal(parts(row({ product: 'Custom Ornament', color: 'Green' }))[0][0], 'ORN-FRAME-TW');
});

test('skipped products have no supplier parts', () => {
  for (const product of ['Custom Resin Necklace', 'Custom Resin Locket', 'Custom Ring', 'Custom Footprint Frame', 'Custom Paw Print Frame', 'Custom Handprint Frame']) {
    assert.deepEqual(parts(row({ product, glass: 'Art Glass', backing: 'Linen' })), [], product);
  }
});

// ── Routing, pricing, targets ────────────────────────────────────────────────

test('InLine glass stays with InLine; other InLine parts move to B&S', () => {
  assert.deepEqual(route({ sku: 'OVL-810-ART-GLASS', supplier: INLINE }), { orderFrom: INLINE, moved: false });
  assert.deepEqual(route({ sku: 'ORN-GLASS', supplier: INLINE }), { orderFrom: INLINE, moved: false });
  assert.deepEqual(route({ sku: 'FC-OVL-810-TW', supplier: INLINE }), { orderFrom: BS, moved: true });
  assert.deepEqual(route({ sku: 'FC-RCT-68-SB', supplier: BS }), { orderFrom: BS, moved: false });
});

test('price fallbacks: plan → avg cost → other location → family median', () => {
  assert.equal(family('FC-RCT-68-SB'), 'FC-RCT-68');
  assert.equal(family('STK-16-WB'), 'STK-16');
  assert.equal(family('1620whitelinenrect'), 'whitelinenrect');
  const it = (sku: string, avgCost: number): InvItem => ({ sku, name: sku, variantId: null, supplier: BS, inStock: 0, expected: 0, safety: 0, avgCost });
  const p = priceAll({
    Utah: [it('A', 0), it('B', 4), it('C', 0), it('STK-6-WB', 0), it('STK-6-SB', 3)],
    Georgia: [it('C', 7), it('STK-6-NW', 5)],
  }, { A: 10 });
  assert.deepEqual(p.Utah.get('A'), { unit: 10, source: 'plan' });
  assert.deepEqual(p.Utah.get('B'), { unit: 4, source: 'katana avg cost' });
  assert.deepEqual(p.Utah.get('C'), { unit: 7, source: 'other location avg cost' });
  assert.deepEqual(p.Utah.get('STK-6-WB'), { unit: 4, source: 'family median' });
});

test('seeded spending targets sum to $718,172 over 26 POs', () => {
  assert.equal(SEED_TARGETS.length, 26);
  assert.equal(SEED_TARGETS.reduce((t, x) => t + x.target, 0), 718172);
  assert.equal(SEED_TARGETS[0].date, '2026-11-05');
  assert.equal(SEED_TARGETS[25].date, '2027-10-21');
});

test('target for an off-table date uses the nearest earlier PO date', () => {
  assert.deepEqual(targetFor(SEED_TARGETS, '2026-12-03'), { date: '2026-12-03', target: 25907, exact: true, cumulative: 41052 + 32247 + 25907 });
  const t = targetFor(SEED_TARGETS, '2026-12-10')!;
  assert.equal(t.date, '2026-12-03');
  assert.equal(t.exact, false);
  assert.equal(targetFor(SEED_TARGETS, '2026-10-01'), null);
});

test('$6k minimum comes out of the target, not on top of it', () => {
  const { targets, raised } = splitTarget(13537, { Utah: 100, Georgia: 900 }, 6000);
  assert.equal(raised, 'Utah');
  assert.equal(targets.Utah, 6000);
  assert.equal(targets.Georgia, 7537);
  const even = splitTarget(20000, { Utah: 1, Georgia: 1 }, 6000);
  assert.deepEqual(even.targets, { Utah: 10000, Georgia: 10000 });
});

// ── Engine on synthetic fixtures ─────────────────────────────────────────────

// One rectangle 16x20 Walnut Brown per week → 1 frame + 2+2 sticks.
const PO = '2026-12-14';
const weeks = (n: number, from = PO) => Array.from({ length: n }, (_, i) => {
  const d = new Date(Date.parse(from + 'T00:00:00Z') + i * 7 * 86400000);
  return d.toISOString().slice(0, 10);
});
const item = (sku: string, o: Partial<InvItem> = {}): InvItem => ({ sku, name: sku, variantId: 1, supplier: BS, inStock: 0, expected: 0, safety: 0, avgCost: 1, ...o });
const RECT_SKUS = ['FC-RCT-1620-WB', 'STK-16-WB', 'STK-20-WB'];
const S: Partial<Settings> = { firstFullWeek: '2026-01-01' };

function loc(opts: { perWeek?: number; weeksOfQueue?: number; inv?: InvItem[]; adjustments?: LocationInput['adjustments']; extraRows?: QueueRow[] } = {}): LocationInput {
  const queue: QueueRow[] = [];
  for (const w of weeks(opts.weeksOfQueue ?? 40)) for (let i = 0; i < (opts.perWeek ?? 1); i++) queue.push(row({ designWeek: w }));
  queue.push(...(opts.extraRows ?? []));
  const inventory = opts.inv ?? RECT_SKUS.map(s => item(s));
  return { inventory, queue, adjustments: opts.adjustments ?? [], knownSkus: inventory.map(i => i.sku) };
}
const prices = (inv: InvItem[]) => new Map(inv.map(i => [i.sku, { unit: i.avgCost, source: 'katana avg cost' as const }]));

test('cd interpolates linearly within the week', () => {
  const l = loc();
  const tl = buildTimeline(l, new Set(RECT_SKUS), new Map(), PO, { ...DEFAULT_SETTINGS, ...S });
  assert.equal(cd(tl, 'FC-RCT-1620-WB', PO), 0);
  assert.equal(cd(tl, 'FC-RCT-1620-WB', '2026-12-17'), 3 / 7);
  assert.equal(cd(tl, 'FC-RCT-1620-WB', '2026-12-28'), 2);
  assert.equal(cd(tl, 'STK-16-WB', '2026-12-28'), 4);
});

test('cover search stops at the first cover that reaches the target', () => {
  const l = loc();
  const r = buildLocation('Utah', l, prices(l.inventory), new Map(), PO, 50, { ...DEFAULT_SETTINGS, ...S });
  // B&S lead 6: cover c → 6 + c weeks of 5 units/week at $1.
  assert.equal(r.needOnly, 50);  // (6 + 4) × 5
  assert.equal(r.cover, 4);
  assert.equal(r.needExceedsTarget, true);
  const r2 = buildLocation('Utah', l, prices(l.inventory), new Map(), PO, 62, { ...DEFAULT_SETTINGS, ...S });
  assert.equal(r2.cover, 7);     // 6 + 7 = 13 weeks × 5 = 65 ≥ 62; cover 6 gives 60
  assert.equal(r2.needExceedsTarget, false);
  assert.ok(r2.total >= 62 && r2.total <= 62 * 1.03);
});

test('exact fill adds SKUs in run-low order', () => {
  // Frame runs low first (no stock); sticks have a 20-week buffer.
  const inv = [item('FC-RCT-1620-WB', { avgCost: 10 }), item('STK-16-WB', { inStock: 40, avgCost: 1 }), item('STK-20-WB', { inStock: 40, avgCost: 1 })];
  const l = loc({ inv });
  const r = buildLocation('Utah', l, prices(inv), new Map(), PO, 125, { ...DEFAULT_SETTINGS, ...S, fillFrom: 'cover4', overshootPct: null });
  // need-only: frame 10 × $10 = 100, sticks 0. Cover 6 → frame 12 ($120) + sticks 0 → 120 < 125;
  // cover 7 → frame 13 ($130). Fill from cover 4: frame first (soonest run-low).
  const frame = r.lines.find(x => x.sku === 'FC-RCT-1620-WB')!;
  assert.equal(frame.qty, 13);
  assert.equal(r.lines.find(x => x.sku === 'STK-16-WB')?.qty ?? 0, 0);
  assert.equal(frame.flag, 'RUSH');
});

test('overshoot cap takes only the units needed on the last line', () => {
  const inv = [item('FC-RCT-1620-WB', { avgCost: 10 }), item('STK-16-WB', { avgCost: 0 }), item('STK-20-WB', { avgCost: 0 })];
  const l = loc({ inv, perWeek: 10 });
  const s = { ...DEFAULT_SETTINGS, ...S, fillFrom: 'cover4' as const };
  // Frame: 10/week × $10. need-only = 10 weeks × 100 = 1000. Target 1150 → cover 6 (1200).
  const capped = buildLocation('Utah', l, prices(inv), new Map(), PO, 1150, s);
  assert.equal(capped.total, 1150);
  const uncapped = buildLocation('Utah', l, prices(inv), new Map(), PO, 1150, { ...s, overshootPct: null });
  assert.equal(uncapped.total, 1200);
});

test('moved items get 4 weeks of cover only', () => {
  const inv = [
    item('FC-OVL-810-TW', { supplier: INLINE }), item('RING-810-TW', { supplier: INLINE }),
    item('HNGHRD', { supplier: INLINE }), item('OVL-810-ART-GLASS', { supplier: INLINE }),
  ];
  const l = loc({ inv, perWeek: 0, extraRows: weeks(40).map(w => row({ designWeek: w, shape: 'Oval', size: '8x10', color: 'Toasted Walnut', glass: 'Art Glass' })) });
  const r = buildLocation('Utah', l, prices(inv), new Map(), PO, 100000, { ...DEFAULT_SETTINGS, ...S });
  const frame = r.lines.find(x => x.sku === 'FC-OVL-810-TW')!;
  const glass = r.lines.find(x => x.sku === 'OVL-810-ART-GLASS')!;
  assert.equal(frame.orderFrom, BS);
  assert.equal(frame.moved, true);
  assert.equal(frame.qty, 10);        // B&S lead 6 + 4 cover, never more
  assert.equal(glass.orderFrom, INLINE);
  assert.equal(glass.qty, 8 + 26);    // InLine lead 8 + max cover
  assert.equal(r.belowTarget, true);
});

test('manual adjustments change stock and move the run-low date', () => {
  const inv = RECT_SKUS.map(s => item(s, { inStock: 20 }));
  const base = buildLocation('Utah', loc({ inv }), prices(inv), new Map(), PO, 0, { ...DEFAULT_SETTINGS, ...S });
  const adj = buildLocation('Utah', loc({ inv, adjustments: [{ id: 'a', sku: 'FC-RCT-1620-WB', qty: -15, note: 'event loss', date: PO }] }),
    prices(inv), new Map(), PO, 0, { ...DEFAULT_SETTINGS, ...S });
  const f0 = base.lines.find(x => x.sku === 'FC-RCT-1620-WB')!;
  const f1 = adj.lines.find(x => x.sku === 'FC-RCT-1620-WB')!;
  assert.equal(f1.inStock, 5);
  assert.equal(f1.adjustment, -15);
  assert.ok(f1.runLow! < (f0?.runLow ?? '9999'));
});

test('warnings: unmapped parts, negative stock, no cover', () => {
  const inv = [item('FC-RCT-1620-WB', { inStock: -3 }), item('STK-16-WB')];
  const l = { ...loc({ inv }), knownSkus: ['FC-RCT-1620-WB', 'STK-16-WB'] };
  const r = buildLocation('Utah', l, prices(inv), new Map(), PO, 0, { ...DEFAULT_SETTINGS, ...S });
  assert.deepEqual(r.unmapped.map(u => u.sku), ['STK-20-WB']);
  assert.deepEqual(r.negativeStock, [{ sku: 'FC-RCT-1620-WB', inStock: -3 }]);
  assert.deepEqual(r.noCover.map(n => n.sku), ['STK-16-WB']);
});

test('forecast tops up weeks after the last full queue week with the queue mix', () => {
  const l = loc({ weeksOfQueue: 4 });
  const fc = new Map(weeks(60).map(w => [w, 2]));
  // Queue has 1 line/week vs 2 planned: never "full", so the cutoff is the last queue week.
  const tl = buildTimeline(l, new Set(RECT_SKUS), fc, PO, { ...DEFAULT_SETTINGS, ...S });
  assert.equal(tl.fullThrough, weeks(4)[3]);
  assert.equal(tl.demand.get('FC-RCT-1620-WB')![2], 1);   // queue week
  assert.equal(tl.demand.get('FC-RCT-1620-WB')![10], 2);  // forecast: 2 lines × 1 frame/line
  assert.equal(tl.lines[10], 2);
});

test('buildCycle splits by bouquets received and sums both locations', () => {
  const recv = (n: number) => Array.from({ length: n }, () => row({ designWeek: '2027-06-07', intakeDate: '2026-11-02', intakeSource: 'Bouquet received' }));
  const r = buildCycle({
    poDate: PO, cycleTarget: 20000,
    locations: { Utah: loc({ extraRows: recv(30) }), Georgia: loc({ extraRows: recv(10) }) },
    forecast: [], planPrices: {}, settings: S,
  });
  assert.deepEqual(r.split.bouquets, { Utah: 30, Georgia: 10 });
  assert.deepEqual(r.split.window, { from: '2026-10-05', to: '2026-11-30' });
  assert.equal(r.split.targets.Utah, 14000);
  assert.equal(r.split.targets.Georgia, 6000);
  assert.equal(r.split.raisedToMinimum, 'Georgia');
  assert.equal(r.total, r.locations.Utah.total + r.locations.Georgia.total);
});

test('designed, not-shipped pieces come out of stock (never below 0) and raise the order', () => {
  const inv = [item('FC-RCT-1620-WB', { inStock: 30 }), item('STK-16-WB', { inStock: 5 }), item('STK-20-WB', { inStock: -2 })];
  const s = { ...DEFAULT_SETTINGS, ...S };
  const designed = Array.from({ length: 4 }, () => row({ designWeek: '' }));   // 4 frames: 4 FC, 8 + 8 sticks
  const base = buildLocation('Utah', loc({ inv, perWeek: 5 }), prices(inv), new Map(), PO, 0, s);
  const r = buildLocation('Utah', { ...loc({ inv, perWeek: 5 }), designed }, prices(inv), new Map(), PO, 0, s);
  const line = (x: typeof r, sku: string) => x.lines.find(l => l.sku === sku)!;
  assert.equal(line(r, 'FC-RCT-1620-WB').inStock, 26);
  assert.equal(line(r, 'FC-RCT-1620-WB').katanaInStock, 30);
  assert.equal(line(r, 'FC-RCT-1620-WB').designedUse, 4);
  assert.equal(line(r, 'FC-RCT-1620-WB').qty, line(base, 'FC-RCT-1620-WB').qty + 4);
  assert.equal(line(r, 'STK-16-WB').inStock, 0);                       // 5 − 8, floored
  assert.deepEqual(r.designedOverStock, [{ sku: 'STK-16-WB', stock: 5, designedUse: 8 }]);
  assert.equal(line(r, 'STK-20-WB').inStock, -2);                      // Katana negative stays visible
  assert.deepEqual(r.negativeStock, [{ sku: 'STK-20-WB', inStock: -2 }]);
  assert.equal(r.designedLines, 4);
});

test('HNGHRD is never ordered, flagged, priced into totals or warned about', () => {
  const inv = [
    item('FC-OVL-810-TW', { supplier: INLINE }), item('RING-810-TW', { supplier: INLINE }),
    item('HNGHRD', { supplier: INLINE, safety: 500, inStock: -10, avgCost: 3.6 }),
  ];
  const ovals = weeks(40).map(w => row({ designWeek: w, shape: 'Oval', size: '8x10', color: 'Toasted Walnut' }));
  const l = { ...loc({ inv, perWeek: 0, extraRows: ovals }), adjustments: [{ id: 'h', sku: 'HNGHRD', qty: -5, note: 'x', date: PO }] };
  const r = buildLocation('Utah', l, prices(inv), new Map(), PO, 100000, { ...DEFAULT_SETTINGS, ...S });
  assert.ok(!r.lines.some(x => x.sku === 'HNGHRD'));
  assert.ok(!r.negativeStock.some(x => x.sku === 'HNGHRD'));
  assert.ok(!r.noCover.some(x => x.sku === 'HNGHRD'));
  assert.ok(!r.unmapped.some(x => x.sku === 'HNGHRD'));
  assert.equal(r.total, r.lines.reduce((t, x) => t + x.qty * x.unit, 0));
  assert.ok(r.lines.some(x => x.sku === 'FC-OVL-810-TW' && x.qty > 0));
});

test('freed HNGHRD spend is refilled: the location still lands on its target', () => {
  const inv = [item('FC-OVL-810-TW', { supplier: INLINE, avgCost: 60 }), item('RING-810-TW', { supplier: BS, avgCost: 7 }), item('HNGHRD', { supplier: INLINE, avgCost: 3.6 })];
  const ovals = weeks(40).flatMap(w => [0, 1, 2].map(() => row({ designWeek: w, shape: 'Oval', size: '8x10', color: 'Toasted Walnut' })));
  const s = { ...DEFAULT_SETTINGS, ...S };
  const target = 2200;
  const before = buildLocation('Utah', loc({ inv, perWeek: 0, extraRows: ovals }), prices(inv), new Map(), PO, target, { ...s, legacyHangingHardware: true });
  const after = buildLocation('Utah', loc({ inv, perWeek: 0, extraRows: ovals }), prices(inv), new Map(), PO, target, s);
  assert.ok(before.lines.some(x => x.sku === 'HNGHRD' && x.qty > 0));
  assert.ok(!after.lines.some(x => x.sku === 'HNGHRD'));
  for (const x of [before, after]) assert.ok(x.total >= target && x.total <= target * 1.03, String(x.total));
  const rings = (x: typeof after) => x.lines.find(y => y.sku === 'RING-810-TW')!.qty;
  assert.ok(rings(after) > rings(before));   // the freed dollars buy more of what's left
});

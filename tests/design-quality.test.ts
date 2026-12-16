import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RUBRIC, RUBRIC_KEYS, RUBRIC_MAX, piecesForHours, pieceTotal } from '../src/lib/designQualityRubric.ts';
import { choosePicks, withoutRepeats } from '../src/lib/designQualityPick.ts';
import { annotatedStatus, annotatedVersion, cleanMarkup, templateTransform, wrapText, type Markup } from '../src/lib/designQualityMarkup.ts';
import { aggregate, byDesigner, forLocation, missedLines, periodsFor, type ReportPiece } from '../src/lib/designQualityReport.ts';
import { byWeek, focusLines, fullMarkNotes, monthScores, pctOf, type MyFrame } from '../src/lib/designQualityMine.ts';

const full = Object.fromEntries(RUBRIC_KEYS.map(k => [k, 1]));

function piece(over: Partial<ReportPiece>): ReportPiece {
  return {
    id: 1, weekOf: '2026-11-09', designer: 'A', location: 'Utah', orderNum: '1', variantTitle: null,
    scores: full, criterionNotes: {}, notes: null, seconds: 0, gradedBy: null, ...over,
  };
}

test('rubric is the 23-point version', () => {
  assert.equal(RUBRIC_MAX, 23);
  assert.deepEqual(RUBRIC.map(s => s.criteria.length), [7, 6, 4, 6]);
  assert.equal(new Set(RUBRIC_KEYS).size, 23);
});

test('frames to grade by hours: <20 → 1, 20–30 → 2, 30+ → 3', () => {
  assert.equal(piecesForHours(0), 1);
  assert.equal(piecesForHours(19.99), 1);
  assert.equal(piecesForHours(20), 2);
  assert.equal(piecesForHours(29.99), 2);
  assert.equal(piecesForHours(30), 3);
  assert.equal(piecesForHours(47), 3);
});

test('half points sum and ignore unknown values', () => {
  assert.equal(pieceTotal({ ...full, bloom_tilt: 0.5, quality_in_focus: 0 }), 21.5);
  assert.equal(pieceTotal({ bloom_tilt: 0.7 as number }), 0);
});

test('aggregate pools points across frames and by section', () => {
  const a = piece({ id: 1, scores: { ...full, bloom_tilt: 0 }, seconds: 300 });
  const b = piece({ id: 2, designer: 'B', scores: { ...full, quality_in_focus: 0.5 }, seconds: 0 });
  const agg = aggregate([a, b]);
  assert.equal(agg.frames, 2);
  assert.equal(agg.designers, 2);
  assert.equal(agg.overall.earned, 44.5);
  assert.equal(agg.overall.possible, 46);
  assert.equal(agg.sections['Bloom Rules'].earned, 13);
  assert.equal(agg.sections['Bloom Rules'].possible, 14);
  assert.equal(agg.sections['Image Quality'].earned, 11.5);
  assert.equal(agg.avgSeconds, 300); // frames with no time recorded are left out
  assert.equal(aggregate([]).overall.pct, null);
});

test('byDesigner sorts best first; forLocation filters unless Combined', () => {
  const ps = [
    piece({ id: 1, designer: 'Low', scores: { bloom_tilt: 1 } }),
    piece({ id: 2, designer: 'High', location: 'Georgia' }),
  ];
  assert.deepEqual(byDesigner(ps).map(r => r.designer), ['High', 'Low']);
  assert.equal(forLocation(ps, 'Utah').length, 1);
  assert.equal(forLocation(ps, 'Combined').length, 2);
});

test('missedLines lists lines under full marks with notes', () => {
  const m = missedLines(piece({ scores: { ...full, balance_centered: 0.5 }, criterionNotes: { balance_centered: 'Shifted left' } }));
  assert.deepEqual(m, [{ section: 'Overall Balance', text: 'The design is centered within the frame', score: 0.5, note: 'Shifted left' }]);
});

test('period windows', () => {
  assert.deepEqual(periodsFor('mtd', '2026-11-24', null), [{ label: 'Nov 2026 MTD', start: '2026-11-01', end: '2026-11-24' }]);
  assert.equal(periodsFor('qtd', '2026-11-24', null)[0].start, '2026-10-01');
  assert.equal(periodsFor('ytd', '2026-11-24', null)[0].start, '2026-01-01');
  assert.deepEqual(periodsFor('weekly', '2026-11-24', null), []);

  const weeks = periodsFor('weekly', '2026-11-24', '2026-11-09');
  // The week in progress (W/C Nov 23) isn't listed until it ends.
  assert.deepEqual(weeks.map(w => w.start), ['2026-11-09', '2026-11-16']);
  assert.equal(periodsFor('weekly', '2026-11-23', '2026-11-09').length, 2);
  assert.equal(weeks[0].label, 'W/C Nov 9, 2026');

  const months = periodsFor('monthly', '2027-01-05', '2026-11-09');
  assert.deepEqual(months.map(m => m.label), ['Nov 2026', 'Dec 2026', 'Jan 2027']);
  assert.equal(months[0].end, '2026-11-30');

  const quarters = periodsFor('quarterly', '2027-01-05', '2026-08-03');
  assert.deepEqual(quarters.map(q => q.label), ['Q3 2026', 'Q4 2026', 'Q1 2027']);
  assert.equal(quarters[1].end, '2026-12-31');
});

test('picks prefer orders not already picked, and never repeat a product', () => {
  const f = (order: string, uuid: string) => ({ orderNum: order, orderProductUuid: uuid });
  const candidates = [f('100', 'a'), f('100', 'b'), f('200', 'c'), f('300', 'd')];
  const identity = (n: number) => n - 1; // deterministic "shuffle" (keeps order)
  // Order 100 has two frames: the second pick skips its sibling for a new order.
  assert.deepEqual(choosePicks(candidates, [], 3, identity).map(p => p.orderProductUuid), ['a', 'c', 'd']);
  for (let i = 0; i < 50; i++) {
    const picks = choosePicks(candidates, [], 3);
    assert.equal(new Set(picks.map(p => p.orderNum)).size, 3);
  }
  // A designer who already has order 200 gets a different order, never product c again.
  for (let i = 0; i < 50; i++) {
    const again = choosePicks(candidates, [f('200', 'c')], 1);
    assert.equal(again.length, 1);
    assert.notEqual(again[0].orderNum, '200');
  }
  // Same order only when nothing else is left.
  assert.deepEqual(choosePicks([f('100', 'a'), f('100', 'b')], [], 2).map(p => p.orderNum), ['100', '100']);
  assert.deepEqual(choosePicks(candidates, [], 0), []);
});

test('frames another designer also uploaded to are picked only as a last resort', () => {
  const f = (order: string, uuid: string, otherDesigners?: string[]) => ({ orderNum: order, orderProductUuid: uuid, otherDesigners });
  const shared = f('100', 'a', ['Rosemary Jones']);
  const candidates = [shared, f('200', 'b'), f('300', 'c')];
  for (let i = 0; i < 50; i++) {
    const picks = choosePicks(candidates, [], 2);
    assert.ok(!picks.includes(shared), 'shared frame picked while clean ones were left');
  }
  // Needed to reach the count: it's used.
  assert.equal(choosePicks(candidates, [], 3).length, 3);
  // A clean frame from an already-picked order still beats a shared frame from a new one.
  const picks = choosePicks([shared, f('200', 'b2')], [f('200', 'b')], 1);
  assert.equal(picks[0].orderProductUuid, 'b2');
});

test('an order picked in another week is never picked again', () => {
  const f = (orderNum: string, orderProductUuid: string) => ({ orderNum, orderProductUuid });
  const candidates = [f('100', 'a'), f('200', 'b'), f('300', 'c')];
  const eligible = withoutRepeats(candidates, ['200']);
  assert.deepEqual(eligible.map(x => x.orderNum), ['100', '300']);
  // Even when more frames are needed than are left.
  assert.equal(choosePicks(eligible, [], 3).length, 2);
  assert.deepEqual(withoutRepeats(candidates, []), candidates);
});

test('photo markup: keeps valid shapes, drops junk, empty means none', () => {
  assert.equal(cleanMarkup(null), null);
  assert.equal(cleanMarkup({ items: [], template: null }), null);
  const m = cleanMarkup({ items: [
    { t: 'pen', c: '#2563eb', p: [1.4, 2, 3, 4] },
    { t: 'pen', c: '#2563eb', p: [1, 2, 3] },           // odd number of coordinates
    { t: 'arrow', c: 'url(x)', x1: 0, y1: 0, x2: 9, y2: 9 }, // unknown colour → red
    { t: 'circle', c: '#111827', x1: 0, y1: 0, x2: NaN, y2: 9 },
    { t: 'text', c: '#111827', x: 5, y: 5, s: '  hi  ' },
    { t: 'text', c: '#111827', x: 5, y: 5, s: '   ' },
    'junk',
  ], template: { file: 'a.png', x: 0, y: 0, w: 0, h: 10 } });
  assert.deepEqual(m?.items, [
    { t: 'pen', c: '#2563eb', p: [1, 2, 3, 4] },
    { t: 'arrow', c: '#e11d48', x1: 0, y1: 0, x2: 9, y2: 9 },
    { t: 'text', c: '#111827', x: 5, y: 5, s: 'hi' },
  ]);
  assert.equal(m?.template, null); // zero width
  assert.deepEqual(wrapText('one two three', 7), ['one two', 'three']);
  // A quarter turn fills the same box with width and height swapped.
  assert.deepEqual(templateTransform({ file: 'a', x: 10, y: 20, w: 100, h: 50, r: 90, o: 1, on: true }),
    { transform: 'translate(110 20) rotate(90)', width: 50, height: 100 });
});

test('photo markup: line sizes and glitter; older markup is unchanged', () => {
  const line = { t: 'arrow', c: 'glitter', x1: 0, y1: 0, x2: 9, y2: 9 };
  const items = (...i: object[]) => cleanMarkup({ items: i, template: null })?.items;
  assert.deepEqual(items({ ...line, w: 12 }), [{ ...line, w: 12 }]);
  assert.deepEqual(items(line, { ...line, w: 6 }, { ...line, w: 999 }), [line, line, line]); // medium is the default
});

test('saved annotated version: includes the template, and spots later edits', () => {
  const work: Markup = {
    v: 1,
    items: [{ t: 'arrow', c: '#e11d48', x1: 0, y1: 0, x2: 50, y2: 50 }],
    template: { file: 'a.png', x: 45, y: 45, w: 910, h: 710, r: 0, o: 1, on: false },
  };
  assert.equal(annotatedStatus(null), 'none');
  assert.equal(annotatedStatus(work), 'unsaved');
  // The template is always in the saved copy, even while hidden.
  const saved = annotatedVersion(work)!;
  assert.equal(saved.template?.on, true);

  // The database hands keys back in a different order; that isn't an edit.
  const reordered = JSON.parse(JSON.stringify({ template: Object.fromEntries(Object.entries(saved.template!).reverse()), items: saved.items }));
  assert.equal(annotatedStatus({ ...work, saved: reordered }), 'saved');
  // Nor is hiding or showing the template.
  assert.equal(annotatedStatus({ ...work, template: { ...work.template!, on: true }, saved }), 'saved');
  assert.equal(annotatedStatus({ ...work, template: { ...work.template!, x: 60 }, saved }), 'changed');
  assert.equal(annotatedStatus({ ...work, items: [], saved }), 'changed');

  // Clearing the photo keeps the saved copy until it's updated.
  const cleared = cleanMarkup({ items: [], template: null, saved });
  assert.deepEqual(cleared?.saved, saved);
  assert.equal(annotatedStatus(cleared), 'changed');
  assert.ok(!('saved' in cleanMarkup(work)!));
});

test('My Quality: weeks, months, focus lines and full-mark notes', () => {
  const full = Object.fromEntries(RUBRIC_KEYS.map(k => [k, 1]));
  const frame = (id: number, weekOf: string, scores = {}, criterionNotes = {}): MyFrame =>
    ({ id, weekOf, orderNum: String(id), variantTitle: null, scores: { ...full, ...scores }, criterionNotes, notes: null });
  const frames = [
    frame(1, '2026-11-30', { bloom_tilt: 0 }),
    frame(2, '2026-12-07', { bloom_tilt: 0.5, quality_straight: 0 }, { bloom_tilt: 'tilt', greenery_staggered: 'lovely' }),
    frame(3, '2026-12-07'),
  ];
  const weeks = byWeek(frames);
  assert.deepEqual(weeks.map(w => [w.weekOf, w.frames.length]), [['2026-12-07', 2], ['2026-11-30', 1]]);
  assert.equal(weeks[0].pct, (44.5 / 46) * 100);
  // A week counts toward the month its Monday is in, as in Results.
  assert.deepEqual(monthScores(frames), { month: '2026-12', pct: (44.5 / 46) * 100, previous: (22 / 23) * 100 });
  assert.equal(monthScores([frame(4, '2025-12-29'), frame(5, '2026-01-05')])?.previous, 100); // across a year
  assert.equal(monthScores([]), null);
  assert.deepEqual(focusLines(frames).map(l => [l.key, l.frames, l.lost]), [['bloom_tilt', 2, 1.5], ['quality_straight', 1, 1]]);
  assert.deepEqual(fullMarkNotes(frames[1]).map(n => n.note), ['lovely']);
  assert.equal(pctOf([]), null);
});

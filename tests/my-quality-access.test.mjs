// Runs the real routes behind My Quality to check a designer can only ever
// reach their own finished grades. Sign-in and the database are stand-ins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://db.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only';
process.env.PF_API_URL = 'https://pf.invalid';
process.env.PF_API_EMAIL = 'test@example.com';
process.env.PF_API_PASSWORD = 'test-only';

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === '@clerk/nextjs/server') {
    return { url: 'data:text/javascript,export const auth = async () => ({ userId: globalThis.testUserId });', shortCircuit: true };
  }
  if (specifier === 'next/server') return nextResolve('next/server.js', context);
  if (specifier.startsWith('@/')) return { url: new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
  return nextResolve(specifier, context);
} });

const PROFILES = {
  cyd: { role: 'user', team_member_name: 'Cyd Gay', full_name: 'Cyd Gay' },
  sam: { role: 'user', team_member_name: 'Sam Other', full_name: 'Sam Other' },
  // No team member name, and a display name that matches someone else.
  unlinked: { role: 'user', team_member_name: null, full_name: 'Cyd Gay' },
  viewer: { role: 'viewer', team_member_name: null, full_name: 'V' },
  manager: { role: 'manager', team_member_name: 'Mae Manager', full_name: 'Mae Manager' },
};
const DESIGNERS = [
  { id: 1, designer_name: 'Cyd G', excluded: false }, // payroll spelling
  { id: 2, designer_name: 'Sam Other', excluded: false },
  { id: 3, designer_name: 'Cyd Gay', excluded: true },
];
const piece = (id, designer_id, done = true) => ({
  id, designer_id, week_of: '2026-12-07', slot: 1, order_num: String(id), order_product_uuid: `u${id}`, variant_title: null,
  scores: {}, criterion_notes: {}, notes: 'note', completed_at: done ? '2026-12-14T00:00:00Z' : null,
  seconds_spent: 99, graded_by_name: 'Grader', markup: { v: 1, items: [], template: null, saved: { items: [], template: null } },
});
const PIECES = [piece(10, 1), piece(11, 1, false), piece(20, 2), piece(30, 3)];

// Just enough of Supabase's REST filters for these routes.
function rows(url) {
  const table = url.pathname.split('/').pop();
  let out = { user_profiles: Object.entries(PROFILES).map(([clerk_user_id, p]) => ({ clerk_user_id, ...p })), design_quality_designers: DESIGNERS, design_quality_pieces: PIECES }[table];
  for (const [col, filter] of url.searchParams) {
    if (filter.startsWith('eq.')) out = out.filter(r => String(r[col]) === filter.slice(3));
    else if (filter === 'not.is.null') out = out.filter(r => r[col] != null);
    else if (filter.startsWith('in.(')) out = out.filter(r => filter.slice(4, -1).split(',').includes(String(r[col])));
  }
  const cols = url.searchParams.get('select');
  return cols === '*' ? out : out.map(r => Object.fromEntries(cols.split(',').map(c => [c.trim(), r[c.trim()]])));
}
globalThis.fetch = async input => {
  const url = new URL(String(input?.url ?? input));
  if (url.hostname === 'db.invalid') return Response.json(rows(url));
  if (url.pathname === '/Authentication/Login') return Response.json({ jwt: 'test-only' });
  return Response.json({ orderProductUploads: [{ uploadType: 'frame', isImage: true, dateUploaded: '2026-12-01', blobUri: 'https://photos.invalid/a.jpg' }] });
};

const { NextRequest } = await import('next/server.js');
const list = await import('../src/app/api/my-dashboard/quality/route.ts');
const detail = await import('../src/app/api/design-quality/pieces/[id]/route.ts');
const photo = await import('../src/app/api/design-quality/pieces/[id]/photo/route.ts');
const report = await import('../src/app/api/design-quality/report/route.ts');

const as = user => { globalThis.testUserId = user; };
const mine = (memberName) => list.GET(new NextRequest(`https://x.invalid/api/my-dashboard/quality${memberName ? `?memberName=${encodeURIComponent(memberName)}` : ''}`));
const open = (route, id) => route.GET(new NextRequest('https://x.invalid/'), { params: Promise.resolve({ id: String(id) }) });

test('a designer gets only their own finished frames, whichever spelling they were graded under', async () => {
  as('cyd');
  const body = await (await mine()).json();
  assert.deepEqual(body.frames.map(f => f.id), [10]); // not 11 (unfinished), 20 (someone else's) or 30 (skipped week)
  assert.ok(!JSON.stringify(body).includes('Grader'));
  assert.ok(!('seconds_spent' in body.frames[0]));
});

test('a designer cannot ask for someone else, or open the managers’ report', async () => {
  as('cyd');
  assert.equal((await mine('Sam Other')).status, 403);
  assert.equal((await report.GET()).status, 403);
});

test('photos and markup: own finished frames only', async () => {
  as('cyd');
  for (const route of [detail, photo]) {
    assert.ok([200, 302].includes((await open(route, 10)).status));
    for (const id of [11, 20, 30, 999]) assert.equal((await open(route, id)).status, 404);
  }
});

test('a designer cannot change a grade, even their own', async () => {
  as('cyd');
  const req = new NextRequest('https://x.invalid/', { method: 'PATCH', body: JSON.stringify({ notes: 'x' }) });
  assert.equal((await detail.PATCH(req, { params: Promise.resolve({ id: '10' }) })).status, 403);
});

test('no team member name means no frames, even when the display name matches', async () => {
  for (const user of ['unlinked', 'viewer']) {
    as(user);
    const body = await (await mine()).json();
    assert.deepEqual([body.linked, body.frames], [false, []]);
    assert.equal((await open(photo, 10)).status, 404);
  }
  as(null);
  assert.equal((await mine()).status, 401);
  assert.equal((await open(photo, 10)).status, 401);
});

test('managers can view as a designer and open any frame', async () => {
  as('manager');
  assert.deepEqual((await (await mine('Cyd Gay')).json()).frames.map(f => f.id), [10]);
  assert.equal((await open(detail, 20)).status, 200);
});

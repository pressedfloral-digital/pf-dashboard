// "Send to designers": the message itself, and the real send route with
// stand-ins for sign-in, the database and Slack. Nothing leaves the machine.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'https://db.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-only', SLACK_BOT_TOKEN: 'test-only',
  NEXT_PUBLIC_APP_URL: 'https://dash.invalid',
  PF_API_URL: 'https://pf.invalid', PF_API_EMAIL: 'test@example.com', PF_API_PASSWORD: 'test-only',
});
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === '@clerk/nextjs/server') {
    return { url: 'data:text/javascript,export const auth = async () => ({ userId: globalThis.testUserId });', shortCircuit: true };
  }
  if (specifier === 'next/server') return nextResolve('next/server.js', context);
  if (specifier.startsWith('@/')) return { url: new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
  return nextResolve(specifier, context);
} });

let db, slack;
const KEYS = { user_profiles: ['clerk_user_id'], designer_slack_accounts: ['designer_key', 'slack_user_id'], design_quality_slack_sends: ['designer_id'] };
beforeEach(() => {
  globalThis.testUserId = 'manager';
  slack = { posts: [], answer: () => Response.json({ ok: true }) };
  const piece = (id, designer_id, done = true) => ({
    id, designer_id, week_of: '2026-12-07', slot: 1, order_num: String(id), variant_title: null, scores: {}, criterion_notes: {}, notes: 'note',
    completed_at: done ? '2026-12-14T00:00:00Z' : null, updated_at: '2026-12-14T00:00:00Z',
  });
  db = {
    user_profiles: [{ clerk_user_id: 'manager', role: 'manager', full_name: 'Mae', location: 'Utah' }, { clerk_user_id: 'georgia', role: 'manager', full_name: 'Gia', location: 'Georgia' }, { clerk_user_id: 'nowhere', role: 'manager', full_name: 'Noa', location: null }, { clerk_user_id: 'gm', role: 'general_manager', full_name: 'Gil', location: 'Georgia' }, { clerk_user_id: 'admin', role: 'admin', full_name: 'Ada', location: null }, { clerk_user_id: 'designer', role: 'user', full_name: 'Ann' }],
    design_quality_designers: [1, 2, 3, 4].map(id => ({ id, week_of: '2026-12-07', designer_name: ['Ann A', 'Bea B', 'Cat C', 'Dee D'][id - 1], location: 'Utah', excluded: id === 4 })),
    design_quality_pieces: [piece(10, 1), piece(20, 2), piece(21, 2, false), piece(30, 3), piece(40, 4)],
    designer_slack_accounts: [1, 2, 4].map(i => ({ designer_key: ['', 'ann a', 'bea b', '', 'dee d'][i], designer_name: ['', 'Ann A', 'Bea B', '', 'Dee D'][i], slack_user_id: `U${i}`, slack_name: `S${i}` })),
    design_quality_slack_sends: [],
  };
});

// Just enough of Supabase's REST API for this route.
function rest(url, method, headers, body) {
  const table = url.pathname.split('/').pop();
  const hit = r => [...url.searchParams].every(([col, f]) =>
    f.startsWith('eq.') ? String(r[col]) === f.slice(3)
    : f === 'not.is.null' ? r[col] != null
    : f.startsWith('in.(') ? f.slice(4, -1).split(',').includes(String(r[col])) : true);
  if (method === 'POST') {
    const row = Array.isArray(body) ? body[0] : body;
    const [pk, ...unique] = KEYS[table];
    const same = db[table].find(r => r[pk] === row[pk]);
    const upsert = headers.get('prefer')?.includes('merge-duplicates');
    if ((same && !upsert) || db[table].some(r => r !== same && unique.some(u => r[u] === row[u]))) return Response.json({ code: '23505', message: 'duplicate' }, { status: 409 });
    if (same) Object.assign(same, row); else db[table].push({ ...row });
    return new Response(null, { status: 201 });
  }
  const rows = db[table].filter(hit);
  if (method === 'PATCH') rows.forEach(r => Object.assign(r, body));
  if (method === 'DELETE') db[table] = db[table].filter(r => !hit(r));
  return Response.json(rows);
}
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input?.url ?? input));
  const method = init.method ?? 'GET';
  if (url.hostname === 'db.invalid') return rest(url, method, new Headers(init.headers), init.body ? JSON.parse(init.body) : null);
  if (url.hostname !== 'slack.com') throw new Error(`unexpected request to ${url}`);
  if (url.pathname.endsWith('users.list')) {
    return Response.json({ ok: true, members: [...[1, 2, 4].map(i => ({ id: `U${i}`, real_name: `S${i}` })), { id: 'U3', real_name: 'Cat C' }, { id: 'B', is_bot: true, real_name: 'Bot' }, { id: 'X', deleted: true, real_name: 'Gone' }] });
  }
  const body = JSON.parse(init.body);
  if (url.pathname.endsWith('conversations.open')) return Response.json({ ok: true, channel: { id: `D-${body.users}` } });
  slack.posts.push(body);
  return slack.answer();
};

const { NextRequest } = await import('next/server.js');
const route = await import('../src/app/api/design-quality/slack/route.ts');
const { buildScoreMessage } = await import('../src/lib/designQualitySlack.ts');
const { RUBRIC_KEYS } = await import('../src/lib/designQualityRubric.ts');
const req = (method, body) => new NextRequest('https://x.invalid/api/design-quality/slack?week=2026-12-07', { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const send = (designerId, extra = {}) => route.POST(req('POST', { designerId, slackUserId: `U${designerId}`, ...extra }));
const status = () => db.design_quality_slack_sends[0]?.status;

test('sends once, to the right person, with a link to My Quality', async () => {
  assert.equal((await send(1)).status, 200);
  assert.equal(slack.posts[0].channel, 'D-U1');
  assert.ok(JSON.stringify(slack.posts[0].blocks).includes('https://dash.invalid/dashboard?tab=quality'));
  assert.equal(status(), 'sent');
  assert.equal((await send(1)).status, 409);
  assert.equal(slack.posts.length, 1);
  assert.equal((await send(1, { again: true })).status, 200);
  assert.match(slack.posts[1].text, /^Updated/);
});

test('two people pressing send at once sends one message', async () => {
  const codes = (await Promise.all([send(1), send(1)])).map(r => r.status).sort();
  assert.deepEqual(codes, [200, 409]);
  assert.equal(slack.posts.length, 1);
});

test('refuses unfinished weeks, skipped or unmatched designers, and a match that changed', async () => {
  assert.equal((await send(2)).status, 409);
  assert.equal((await send(4)).status, 409);
  assert.equal((await send(3)).status, 409);
  assert.equal((await send(1, { slackUserId: 'U2' })).status, 409);
  assert.equal(slack.posts.length, 0);
  assert.equal(db.design_quality_slack_sends.length, 0);
});

test('a clear refusal from Slack can be retried; an unclear one is flagged, not repeated', async () => {
  slack.answer = () => Response.json({ ok: false, error: 'user_disabled' });
  assert.equal((await send(1)).status, 502);
  assert.equal(status(), undefined);
  slack.answer = () => { throw new Error('connection dropped'); };
  assert.equal((await send(1)).status, 502);
  assert.equal(status(), 'unknown');
  assert.equal((await send(1)).status, 409);
});

test('managers only; designers cannot send, match or look', async () => {
  globalThis.testUserId = 'designer';
  assert.equal((await send(1)).status, 403);
  assert.equal((await route.GET(req('GET'))).status, 403);
  assert.equal((await route.PUT(req('PUT', { designerId: 3, slackUserId: 'U3' }))).status, 403);
});

test('managers reach only their own location; GMs and admins reach everyone', async () => {
  const names = async () => (await (await route.GET(req('GET'))).json()).designers.map(d => d.name);
  db.design_quality_designers[2].location = 'Georgia';
  db.design_quality_designers[1].location = null;
  assert.deepEqual(await names(), ['Ann A']);

  globalThis.testUserId = 'georgia';
  assert.deepEqual(await names(), ['Cat C']);
  assert.equal((await send(1)).status, 403);
  assert.equal((await send(1, { again: true })).status, 403);
  for (const slackUserId of ['U3', null]) assert.equal((await route.PUT(req('PUT', { designerId: 1, slackUserId }))).status, 403);
  assert.equal((await route.PUT(req('PUT', { designerId: 3, slackUserId: 'U3' }))).status, 200);
  assert.equal((await send(3)).status, 200);

  globalThis.testUserId = 'nowhere'; // a missing location never matches a missing location
  assert.deepEqual(await names(), []);
  assert.equal((await send(1)).status, 403);
  assert.deepEqual(slack.posts.map(p => p.channel), ['D-U3']);

  for (const user of ['gm', 'admin']) {
    globalThis.testUserId = user;
    assert.deepEqual(await names(), ['Ann A', 'Bea B', 'Cat C']);
  }
  assert.equal((await send(1)).status, 200);
});

test('matching: suggests a same-name account, and one account can’t be two designers', async () => {
  const body = await (await route.GET(req('GET'))).json();
  assert.deepEqual(body.designers.map(d => d.name), ['Ann A', 'Bea B', 'Cat C']);
  assert.deepEqual(body.users.map(u => u.id).sort(), ['U1', 'U2', 'U3', 'U4']);
  assert.equal(body.designers[2].suggestedUserId, 'U3');
  assert.equal(body.designers[2].slackUserId, null); // still has to be confirmed
  assert.equal((await route.PUT(req('PUT', { designerId: 3, slackUserId: 'U1' }))).status, 409);
  assert.equal((await route.PUT(req('PUT', { designerId: 3, slackUserId: 'U3' }))).status, 200);
  assert.equal((await send(3)).status, 200);
});

test('message: compares weeks, shows notes safely, and stays within Slack’s limits', () => {
  const full = Object.fromEntries(RUBRIC_KEYS.map(k => [k, 1]));
  const frame = (id, weekOf, scores, criterionNotes = {}, notes = null) => ({ id, weekOf, orderNum: String(id), variantTitle: null, scores, criterionNotes, notes });
  const m = buildScoreMessage([
    frame(1, '2026-11-30', { ...full, bloom_tilt: 0 }),
    frame(2, '2026-12-07', { ...full, bloom_tilt: 0.5 }, { bloom_tilt: 'see <!channel> & fix' }, 'Great job!!\nSome scuffs.'),
  ], '2026-12-07', 'https://x.invalid');
  const text = JSON.stringify(m.blocks);
  assert.match(m.text, /week of Dec 7: 97\.8%/);
  assert.match(text, /▲ 2\.2 pts from the week of Nov 30/);
  assert.ok(text.includes('&lt;!channel&gt; &amp; fix'));
  assert.ok(text.includes('>Great job!!\\n>Some scuffs.'));
  assert.equal(buildScoreMessage([], '2026-12-07', 'x'), null);

  const long = 'x<'.repeat(3000);
  const worst = [1, 2, 3].map(i => frame(i, '2026-12-07', {}, Object.fromEntries(RUBRIC_KEYS.map(k => [k, long])), long));
  const big = buildScoreMessage(worst, '2026-12-07', 'https://x.invalid');
  assert.ok(big.blocks.every(b => !b.text || b.text.text.length <= 3000));
  assert.ok(big.blocks.length <= 50, `${big.blocks.length} blocks`);
});

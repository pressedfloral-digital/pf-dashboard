import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { canSendScoresTo, designerKey, errorMessage, loadOwnFrames, requireGrader } from '@/lib/designQuality';
import { buildScoreMessage } from '@/lib/designQualitySlack';
import { listSlackUsers, sendSlackDm, slackConnected, SlackError } from '@/lib/slack';

export const maxDuration = 60;

// A claim this old with no result means the send was cut off partway.
const STALE_MS = 2 * 60_000;
const OTHER_LOCATION = 'Managers can only send scores to designers at their own location';

interface Designer { id: number; week_of: string; designer_name: string; location: string | null; excluded: boolean }
interface Account { designer_name: string; slack_user_id: string; slack_name: string }
interface Send { designer_id: number; status: 'sending' | 'sent' | 'unknown'; attempted_at: string; sent_at: string | null; sent_by_name: string | null }

async function loadAccounts(): Promise<Map<string, Account>> {
  const { data, error } = await supabase.from('designer_slack_accounts').select('designer_name, slack_user_id, slack_name');
  if (error) throw error;
  // Keyed from the name each time, so a rename added later still matches.
  return new Map((data as Account[]).map(a => [designerKey(a.designer_name), a]));
}

const sendState = (s: Send) =>
  s.status === 'sending' && Date.now() - new Date(s.attempted_at).getTime() > STALE_MS ? 'unknown' : s.status;

// GET /api/design-quality/slack?week=YYYY-MM-DD
// Who can be sent their week, who has been, and which Slack account is theirs.
// Managers get only the designers at their own location.
export async function GET(req: NextRequest) {
  const grader = await requireGrader();
  if (grader instanceof NextResponse) return grader;
  if (!slackConnected()) return NextResponse.json({ connected: false, users: [], designers: [] });
  const week = req.nextUrl.searchParams.get('week') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) return NextResponse.json({ error: 'week is required' }, { status: 400 });
  try {
    const [users, accounts, designersRes, piecesRes] = await Promise.all([
      listSlackUsers(),
      loadAccounts(),
      supabase.from('design_quality_designers').select('id, week_of, designer_name, location, excluded').eq('week_of', week).eq('excluded', false),
      supabase.from('design_quality_pieces').select('designer_id, completed_at, updated_at').eq('week_of', week),
    ]);
    if (designersRes.error) throw designersRes.error;
    if (piecesRes.error) throw piecesRes.error;
    const designers = (designersRes.data as Designer[]).filter(d => canSendScoresTo(grader, d.location));
    const { data: sends, error } = await supabase.from('design_quality_slack_sends').select('*').in('designer_id', designers.map(d => d.id));
    if (error) throw error;

    const sendById = new Map((sends as Send[]).map(s => [s.designer_id, s]));
    const taken = new Set([...accounts.values()].map(a => a.slack_user_id));
    return NextResponse.json({
      connected: true,
      onlyLocation: grader.role === 'manager' ? grader.location : null,
      users,
      designers: designers.map(d => {
        const pieces = piecesRes.data.filter(p => p.designer_id === d.id);
        const account = accounts.get(designerKey(d.designer_name));
        const send = sendById.get(d.id);
        // Only a hint: a manager still has to confirm it.
        const sameName = users.filter(u => !taken.has(u.id) && designerKey(u.name.replace(/ \(.*\)$/, '')) === designerKey(d.designer_name));
        return {
          id: d.id,
          name: d.designer_name,
          total: pieces.length,
          graded: pieces.filter(p => p.completed_at).length,
          slackUserId: account?.slack_user_id ?? null,
          slackName: account?.slack_name ?? null,
          suggestedUserId: !account && sameName.length === 1 ? sameName[0].id : null,
          send: send ? {
            status: sendState(send),
            at: send.sent_at ?? send.attempted_at,
            by: send.sent_by_name,
            changed: !!send.sent_at && pieces.some(p => p.updated_at > send.attempted_at),
          } : null,
        };
      }).sort((a, b) => a.name.localeCompare(b.name)),
    });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

// PUT /api/design-quality/slack  { designerId, slackUserId | null }
// Remembers (or forgets) which Slack account is a designer's.
export async function PUT(req: NextRequest) {
  const grader = await requireGrader();
  if (grader instanceof NextResponse) return grader;
  if (!slackConnected()) return NextResponse.json({ error: 'Slack isn’t connected yet' }, { status: 400 });
  const { designerId, slackUserId } = (await req.json().catch(() => ({}))) as { designerId?: number; slackUserId?: string | null };
  if (!Number.isInteger(designerId)) return NextResponse.json({ error: 'designerId is required' }, { status: 400 });
  try {
    const { data: designer, error } = await supabase.from('design_quality_designers').select('designer_name, location').eq('id', designerId!).maybeSingle();
    if (error) throw error;
    if (!designer) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (!canSendScoresTo(grader, designer.location)) return NextResponse.json({ error: OTHER_LOCATION }, { status: 403 });
    const key = designerKey(designer.designer_name);
    if (!slackUserId) {
      const { error: delErr } = await supabase.from('designer_slack_accounts').delete().eq('designer_key', key);
      if (delErr) throw delErr;
      return NextResponse.json({ ok: true });
    }
    const user = (await listSlackUsers()).find(u => u.id === slackUserId);
    if (!user) return NextResponse.json({ error: 'That Slack account wasn’t found' }, { status: 400 });
    const { error: upErr } = await supabase.from('designer_slack_accounts').upsert({
      designer_key: key, designer_name: designer.designer_name, slack_user_id: user.id, slack_name: user.name,
      updated_by: grader.userId, updated_at: new Date().toISOString(),
    });
    if (upErr?.code === '23505') {
      return NextResponse.json({ error: `${user.name} is already matched to another designer` }, { status: 409 });
    }
    if (upErr) throw upErr;
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

// POST /api/design-quality/slack  { designerId, slackUserId, again? }
// Sends one designer their week. slackUserId is the account the manager saw, so
// a match changed meanwhile by someone else is refused rather than followed.
// `again` is for a deliberate repeat, after a correction or an unclear result.
export async function POST(req: NextRequest) {
  const grader = await requireGrader();
  if (grader instanceof NextResponse) return grader;
  if (!slackConnected()) return NextResponse.json({ error: 'Slack isn’t connected yet' }, { status: 400 });
  const { designerId, slackUserId, again } = (await req.json().catch(() => ({}))) as { designerId?: number; slackUserId?: string; again?: boolean };
  if (!Number.isInteger(designerId)) return NextResponse.json({ error: 'designerId is required' }, { status: 400 });
  const refuse = (error: string) => NextResponse.json({ error }, { status: 409 });

  try {
    const [designerRes, piecesRes, accounts, prevRes] = await Promise.all([
      supabase.from('design_quality_designers').select('id, week_of, designer_name, location, excluded').eq('id', designerId!).maybeSingle(),
      supabase.from('design_quality_pieces').select('completed_at').eq('designer_id', designerId!),
      loadAccounts(),
      supabase.from('design_quality_slack_sends').select('*').eq('designer_id', designerId!).maybeSingle(),
    ]);
    for (const r of [designerRes, piecesRes, prevRes]) if (r.error) throw r.error;
    const designer = designerRes.data as Designer | null;
    if (!designer) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (!canSendScoresTo(grader, designer.location)) return NextResponse.json({ error: OTHER_LOCATION }, { status: 403 });
    if (designer.excluded) return refuse('They’re skipped this week');
    if (!piecesRes.data!.length || piecesRes.data!.some(p => !p.completed_at)) return refuse('Not every frame is graded yet');
    const account = accounts.get(designerKey(designer.designer_name));
    if (!account || account.slack_user_id !== slackUserId) return refuse('Their Slack account changed. Close this and open it again.');

    const prev = prevRes.data as Send | null;
    if (prev && sendState(prev) === 'sending') return refuse('Already being sent');
    if (prev && !again) return refuse('Already sent');

    const link = `${process.env.NEXT_PUBLIC_APP_URL ?? req.nextUrl.origin}/dashboard?tab=quality`;
    const message = buildScoreMessage(await loadOwnFrames(designer.designer_name), designer.week_of, link, !!prev?.sent_at);
    if (!message) return refuse('Nothing graded to send');

    // Claim it first. Of two people sending at once, only one gets the row.
    const attemptedAt = new Date().toISOString();
    const claim = {
      status: 'sending', attempted_at: attemptedAt, sent_by: grader.userId, sent_by_name: grader.name, slack_user_id: account.slack_user_id,
    };
    if (prev) {
      const { data, error } = await supabase.from('design_quality_slack_sends').update(claim)
        .eq('designer_id', designer.id).eq('attempted_at', prev.attempted_at).select('designer_id');
      if (error) throw error;
      if (!data.length) return refuse('Already being sent');
    } else {
      const { error } = await supabase.from('design_quality_slack_sends').insert({ designer_id: designer.id, ...claim });
      if (error?.code === '23505') return refuse('Already being sent');
      if (error) throw error;
    }

    try {
      await sendSlackDm(account.slack_user_id, message);
    } catch (e) {
      const unclear = !(e instanceof SlackError) || e.maybeSent;
      // Put things back as they were if it definitely didn't go out.
      const row = supabase.from('design_quality_slack_sends');
      const { error } = unclear ? await row.update({ status: 'unknown' }).eq('designer_id', designer.id)
        : prev ? await row.update({ status: prev.status, attempted_at: prev.attempted_at, sent_by_name: prev.sent_by_name }).eq('designer_id', designer.id)
        : await row.delete().eq('designer_id', designer.id);
      if (error) console.error('[design-quality/slack] could not record a failed send', error.message);
      return NextResponse.json({
        error: unclear ? 'Slack didn’t confirm it. Check with them before sending again.' : (e as Error).message,
      }, { status: 502 });
    }

    // If this write fails the row stays 'sending' and shows as unconfirmed, never as unsent.
    const { error } = await supabase.from('design_quality_slack_sends')
      .update({ status: 'sent', sent_at: new Date().toISOString() }).eq('designer_id', designer.id);
    if (error) console.error('[design-quality/slack] sent, but could not record it', error.message);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

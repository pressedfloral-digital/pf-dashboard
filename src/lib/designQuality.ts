/** Server helpers shared by the /api/design-quality routes. */
import { NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { supabase } from '@/lib/supabase';
import type { QualifyingFrame } from '@/lib/designQualitySelection';
import type { Markup } from '@/lib/designQualityMarkup';
import { choosePicks, withoutRepeats } from '@/lib/designQualityPick';
import { normalizeAssignmentStaffName } from '@/lib/assignment-counts';
import { canonicalPayrollName } from '@/lib/payrollNames';
import { fetchAllRows } from '@/lib/fetchAllRows';
import type { MyFrame } from '@/lib/designQualityMine';

// Everyone's Design Quality grades are visible to, and entered by, admins,
// general managers and managers. Anyone else sees only their own graded
// frames, through My Quality on My Dashboard (requirePieceViewer below).
const GRADER_ROLES = new Set(['admin', 'general_manager', 'manager']);

export interface Grader {
  userId: string;
  name: string;
  role: string;
  location: string | null;
}

/**
 * Whether this grader may send scores to a designer at `location`. Managers
 * only message their own location; general managers and admins, anyone. A
 * designer with no location on record is left to GMs and admins.
 */
export function canSendScoresTo(grader: Pick<Grader, 'role' | 'location'>, location: string | null): boolean {
  return grader.role !== 'manager' || (!!location && grader.location === location);
}

export async function requireGrader(): Promise<Grader | NextResponse> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { data, error } = await supabase
    .from('user_profiles')
    .select('role, full_name, email, location')
    .eq('clerk_user_id', userId)
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data || !GRADER_ROLES.has(data.role)) {
    return NextResponse.json({ error: 'Design Quality is limited to managers and admins' }, { status: 403 });
  }
  return { userId, name: data.full_name || data.email || 'Unknown', role: data.role, location: data.location ?? null };
}

/**
 * The same key for every spelling of one person's name. Grades are stored
 * under the payroll spelling, which can differ from the name on their login.
 */
export function designerKey(name: string): string {
  return normalizeAssignmentStaffName(canonicalPayrollName(name));
}

/**
 * Whose frames My Quality shows: the caller's own, or `asMember`'s when a
 * grader is using "View as". Goes by team_member_name, which only Team Access
 * can set, and never by full_name. Null when the login has no team member name.
 */
export async function requireOwnName(asMember: string | null): Promise<{ name: string | null } | NextResponse> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { data, error } = await supabase
    .from('user_profiles').select('role, team_member_name').eq('clerk_user_id', userId).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'No profile' }, { status: 403 });
  const own = (data.team_member_name as string | null)?.trim() || null;
  if (!asMember || asMember.trim() === own) return { name: own };
  if (!GRADER_ROLES.has(data.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  return { name: asMember.trim() };
}

/**
 * Lets graders open any frame, and designers only their own once it's marked
 * graded. Returns the refusal, or null when allowed. Someone else's frame
 * reads as not found.
 */
export async function requirePieceViewer(pieceId: number): Promise<NextResponse | null> {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { data: profile, error } = await supabase
    .from('user_profiles').select('role, team_member_name').eq('clerk_user_id', userId).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (profile && GRADER_ROLES.has(profile.role)) return null;

  const notFound = NextResponse.json({ error: 'Not found' }, { status: 404 });
  const own = (profile?.team_member_name as string | null | undefined)?.trim();
  if (!own) return notFound;
  const { data: piece, error: pErr } = await supabase
    .from('design_quality_pieces').select('designer_id').eq('id', pieceId).not('completed_at', 'is', null).maybeSingle();
  if (pErr) return NextResponse.json({ error: errorMessage(pErr) }, { status: 500 });
  if (!piece) return notFound;
  const { data: designer, error: dErr } = await supabase
    .from('design_quality_designers').select('designer_name, excluded').eq('id', piece.designer_id).maybeSingle();
  if (dErr) return NextResponse.json({ error: errorMessage(dErr) }, { status: 500 });
  return designer && !designer.excluded && designerKey(designer.designer_name) === designerKey(own) ? null : notFound;
}

/**
 * One designer's graded frames since Jan 1 of last year, newest week first.
 * Frames still being graded, and weeks they were skipped for, are left out.
 */
export async function loadOwnFrames(name: string): Promise<MyFrame[]> {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
  const since = `${Number(today.slice(0, 4)) - 1}-01-01`;
  const designers = await fetchAllRows<{ id: number; designer_name: string }>((from, to) =>
    supabase.from('design_quality_designers')
      .select('id, designer_name')
      .gte('week_of', since)
      .eq('excluded', false)
      .order('id')
      .range(from, to));
  const key = designerKey(name);
  const ids = designers.filter(d => designerKey(d.designer_name) === key).map(d => d.id);
  if (!ids.length) return [];
  const { data, error } = await supabase
    .from('design_quality_pieces')
    .select('id, week_of, order_num, variant_title, scores, criterion_notes, notes')
    .in('designer_id', ids)
    .not('completed_at', 'is', null)
    .order('week_of', { ascending: false })
    .order('slot');
  if (error) throw error;
  return data.map(p => ({
    id: p.id,
    weekOf: p.week_of,
    orderNum: p.order_num,
    variantTitle: p.variant_title,
    scores: p.scores ?? {},
    criterionNotes: p.criterion_notes ?? {},
    notes: p.notes,
  }));
}

/** Private Supabase Storage bucket holding the design templates. */
export const TEMPLATE_BUCKET = 'design-templates';

/** Error text for the API response — plain English when the tables aren't set up yet. */
export function errorMessage(e: unknown): string {
  const msg = String((e as { message?: string })?.message ?? e);
  if (/markup/.test(msg) && /schema cache|does not exist/.test(msg)) {
    return 'Photo markup can’t be saved yet — run supabase/migrations/20261203000000_design_quality_photo_markup.sql in Supabase first.';
  }
  if (/slack_(accounts|sends)/.test(msg) && /schema cache|does not exist/.test(msg)) {
    return 'Sending to Slack isn’t set up in the database yet — run supabase/migrations/20261217000000_design_quality_slack.sql in Supabase first.';
  }
  if (/design_quality_(designers|pieces)/.test(msg) && /schema cache|does not exist/.test(msg)) {
    return 'Design Quality isn’t set up in the database yet — run supabase/migrations/20261124000000_design_quality_grading.sql in Supabase first.';
  }
  return msg;
}

export interface DesignerRow {
  id: number;
  week_of: string;
  designer_name: string;
  location: string | null;
  hours: number | null;
  frames_available: number;
  candidate_frames: QualifyingFrame[];
  target_count: number;
  excluded: boolean;
}

export interface PieceRow {
  id: number;
  designer_id: number;
  week_of: string;
  slot: number;
  order_num: string;
  order_product_uuid: string;
  variant_title: string | null;
  first_no_response_at: string;
  rubric_version: string;
  scores: Record<string, number>;
  criterion_notes: Record<string, string>;
  notes: string | null;
  seconds_spent: number;
  completed_at: string | null;
  graded_by_name: string | null;
  updated_at: string;
  markup?: Markup | null;
}

/** True when there's grading work on the frame that a swap would throw away. */
export function isGraded(p: Pick<PieceRow, 'completed_at' | 'scores' | 'markup'>): boolean {
  return !!p.completed_at || Object.keys(p.scores ?? {}).length > 0 || !!p.markup;
}

/**
 * A designer's candidate frames, minus any order already picked in another
 * week, so nothing is graded twice. Matched by order number because that's
 * all the imported Google Sheet grades recorded, and some of those sit in an
 * earlier week than the frame's first No Response date.
 */
export async function eligibleFrames(designer: Pick<DesignerRow, 'week_of' | 'candidate_frames'>): Promise<QualifyingFrame[]> {
  const orders = [...new Set(designer.candidate_frames.map(f => f.orderNum))];
  if (!orders.length) return [];
  const { data, error } = await supabase
    .from('design_quality_pieces')
    .select('order_num')
    .in('order_num', orders)
    .neq('week_of', designer.week_of);
  if (error) throw error;
  return withoutRepeats(designer.candidate_frames, (data ?? []).map(r => r.order_num as string));
}

/**
 * Brings a designer's picked pieces up to target_count by drawing random,
 * not-yet-picked frames from their candidates (preferring orders not already
 * picked — see choosePicks) into the lowest free slots.
 * Returns how many were added.
 */
export async function fillPieces(designer: DesignerRow, existing: PieceRow[]): Promise<number> {
  const need = designer.target_count - existing.length;
  if (need <= 0) return 0;
  const picks = choosePicks(
    await eligibleFrames(designer),
    existing.map(p => ({ orderNum: p.order_num, orderProductUuid: p.order_product_uuid })),
    need,
  );
  if (!picks.length) return 0;
  const usedSlots = new Set(existing.map(p => p.slot));
  const freeSlots: number[] = [];
  for (let s = 1; freeSlots.length < picks.length; s++) if (!usedSlots.has(s)) freeSlots.push(s);
  const { error } = await supabase.from('design_quality_pieces').insert(
    picks.map((f, i) => ({
      designer_id: designer.id,
      week_of: designer.week_of,
      slot: freeSlots[i],
      order_num: f.orderNum,
      order_product_uuid: f.orderProductUuid,
      variant_title: f.variantTitle,
      first_no_response_at: f.firstNoResponseAt,
    })),
  );
  if (error) throw error;
  return picks.length;
}

/** Everything the grading page needs for one week. */
export async function loadWeek(weekOf: string) {
  const [designersRes, piecesRes] = await Promise.all([
    supabase.from('design_quality_designers').select('*').eq('week_of', weekOf),
    supabase.from('design_quality_pieces').select('*').eq('week_of', weekOf).order('slot'),
  ]);
  if (designersRes.error) throw designersRes.error;
  if (piecesRes.error) throw piecesRes.error;
  const pieces = (piecesRes.data ?? []) as PieceRow[];
  const designers = ((designersRes.data ?? []) as DesignerRow[])
    .map(({ candidate_frames, ...d }) => {
      // Other designers who also uploaded to a picked frame, for the warning.
      const others = new Map((candidate_frames ?? []).map(f => [f.orderProductUuid, f.otherDesigners ?? []]));
      return {
        ...d,
        hours: d.hours === null ? null : Number(d.hours),
        unpicked_count: Math.max(0, (candidate_frames?.length ?? 0) - pieces.filter(p => p.designer_id === d.id).length),
        pieces: pieces
          .filter(p => p.designer_id === d.id)
          .map(p => ({ ...p, other_designers: others.get(p.order_product_uuid) ?? [] })),
      };
    })
    .sort((a, b) =>
      Number(a.excluded) - Number(b.excluded)
      || (a.location ?? '~').localeCompare(b.location ?? '~')
      || a.designer_name.localeCompare(b.designer_name));
  return { weekOf, generated: designers.length > 0, designers };
}

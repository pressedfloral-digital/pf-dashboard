import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { getAccess, forbidden } from '@/lib/routeAccess';

// Access: anyone who can see Scheduling can read the log; adding needs
// Utah edit rights (resin work all happens in Utah); removing needs Utah
// edit rights or to be the person who logged it.

const KINDS = ['mistake', 'mess_up'] as const;
type Kind = typeof KINDS[number];

export interface ResinMessUpRow {
  id:              number;
  member_id:       string;
  member_name:     string;
  order_number:    string;
  inventory_used:  string;
  kind:            Kind;
  occurred_on:     string;
  created_by:      string | null;
  created_by_name: string | null;
  created_at:      string;
}

const COLUMNS = 'id, member_id, member_name, order_number, inventory_used, kind, occurred_on, created_by, created_by_name, created_at';

// ── GET /api/resin/mess-ups?month=YYYY-MM ────────────────────────────────────
export async function GET(req: NextRequest) {
  const access = await getAccess();
  if (access instanceof NextResponse) return access;
  if (!access.permissions.canViewScheduling) return forbidden('You don\'t have access to Scheduling');

  const month = req.nextUrl.searchParams.get('month') ?? '';
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json({ error: 'month must be YYYY-MM' }, { status: 400 });
  }
  const [y, m] = month.split('-').map(Number);
  const start = `${month}-01`;
  const next  = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;

  try {
    const { data, error } = await supabase
      .from('resin_mess_ups')
      .select(COLUMNS)
      .gte('occurred_on', start)
      .lt('occurred_on', next)
      .order('occurred_on', { ascending: false })
      .order('id', { ascending: false });
    if (error) throw error;
    return NextResponse.json({ messUps: (data ?? []) as ResinMessUpRow[] });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// ── POST /api/resin/mess-ups ─────────────────────────────────────────────────
// Body: { memberId, memberName, orderNumber, inventoryUsed, kind, occurredOn? }
export async function POST(req: NextRequest) {
  const access = await getAccess();
  if (access instanceof NextResponse) return access;
  if (!access.permissions.canEditUtah) return forbidden('Only Utah managers can log resin mess-ups');

  const body = await req.json().catch(() => null) as {
    memberId?: string; memberName?: string; orderNumber?: string;
    inventoryUsed?: string; kind?: string; occurredOn?: string;
  } | null;

  const memberId      = body?.memberId?.trim();
  const memberName    = body?.memberName?.trim();
  const orderNumber   = body?.orderNumber?.trim().replace(/^#/, '');
  const inventoryUsed = (body?.inventoryUsed ?? '').trim();
  const kind          = body?.kind as Kind | undefined;
  const occurredOn    = body?.occurredOn;

  if (!memberId || !memberName) return NextResponse.json({ error: 'Pick a team member' }, { status: 400 });
  if (!orderNumber)             return NextResponse.json({ error: 'Enter an order number' }, { status: 400 });
  if (!kind || !KINDS.includes(kind)) return NextResponse.json({ error: 'Pick mistake or mess-up' }, { status: 400 });
  if (occurredOn && !/^\d{4}-\d{2}-\d{2}$/.test(occurredOn)) {
    return NextResponse.json({ error: 'Date must be YYYY-MM-DD' }, { status: 400 });
  }

  try {
    const { data, error } = await supabase
      .from('resin_mess_ups')
      .insert({
        member_id: memberId,
        member_name: memberName,
        order_number: orderNumber,
        inventory_used: inventoryUsed,
        kind,
        ...(occurredOn ? { occurred_on: occurredOn } : {}),
        created_by: access.userId,
        created_by_name: access.name,
      })
      .select(COLUMNS)
      .single();
    if (error) throw error;
    return NextResponse.json({ messUp: data as ResinMessUpRow });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// ── DELETE /api/resin/mess-ups?id=123 ────────────────────────────────────────
// Whoever logged it, or a Utah editor, can remove an entry.
export async function DELETE(req: NextRequest) {
  const access = await getAccess();
  if (access instanceof NextResponse) return access;

  const id = Number(req.nextUrl.searchParams.get('id'));
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'id is required' }, { status: 400 });

  try {
    const { data: row, error: fetchError } = await supabase
      .from('resin_mess_ups')
      .select('created_by')
      .eq('id', id)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (row.created_by !== access.userId && !access.permissions.canEditUtah) {
      return forbidden('Only the person who logged this, or a Utah manager, can remove it');
    }

    const { error } = await supabase.from('resin_mess_ups').delete().eq('id', id);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

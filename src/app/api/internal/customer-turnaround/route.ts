import { type NextRequest, NextResponse } from 'next/server';
import { hasBearerSecret } from '@/lib/bearerSecret';
import { isIntakeMonday, publishedDesignMonday } from '@/lib/publishedBloomUpdate';
import { supabase } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };

export async function GET(req: NextRequest) {
  const secret = process.env.CUSTOMER_TURNAROUND_READ_SECRET;
  if (!secret?.trim()) return new NextResponse(null, { status: 204, headers });
  if (!hasBearerSecret(req.headers.get('authorization'), secret)) {
    return new NextResponse(null, { status: 401, headers });
  }

  const { searchParams } = req.nextUrl;
  const location = searchParams.get('location');
  const intakeMonday = searchParams.get('intakeMonday') ?? '';
  const lineItemId = searchParams.get('lineItemId') ?? '';
  if ((location !== 'Utah' && location !== 'Georgia') || !isIntakeMonday(intakeMonday)
      || !/^[1-9]\d{0,18}$/.test(lineItemId)) {
    return new NextResponse(null, { status: 400, headers });
  }

  try {
    const { data: latest, error } = await supabase.from('biweekly_bloom_updates')
      .select('sent_at, rows')
      .eq('location', location)
      .not('sent_at', 'is', null)
      .order('sent_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!Array.isArray(latest?.rows)) return new NextResponse(null, { status: 204, headers });

    const matches = latest.rows.filter(row => row?.weekOf === intakeMonday);
    const estimatedDesignDate = matches.length === 1
      ? publishedDesignMonday(location, latest.sent_at, matches[0].weeksUntilDesigned)
      : null;
    if (!estimatedDesignDate) return new NextResponse(null, { status: 204, headers });

    // A bouquet product can keep its original catalog ID after Ops switches
    // its line to bloom stock. Check that single tracked line by its primary key.
    const { data: bloomStock, error: trackingError } = await supabase.from('bloom_stock_order_tracking')
      .select('line_item_id')
      .eq('line_item_id', lineItemId)
      .maybeSingle();
    if (trackingError) throw trackingError;
    if (bloomStock) return new NextResponse(null, { status: 204, headers });

    return NextResponse.json({ estimatedDesignDate, updateSentAt: latest.sent_at }, { headers });
  } catch {
    console.error('[customer-turnaround] Published Bloom Update lookup failed');
    return new NextResponse(null, { status: 503, headers });
  }
}

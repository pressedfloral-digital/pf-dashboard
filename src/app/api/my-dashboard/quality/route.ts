import { NextRequest, NextResponse } from 'next/server';
import { errorMessage, loadOwnFrames, requireOwnName } from '@/lib/designQuality';

// GET /api/my-dashboard/quality
// The signed-in designer's own graded frames since Jan 1 of last year. Frames
// still being graded, and weeks they were skipped for, are left out.
// ?memberName= is for "View as", and only graders can pass someone else's.
export async function GET(req: NextRequest) {
  const who = await requireOwnName(req.nextUrl.searchParams.get('memberName'));
  if (who instanceof NextResponse) return who;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
  if (!who.name) return NextResponse.json({ linked: false, frames: [], today });

  try {
    return NextResponse.json({ linked: true, frames: await loadOwnFrames(who.name), today });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

import { NextResponse } from 'next/server';
import { requirePreviewAccess } from '@/lib/previewAccess';

// Data for the Preview tab. Every route behind that tab must start with
// requirePreviewAccess() — hiding the tab alone doesn't stop direct fetches.
export async function GET() {
  const denied = await requirePreviewAccess();
  if (denied) return denied;

  return NextResponse.json({ ok: true, generatedAt: new Date().toISOString() });
}

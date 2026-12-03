import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { requireGrader } from '@/lib/designQuality';

const BUCKET = 'design-templates';

// GET /api/design-quality/templates
// The design templates a grader can lay over a photo. They're image files in a
// private Supabase Storage bucket (this repo is public), so adding one is just
// an upload. The file name, without its extension, is what graders see.
export async function GET() {
  const grader = await requireGrader();
  if (grader instanceof NextResponse) return grader;
  const { data } = await supabase.storage.from(BUCKET).list('', { limit: 500, sortBy: { column: 'name', order: 'asc' } });
  // Numeric, so 8x10 comes before 11x14.
  const files = (data ?? []).map(f => f.name).filter(n => /\.(png|svg|webp)$/i.test(n))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!files.length) return NextResponse.json({ templates: [] });
  const { data: urls, error } = await supabase.storage.from(BUCKET).createSignedUrls(files, 12 * 3600);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({
    templates: urls.filter(u => u.path && u.signedUrl).map(u => ({ file: u.path, name: u.path!.replace(/\.[^.]+$/, ''), url: u.signedUrl })),
  });
}

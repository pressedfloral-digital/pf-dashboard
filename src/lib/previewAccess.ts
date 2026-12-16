import { auth } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/errorMessage';
import { retryDropped } from '@/lib/retryDropped';

// Who can see the in-progress "Preview" tab: every general manager, plus the
// accounts in PREVIEW_VIEW_USER_IDS, a comma-separated list of Clerk user IDs
// (user_profiles.clerk_user_id), e.g. "user_abc123,user_def456".
//
// Admins aren't included by role on purpose; add one to the list instead. To
// roll the tab out wider, add the role here.
const PREVIEW_ROLES = new Set(['general_manager']);

function allowedIds(): Set<string> {
  return new Set(
    (process.env.PREVIEW_VIEW_USER_IDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export function canViewPreview(clerkUserId: string | null | undefined, role: string | null | undefined): boolean {
  return !!clerkUserId && (allowedIds().has(clerkUserId) || PREVIEW_ROLES.has(role ?? ''));
}

// For API routes backing the Preview tab. Returns a 404 response (so the
// route doesn't advertise that it exists) when the signed-in user can't see
// the tab, or null when the request may proceed.
export async function requirePreviewAccess(): Promise<NextResponse | null> {
  const { userId } = await auth();
  if (canViewPreview(userId, null)) return null; // on the list: no role needed
  if (userId) {
    try {
      const role = await retryDropped(async () => {
        const { data, error } = await supabase
          .from('user_profiles').select('role').eq('clerk_user_id', userId).maybeSingle();
        if (error) throw error;
        return data?.role as string | null | undefined;
      });
      if (canViewPreview(userId, role)) return null;
    } catch (e) {
      return NextResponse.json({ error: `Couldn't check your access: ${errorMessage(e)}` }, { status: 500 });
    }
  }
  return NextResponse.json({ error: 'Not found' }, { status: 404 });
}

import { auth } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';

// Who can see the in-progress "Preview" tab. Set PREVIEW_VIEW_USER_IDS to a
// comma-separated list of Clerk user IDs (user_profiles.clerk_user_id), e.g.
// "user_abc123,user_def456". Unset or empty means nobody sees it.
//
// Gated on specific accounts rather than a role on purpose: role === 'admin'
// would show it to every admin. To roll it out wider later, swap this check
// for a role/permission check in /api/auth/me and the preview API routes.
function allowedIds(): Set<string> {
  return new Set(
    (process.env.PREVIEW_VIEW_USER_IDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export function canViewPreview(clerkUserId: string | null | undefined): boolean {
  return !!clerkUserId && allowedIds().has(clerkUserId);
}

// For API routes backing the Preview tab. Returns a 404 response (so the
// route doesn't advertise that it exists) when the signed-in user isn't on
// the allowlist, or null when the request may proceed.
export async function requirePreviewAccess(): Promise<NextResponse | null> {
  const { userId } = await auth();
  if (!canViewPreview(userId)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  return null;
}

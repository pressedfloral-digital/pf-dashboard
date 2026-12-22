// Who can see the Team flow planner tab on Scheduling: only the accounts listed
// here (user_profiles.clerk_user_id), whatever their role. To roll it out wider,
// add accounts, or allow a role the way canViewPreview does.
const TEAM_FLOW_USER_IDS = new Set(['user_3IsptbBkKbRvF1plwGCxJiJtaON']);

export function canViewTeamFlow(clerkUserId: string | null | undefined): boolean {
  return !!clerkUserId && TEAM_FLOW_USER_IDS.has(clerkUserId);
}

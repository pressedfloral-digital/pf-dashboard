// Who can see the Team flow planner tab on Scheduling: every general manager,
// plus the accounts listed here (user_profiles.clerk_user_id), whatever their
// role. Admins aren't included by role on purpose. To roll it out wider, add
// accounts or roles.
const TEAM_FLOW_ROLES = new Set(['general_manager']);
const TEAM_FLOW_USER_IDS = new Set(['user_3IsptbBkKbRvF1plwGCxJiJtaON']);

export function canViewTeamFlow(clerkUserId: string | null | undefined, role: string | null | undefined): boolean {
  return !!clerkUserId && (TEAM_FLOW_USER_IDS.has(clerkUserId) || TEAM_FLOW_ROLES.has(role ?? ''));
}

'use client';
import { useMemo, useState } from 'react';
import { PipelineSection } from './PipelineSection';
import { ResponseTimeSection } from './ResponseTimeSection';
import { EventDateSection } from './EventDateSection';
import { SortedLocationSection } from './SortedLocationSection';
import ScorecardTab from "./ScorecardTab";
import AllKpisPage from "./AllKpisPage";
import { GrowthDistributionPage } from './GrowthDistributionPage';
import { SchedulePage } from './SchedulePage';
import UserManagementPage from './UserManagementPage';
import MyDashboardClient from './MyDashboardClient';
import LaborCostPage from './LaborCostPage';
import InventoryPage from './InventoryPage';
import DesignQualityPage from './DesignQualityPage';
import PreviewPage from './PreviewPage';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { HelpTip, HelpTipProvider, HelpToggle } from './HelpTip';
import { getLocationQueues, useLocationSnapshot } from './useLocationSnapshot';

interface PipelineCount {
  status: string;
  location: string;
  count: number;
}

export function DashboardClient({ pipeline }: { pipeline: PipelineCount[] }) {
  // Redirect user role to personal dashboard handled server-side
  const { user, realUser, loading: userLoading, error: userError, retry: retryUser } = useCurrentUser();

  if (userLoading) {
    return (
      <div className="py-16 text-center text-sm text-slate-500">
        Loading your dashboard…
      </div>
    );
  }

  if (userError || !user) {
    return (
      <div className="py-16 text-center text-sm text-rose-600">
        Unable to load your dashboard access{userError ? `: ${userError}` : ''}.{' '}
        <button onClick={retryUser} className="underline font-medium">Try again</button>
      </div>
    );
  }

  // User role sees their personal dashboard inline
  if (user.profile.role === 'user') {
    return <MyDashboardClient profile={user.profile} />;
  }

  return <DepartmentDashboard
    key={JSON.stringify([realUser?.profile.clerk_user_id, user.profile.clerk_user_id, user.profile.role])}
    pipeline={pipeline}
    user={user}
  />;
}

function DepartmentDashboard({ pipeline, user }: {
  pipeline: PipelineCount[];
  user: NonNullable<ReturnType<typeof useCurrentUser>['user']>;
}) {
  const [mainTab, setMainTab] = useState<'dashboard' | 'scheduling' | 'inventory' | 'scorecards' | 'kpis' | 'designQuality' | 'growth' | 'labor' | 'team' | 'preview'>('dashboard');
  const { data, loading, error, load } = useLocationSnapshot();

  const locations = useMemo(() => {
    const locs = [...new Set(pipeline.map(r => r.location))].filter(Boolean).sort();
    return ['All', ...locs];
  }, [pipeline]);

  const [location, setLocation] = useState('Utah');
  const utahQueues = data ? getLocationQueues(data.Utah) : undefined;
  const georgiaQueues = data ? getLocationQueues(data.Georgia) : undefined;

  // Matches the roles requireGrader() allows in src/lib/designQuality.ts.
  const canGradeDesign = ['admin', 'general_manager', 'manager'].includes(user.profile.role);

  return (
    <HelpTipProvider>
    <div className="space-y-6">

      {/* ── Top-level tab bar ─────────────────────────────────────────────────── */}
      <div className="flex border-b border-slate-200">
        {([
          ['dashboard',  'Department Dashboard'],
          ...((user?.permissions.canViewScheduling ?? false) ? [['scheduling', 'Scheduling'] as const] : []),
          ...((user?.permissions.canViewScheduling ?? false) ? [['inventory', 'Inventory'] as const] : []),
          ...((user?.permissions.canViewScorecards ?? false) ? [['scorecards',  'Scorecards'] as const] : []),
          ...((user?.permissions.canViewScorecards ?? false) ? [['kpis', 'All KPIs'] as const] : []),
          ...(canGradeDesign ? [['designQuality', 'Design Quality'] as const] : []),
          ...((user?.permissions.canViewScheduling ?? false) ? [['growth', 'Growth & Distribution'] as const] : []),
          ...(user?.profile.role === 'admin'      ? [['labor', 'Labor Cost'] as const] : []),
          ...(user?.permissions.canManageUsers    ? [['team', 'Team Access'] as const] : []),
          ...(user?.permissions.canViewPreview    ? [['preview', 'Preview'] as const] : []),
        ] as const).map(([id, label]) => (
          <button
            key={id}
            onClick={() => {
              if (id === 'dashboard' && mainTab !== 'dashboard') void load({ reusePending: true });
              setMainTab(id);
            }}
            className={`px-6 py-3 text-sm font-medium border-b-2 -mb-px transition-colors ${
              mainTab === id
                ? 'border-indigo-600 text-indigo-600'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            <HelpTip id={`tab.${id}`}>{label}</HelpTip>
          </button>
        ))}
        <HelpToggle />
      </div>

      {/* ── DASHBOARD TAB ────────────────────────────────────────────────────── */}
      {mainTab === 'dashboard' && (
        <div className="space-y-8">
          <div className="flex items-center gap-3">
            <HelpTip id="dash.location" className="text-xs font-semibold uppercase tracking-wide text-slate-500">Location</HelpTip>
            <div className="flex gap-1.5 flex-wrap">
              {locations.map(loc => (
                <button
                  key={loc}
                  onClick={() => setLocation(loc)}
                  className={`px-3 py-1 text-xs rounded-full font-medium transition-colors ${
                    location === loc
                      ? 'bg-indigo-600 text-white'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {loc}
                </button>
              ))}
            </div>
          </div>
          <PipelineSection pipeline={pipeline} location={location} departmentFilter={user?.profile.role === 'manager' ? user?.profile.department : null} />
          <SortedLocationSection data={data} loading={loading} error={error} load={load} />
          <EventDateSection />
          <ResponseTimeSection location={location} />
        </div>
      )}

      {/* ── INVENTORY TAB ───────────────────────────────────────────────────── */}
      {mainTab === 'inventory' && user.permissions.canViewScheduling && <InventoryPage />}
      {/* ── SCORECARDS TAB ──────────────────────────────────────────────────── */}
      {mainTab === 'scorecards' && user.permissions.canViewScorecards && <ScorecardTab />}
      {/* ── ALL KPIs TAB ────────────────────────────────────────────────────────── */}
      {mainTab === 'kpis' && user.permissions.canViewScorecards && <AllKpisPage />}
      {/* ── DESIGN QUALITY TAB (managers/admins; API enforces it too) ─────── */}
      {mainTab === 'designQuality' && canGradeDesign && <DesignQualityPage />}
      {/* ── GROWTH & DISTRIBUTION TAB ────────────────────────────────────────── */}
      {mainTab === 'growth' && user.permissions.canViewScheduling && <GrowthDistributionPage />}
      {/* ── LABOR COST TAB (admins only; API enforces it too) ─────────────── */}
      {mainTab === 'labor' && user?.profile.role === 'admin' && <LaborCostPage />}
      {/* ── TEAM ACCESS TAB ─────────────────────────────────────────────────── */}
      {mainTab === 'team' && user.permissions.canManageUsers && <UserManagementPage />}
      {/* ── PREVIEW TAB (GMs and allowlisted users; API enforces it too) ──── */}
      {mainTab === 'preview' && user.permissions.canViewPreview && (
        <PreviewPage key={user.profile.clerk_user_id} profile={user.profile} />
      )}
      {/* ── SCHEDULING TAB ───────────────────────────────────────────────────── */}
      {mainTab === 'scheduling' && user.permissions.canViewScheduling && (
        <SchedulePage
          utahDesignable={utahQueues?.designable}
          georgiaDesignable={georgiaQueues?.designable}
          utahPreservation={utahQueues?.preservation}
          georgiaPreservation={georgiaQueues?.preservation}
          utahFulfillment={utahQueues?.fulfillment}
          georgiaFulfillment={georgiaQueues?.fulfillment}
          countsLoading={data === null}
          canEditUtah={user?.permissions.canEditUtah ?? false}
          canEditGeorgia={user?.permissions.canEditGeorgia ?? false}
          canViewCPO={user?.permissions.canViewCPO ?? false}
          canViewTeamFlow={user?.permissions.canViewTeamFlow ?? false}
          userLocation={user?.profile.location ?? null}
          userDepartment={user?.profile.department ?? null}
          userRole={user?.profile.role ?? 'admin'}
        />
      )}

    </div>
    </HelpTipProvider>
  );
}

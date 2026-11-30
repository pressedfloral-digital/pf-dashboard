import type { SupabaseClient } from '@supabase/supabase-js';
import type { SettingsOp } from './settingsPatch';

export interface PatchResult { value: unknown; version: number; conflict: boolean }

// Applies path-level changes to one schedule_settings row atomically — see
// apply_schedule_settings_patch in
// supabase/migrations/20261130120000_schedule_settings_patch_and_history.sql.
// With expectedVersion, nothing is written if the row has changed since
// (conflict: true, with the current value).
export async function applySettingsPatch(
  supabase: SupabaseClient,
  args: { location: string; key: string; ops: SettingsOp[]; updatedBy: string; expectedVersion?: number | null },
): Promise<PatchResult> {
  const { data, error } = await supabase.rpc('apply_schedule_settings_patch', {
    p_location: args.location,
    p_key: args.key,
    p_ops: args.ops,
    p_updated_by: args.updatedBy,
    p_expected_version: args.expectedVersion ?? null,
  });
  if (error) throw new Error(error.message);
  const r = data as { value: unknown; version: number | string; conflict: boolean };
  return { value: r.value, version: Number(r.version), conflict: !!r.conflict };
}

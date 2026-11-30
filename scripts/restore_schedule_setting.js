#!/usr/bin/env node
// Roll one schedule_settings value back to an earlier copy from
// schedule_settings_history (see
// supabase/migrations/20261130120000_schedule_settings_patch_and_history.sql).
//
//   List copies:  node scripts/restore_schedule_setting.js --location Utah --key presRoster
//   Preview one:  node scripts/restore_schedule_setting.js --location Utah --key presRoster --id 123
//   Restore it:   node scripts/restore_schedule_setting.js --location Utah --key presRoster --id 123 --apply
//
// Restoring is itself an update, so the value being replaced is copied to
// history first — a restore can be undone the same way.
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment.
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

function summarize(value) {
  if (value === null || value === undefined) return 'empty';
  if (Array.isArray(value)) return `${value.length} entries`;
  if (typeof value === 'object') return `${Object.keys(value).length} keys`;
  return JSON.stringify(value);
}

function names(value) {
  const members = Array.isArray(value) ? value : (value && typeof value === 'object' ? Object.values(value) : []);
  return members
    .filter(m => m && typeof m === 'object' && typeof m.name === 'string')
    .map(m => (m._removed ? `${m.name} (removed)` : m.name));
}

async function main() {
  const location = arg('location');
  const key = arg('key');
  const id = arg('id');
  const apply = process.argv.includes('--apply');
  if (!location || !key) {
    console.error('Usage: --location <Utah|Georgia|Global> --key <settingKey> [--id <historyId> [--apply]]');
    process.exit(1);
  }

  const { data: current, error: curErr } = await supabase
    .from('schedule_settings').select('value, version, updated_by, updated_at')
    .eq('location', location).eq('key', key).maybeSingle();
  if (curErr) { console.error(curErr); process.exit(1); }

  if (!id) {
    const { data, error } = await supabase
      .from('schedule_settings_history')
      .select('id, version, updated_by, updated_at, archived_at, reason, value')
      .eq('location', location).eq('key', key)
      .order('archived_at', { ascending: false }).limit(50);
    if (error) { console.error(error); process.exit(1); }
    console.log(`Current: version ${current?.version ?? '—'}, ${summarize(current?.value)}, saved ${current?.updated_at ?? '—'} by ${current?.updated_by ?? '—'}`);
    console.log(`\n${data.length} earlier copies (newest first):`);
    for (const h of data) {
      console.log(`  id ${h.id}  v${h.version}  saved ${h.updated_at} by ${h.updated_by}  (replaced ${h.archived_at} by ${h.reason})  ${summarize(h.value)}`);
    }
    return;
  }

  const { data: copy, error } = await supabase
    .from('schedule_settings_history').select('*')
    .eq('id', Number(id)).eq('location', location).eq('key', key).maybeSingle();
  if (error) { console.error(error); process.exit(1); }
  if (!copy) { console.error(`No history row ${id} for ${location}/${key}`); process.exit(1); }

  console.log(`Current : ${summarize(current?.value)}`);
  console.log(`Restore : ${summarize(copy.value)} (saved ${copy.updated_at} by ${copy.updated_by})`);
  const before = new Set(names(current?.value)), after = new Set(names(copy.value));
  const gone = [...before].filter(n => !after.has(n)), back = [...after].filter(n => !before.has(n));
  if (gone.length) console.log(`  Would drop: ${gone.join(', ')}`);
  if (back.length) console.log(`  Would add back: ${back.join(', ')}`);

  if (!apply) { console.log('\nDry run — add --apply to restore.'); return; }

  const { error: upErr } = await supabase
    .from('schedule_settings')
    .upsert(
      { location, key, value: copy.value, updated_by: `restore:${copy.id}`, updated_at: new Date().toISOString() },
      { onConflict: 'location,key' }
    );
  if (upErr) { console.error(upErr); process.exit(1); }
  console.log('\nRestored. Open dashboard tabs pick it up within a minute.');
}

main();

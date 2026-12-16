-- Every time an order product moved to a new status, from the PF API's
-- /OrderProducts/Changes feed. The Preview tab's Status Ownership view counts
-- days in status from these. The feed is slow (~14s a page), so
-- /api/cron/sync-status-changes copies it here. See src/lib/statusChanges.ts.
create table if not exists pf_status_changes (
  history_uuid       uuid primary key,
  order_product_uuid uuid not null,
  status             text not null,
  location           text,
  entered_at         timestamptz not null, -- when it took effect, including staff date corrections
  recorded_at        timestamptz not null  -- when it was logged; never changes, so it sets the order
);
create index if not exists pf_status_changes_product_idx
  on pf_status_changes (order_product_uuid, recorded_at desc, history_uuid desc);
alter table pf_status_changes enable row level security;

-- The newest status change for each of the given order products, as
-- { order_product_uuid: { status, entered_at } }. One JSON value rather than
-- rows, so the API's 1,000-row limit doesn't cut it short.
create or replace function pf_latest_status_changes(product_uuids uuid[])
returns jsonb
language sql stable
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_object_agg(p.id, jsonb_build_object('status', c.status, 'entered_at', c.entered_at)), '{}'::jsonb)
  from (select distinct unnest(product_uuids) as id) p
  cross join lateral (
    select status, entered_at
    from pf_status_changes
    where order_product_uuid = p.id
    order by recorded_at desc, history_uuid desc
    limit 1
  ) c;
$$;

-- Median days order products spent in each status, over stays that ended on or
-- after left_since. location is null for both locations together.
create or replace function pf_usual_status_days(left_since timestamptz)
returns table (status text, location text, median_days double precision, stays bigint)
language sql stable
set search_path = public, pg_temp
as $$
  with stays as (
    select c.status, c.location, c.entered_at,
           lead(c.entered_at) over (partition by c.order_product_uuid order by c.recorded_at, c.history_uuid) as left_at
    from pf_status_changes c
  ),
  ended as (
    select s.status, s.location,
           greatest(0, extract(epoch from s.left_at - s.entered_at) / 86400)::double precision as days
    from stays s
    where s.left_at >= left_since
  )
  select e.status, null::text, percentile_cont(0.5) within group (order by e.days), count(*)
  from ended e group by e.status
  union all
  select e.status, e.location, percentile_cont(0.5) within group (order by e.days), count(*)
  from ended e where e.location is not null group by e.status, e.location;
$$;

revoke execute on function pf_latest_status_changes(uuid[]) from public, anon, authenticated;
revoke execute on function pf_usual_status_days(timestamptz) from public, anon, authenticated;
grant execute on function pf_latest_status_changes(uuid[]) to service_role;
grant execute on function pf_usual_status_days(timestamptz) to service_role;

-- What Shopify says about each order with active projects: cancelled,
-- refunded, archived, and each line's remaining quantity and ship date. The
-- Preview tab uses it to hide projects that aren't real work and list the
-- doubtful ones. Filled by /api/cron/sync-shopify-checks; see
-- src/lib/shopifyChecks.ts. Holds no customer details.
create table if not exists pf_shopify_order_checks (
  order_number text primary key,
  orders       jsonb not null,       -- matching Shopify orders; [] when there are none
  checked_at   timestamptz not null
);
alter table pf_shopify_order_checks enable row level security;

-- Every check as { order_number: orders }, plus when the newest was made. One
-- JSON value, so the API's 1,000-row limit doesn't cut it short.
create or replace function pf_shopify_checks(order_numbers text[])
returns jsonb
language sql stable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'checked_at', max(checked_at),
    'orders', coalesce(jsonb_object_agg(order_number, orders), '{}'::jsonb))
  from pf_shopify_order_checks
  where order_number = any(order_numbers);
$$;

revoke execute on function pf_shopify_checks(text[]) from public, anon, authenticated;
grant execute on function pf_shopify_checks(text[]) to service_role;

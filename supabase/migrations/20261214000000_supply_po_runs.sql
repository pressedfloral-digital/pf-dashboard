-- Supply PO Builder history: every cycle whose Katana Drafts were created
-- from the Inventory tab, plus POs logged by hand (cycles placed before the
-- tool, and off-cycle POs such as a mini PO for one urgent item). The review
-- screen sums these for spend to date against the plan's cumulative target.
--
-- Settings, spending targets, manual stock adjustments and the uploaded plan
-- sheet live in schedule_settings (keys supplyPo*). See
-- src/lib/supplyPo.ts and docs/supply-po-builder.md.
create table if not exists supply_po_runs (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('cycle', 'manual_cycle', 'off_cycle')),
  po_date       date not null,
  plan_target   numeric,            -- the curve's target for this PO date
  cycle_target  numeric,            -- what the cycle was built to (after any override)
  total         numeric not null,   -- our estimate (plan sheet / Katana average cost prices)
  by_group      jsonb not null default '{}',   -- { "UT-BS": 12875.27, ... }
  katana_pos    jsonb not null default '[]',   -- [{ id, order_no, group, katana_total }]
  inputs        jsonb,              -- settings, split, adjustments, data timestamps
  lines         jsonb,              -- the reviewed lines that were ordered
  note          text,
  created_by    text not null,
  created_at    timestamptz not null default now()
);
create index if not exists supply_po_runs_po_date_idx on supply_po_runs (po_date);
alter table supply_po_runs enable row level security;

-- What was decided about a reviewed project: 'fine' counts it in its
-- department again, 'excluded' leaves it out of the Preview tab.
alter table pf_project_reviews
  add column if not exists verdict text not null default 'fine'
  check (verdict in ('fine', 'excluded'));

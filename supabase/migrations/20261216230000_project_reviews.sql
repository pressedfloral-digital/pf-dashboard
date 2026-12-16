-- Projects someone checked in the Preview tab's "Needs review" bucket and
-- marked as fine. A row holds only for the reason and status it was given
-- for: if either changes, the project comes back for review. See
-- src/lib/projectReviews.ts.
create table if not exists pf_project_reviews (
  order_product_uuid uuid primary key,
  flag               text not null,
  status             text not null,
  cleared_by         text not null,       -- Clerk user ID
  cleared_by_name    text,
  cleared_at         timestamptz not null default now()
);
alter table pf_project_reviews enable row level security;

-- "Send to designers" on the Design Quality grading page: sends each designer
-- their week's score and feedback as a Slack direct message.

-- Which Slack account belongs to each designer. Picked once by a manager,
-- since login emails are often personal ones that don't match Slack.
create table if not exists designer_slack_accounts (
  designer_key   text primary key,          -- designerKey() in src/lib/designQuality.ts
  designer_name  text not null,
  slack_user_id  text not null unique,      -- one designer per account
  slack_name     text not null,
  updated_by     text,                      -- Clerk user id
  updated_at     timestamptz not null default now()
);

-- One row per designer per week, claimed before Slack is called so the same
-- message can't go out twice. 'sending' that never finishes means we don't
-- know whether it arrived.
create table if not exists design_quality_slack_sends (
  designer_id    bigint primary key references design_quality_designers(id) on delete cascade,
  status         text not null check (status in ('sending', 'sent', 'unknown')),
  attempted_at   timestamptz not null default now(),
  sent_at        timestamptz,
  sent_by        text,                      -- Clerk user id
  sent_by_name   text,
  slack_user_id  text not null
);

-- Server-only, like every other dashboard table.
alter table designer_slack_accounts enable row level security;
alter table design_quality_slack_sends enable row level security;
revoke all on designer_slack_accounts, design_quality_slack_sends from public, anon, authenticated;

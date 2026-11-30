-- roster_member_history: what each Scheduling roster member's goal inputs
-- were, week by week, so past weeks stop being judged against today's roster.
--
-- All KPIs (Historicals' planned Estimate/Expected/Goal, and which hours count
-- as a manager's in the actual ratio) and Scorecards used to read ratio, role
-- tier, manager flag and pay from the live roster for every past week. A
-- promotion, a raise or a new manager flag rewrote that person's past goals.
--
-- A trigger on schedule_settings records a row whenever one of those fields
-- changes for a member of designRoster / presRoster / ffRoster / resinRoster,
-- whoever writes it (the dashboard, rosterRoleSync's Rippling sync, scripts).
-- effective_week is the Monday of the week the change was saved, in that
-- location's time zone: a change counts from that week on, and weeks that
-- had already finished keep the values they had. Several changes in one week
-- collapse into one row holding the last of them.
--
-- Not tracked: recentRatio (Preservation's auto-synced pace — forecasts
-- only, never Goal) and schedule templates/hours (those already have their
-- own per-week storage).
--
-- Backfill: one 'backfill' row per member as the roster is now, dated
-- 2000-01-03. There's no record of earlier values, so readers treat a
-- backfill row as "no history" and keep their previous fallbacks for those
-- weeks. Append/upsert only — nothing here is pruned.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.roster_member_history (
  id             bigserial   PRIMARY KEY,
  location       text        NOT NULL,
  roster_key     text        NOT NULL,   -- designRoster | presRoster | ffRoster | resinRoster
  member_id      text        NOT NULL,
  effective_week date        NOT NULL,   -- Monday; applies to this week and later
  name           text,
  ratio          numeric,
  role           text,
  is_manager     boolean,
  pay_type       text,
  hourly_rate    numeric,                -- hourlyRate (design/resin) or rate (pres/ff)
  annual_salary  numeric,
  removed        boolean,
  source         text        NOT NULL DEFAULT 'change',  -- 'change' | 'backfill'
  recorded_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (location, roster_key, member_id, effective_week)
);
CREATE INDEX IF NOT EXISTS roster_member_history_lookup
  ON public.roster_member_history (location, roster_key, member_id, effective_week DESC);

-- Service role only, like every other table (see restrict_dashboard_data_api).
ALTER TABLE public.roster_member_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roster_member_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.roster_member_history_id_seq FROM PUBLIC, anon, authenticated;

-- A roster value's members as (member_id, member). Design/Preservation/
-- Fulfillment rosters are objects keyed by member id; Resin's is an array of
-- members that carry their own id.
CREATE OR REPLACE FUNCTION public.roster_members(v jsonb)
RETURNS TABLE (member_id text, member jsonb)
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT e->>'id', e
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v) = 'array' THEN v ELSE '[]'::jsonb END) e
  WHERE jsonb_typeof(e) = 'object' AND e ? 'id'
  UNION ALL
  SELECT k, val
  FROM jsonb_each(CASE WHEN jsonb_typeof(v) = 'object' THEN v ELSE '{}'::jsonb END) AS t(k, val)
  WHERE jsonb_typeof(val) = 'object'
$$;

-- Just the fields goals depend on, so a schedule-template edit doesn't
-- record a row.
CREATE OR REPLACE FUNCTION public.roster_member_goal_fields(m jsonb)
RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'name',         m->'name',
    'ratio',        m->'ratio',
    'role',         m->'role',
    'isManager',    COALESCE(m->'isManager', 'false'::jsonb),
    'payType',      m->'payType',
    'rate',         COALESCE(m->'hourlyRate', m->'rate'),
    'annualSalary', m->'annualSalary',
    'removed',      COALESCE(m->'_removed', 'false'::jsonb)
  )
$$;

-- jsonb -> numeric/boolean without failing on a stray string like "" or "abc".
CREATE OR REPLACE FUNCTION public.roster_jsonb_numeric(j jsonb)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF j IS NULL OR jsonb_typeof(j) = 'null' THEN RETURN NULL; END IF;
  RETURN (j #>> '{}')::numeric;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.roster_jsonb_bool(j jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF j IS NULL OR jsonb_typeof(j) = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(j) = 'boolean' THEN RETURN (j #>> '{}')::boolean; END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.roster_member_history_record()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  tz     text := CASE WHEN NEW.location = 'Georgia' THEN 'America/New_York' ELSE 'America/Denver' END;
  wk     date := date_trunc('week', now() AT TIME ZONE tz)::date;
  r      record;
  f      jsonb;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.value IS NOT DISTINCT FROM OLD.value THEN
    RETURN NULL;
  END IF;

  FOR r IN
    SELECT n.member_id, n.member AS new_m, o.member AS old_m
    FROM roster_members(NEW.value) n
    LEFT JOIN roster_members(CASE WHEN TG_OP = 'UPDATE' THEN OLD.value ELSE NULL END) o
      ON o.member_id = n.member_id
  LOOP
    f := roster_member_goal_fields(r.new_m);
    IF r.old_m IS NOT NULL AND roster_member_goal_fields(r.old_m) = f THEN
      CONTINUE;
    END IF;
    INSERT INTO roster_member_history AS h
      (location, roster_key, member_id, effective_week, name, ratio, role, is_manager,
       pay_type, hourly_rate, annual_salary, removed, source, recorded_at)
    VALUES
      (NEW.location, NEW.key, r.member_id, wk, f->>'name', roster_jsonb_numeric(f->'ratio'),
       f->>'role', roster_jsonb_bool(f->'isManager'), f->>'payType',
       roster_jsonb_numeric(f->'rate'), roster_jsonb_numeric(f->'annualSalary'),
       roster_jsonb_bool(f->'removed'), 'change', now())
    ON CONFLICT (location, roster_key, member_id, effective_week) DO UPDATE SET
      name = EXCLUDED.name, ratio = EXCLUDED.ratio, role = EXCLUDED.role,
      is_manager = EXCLUDED.is_manager, pay_type = EXCLUDED.pay_type,
      hourly_rate = EXCLUDED.hourly_rate, annual_salary = EXCLUDED.annual_salary,
      removed = EXCLUDED.removed, source = 'change', recorded_at = now();
  END LOOP;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS roster_member_history_record ON public.schedule_settings;
CREATE TRIGGER roster_member_history_record
  AFTER INSERT OR UPDATE ON public.schedule_settings
  FOR EACH ROW
  WHEN (NEW.key IN ('designRoster', 'presRoster', 'ffRoster', 'resinRoster'))
  EXECUTE FUNCTION public.roster_member_history_record();

-- Backfill: the roster as it is now, for every week before tracking began.
INSERT INTO public.roster_member_history
  (location, roster_key, member_id, effective_week, name, ratio, role, is_manager,
   pay_type, hourly_rate, annual_salary, removed, source)
SELECT s.location, s.key, m.member_id, date '2000-01-03',
       f->>'name', public.roster_jsonb_numeric(f->'ratio'), f->>'role',
       public.roster_jsonb_bool(f->'isManager'), f->>'payType',
       public.roster_jsonb_numeric(f->'rate'), public.roster_jsonb_numeric(f->'annualSalary'),
       public.roster_jsonb_bool(f->'removed'), 'backfill'
FROM public.schedule_settings s
CROSS JOIN LATERAL public.roster_members(s.value) m
CROSS JOIN LATERAL (SELECT public.roster_member_goal_fields(m.member) AS f) g
WHERE s.key IN ('designRoster', 'presRoster', 'ffRoster', 'resinRoster')
ON CONFLICT (location, roster_key, member_id, effective_week) DO NOTHING;

REVOKE EXECUTE ON FUNCTION public.roster_member_history_record() FROM PUBLIC, anon, authenticated;

COMMIT;

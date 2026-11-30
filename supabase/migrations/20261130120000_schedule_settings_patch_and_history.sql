-- schedule_settings: stop concurrent editors overwriting each other, and keep
-- history so a bad save can be rolled back.
--
-- 1. `version` — bumped by a trigger on every update, whoever writes it
--    (the dashboard, rosterRoleSync, one-off scripts). The dashboard uses it
--    to ignore out-of-date reads and to refuse whole-list saves made from a
--    stale copy.
-- 2. apply_schedule_settings_patch() — applies a list of path-level changes
--    ("set designRoster.<id>.hourlyRate", "delete presDailyHours.<k>") to the
--    current value under a row lock. Two people editing different people or
--    days both land; previously each save posted the whole object and the
--    last one replaced everything.
-- 3. schedule_settings_history — the previous value is copied here on update
--    or delete: when a different person starts editing, or when the last copy
--    for that setting is over 10 minutes old (roughly one restore point per
--    editing session). Copies older than 90 days are pruned as new ones are
--    written. Restore with scripts/restore_schedule_setting.js.
--
-- Apply this BEFORE deploying the matching app code: the new
-- /api/schedule-settings POST calls apply_schedule_settings_patch().

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF (SELECT data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'schedule_settings' AND column_name = 'value')
     IS DISTINCT FROM 'jsonb' THEN
    RAISE EXCEPTION 'schedule_settings.value is not jsonb — this migration assumes it is';
  END IF;
END $$;

-- ── 1. version ────────────────────────────────────────────────────────────────
ALTER TABLE public.schedule_settings
  ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION public.schedule_settings_bump_version()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS schedule_settings_bump_version ON public.schedule_settings;
CREATE TRIGGER schedule_settings_bump_version
  BEFORE UPDATE ON public.schedule_settings
  FOR EACH ROW EXECUTE FUNCTION public.schedule_settings_bump_version();

-- ── 3. history ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.schedule_settings_history (
  id          bigserial PRIMARY KEY,
  location    text        NOT NULL,
  key         text        NOT NULL,
  value       jsonb,
  version     bigint,
  updated_by  text,
  updated_at  timestamptz,
  archived_at timestamptz NOT NULL DEFAULT now(),
  -- 'update' or 'delete': what replaced this value
  reason      text        NOT NULL
);
CREATE INDEX IF NOT EXISTS schedule_settings_history_lookup
  ON public.schedule_settings_history (location, key, archived_at DESC);

-- Service role only, like every other table (see restrict_dashboard_data_api).
ALTER TABLE public.schedule_settings_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.schedule_settings_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.schedule_settings_history_id_seq FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.schedule_settings_archive()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  last_copy timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.value IS NOT DISTINCT FROM OLD.value THEN
    RETURN NULL;
  END IF;

  SELECT max(archived_at) INTO last_copy
  FROM schedule_settings_history
  WHERE location = OLD.location AND key = OLD.key;

  IF TG_OP = 'DELETE'
     OR last_copy IS NULL
     OR last_copy < now() - interval '10 minutes'
     OR NEW.updated_by IS DISTINCT FROM OLD.updated_by THEN
    INSERT INTO schedule_settings_history (location, key, value, version, updated_by, updated_at, reason)
    VALUES (OLD.location, OLD.key, OLD.value, OLD.version, OLD.updated_by, OLD.updated_at, lower(TG_OP));

    DELETE FROM schedule_settings_history
    WHERE location = OLD.location AND key = OLD.key
      AND archived_at < now() - interval '90 days';
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS schedule_settings_archive ON public.schedule_settings;
CREATE TRIGGER schedule_settings_archive
  AFTER UPDATE OR DELETE ON public.schedule_settings
  FOR EACH ROW EXECUTE FUNCTION public.schedule_settings_archive();

-- ── 2. patch function ─────────────────────────────────────────────────────────
-- p_ops: [{ "op": "set", "path": ["a","b"], "value": <json> } |
--         { "op": "delete", "path": ["a","b"] }]
-- An empty path replaces the whole value. Missing (or non-container) parents
-- along a path are created as objects; existing arrays are indexed into.
-- p_expected_version: when given and the row's version differs, nothing is
-- written and the current value comes back with conflict = true. Used for
-- list-shaped settings, where a stale whole-list save would drop changes.
-- Returns { value, version, conflict }.
CREATE OR REPLACE FUNCTION public.apply_schedule_settings_patch(
  p_location         text,
  p_key              text,
  p_ops              jsonb,
  p_updated_by       text,
  p_expected_version bigint DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v        jsonb;
  ver      bigint;
  found_row boolean;
  op       jsonb;
  path     text[];
  n        int;
  i        int;
  parent   jsonb;
BEGIN
  IF jsonb_typeof(p_ops) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'ops must be a JSON array';
  END IF;

  SELECT s.value, s.version INTO v, ver
  FROM schedule_settings s
  WHERE s.location = p_location AND s.key = p_key
  FOR UPDATE;
  found_row := FOUND;
  IF NOT found_row THEN
    v := NULL; ver := 0;
  END IF;

  IF p_expected_version IS NOT NULL AND p_expected_version <> ver THEN
    RETURN jsonb_build_object('value', v, 'version', ver, 'conflict', true);
  END IF;

  FOR op IN SELECT * FROM jsonb_array_elements(p_ops) LOOP
    path := ARRAY(SELECT jsonb_array_elements_text(COALESCE(op->'path', '[]'::jsonb)));
    n := coalesce(array_length(path, 1), 0);

    IF n = 0 THEN
      IF op->>'op' = 'delete' THEN v := NULL; ELSE v := op->'value'; END IF;
      CONTINUE;
    END IF;

    IF op->>'op' = 'delete' THEN
      IF jsonb_typeof(v) IN ('object', 'array') THEN v := v #- path; END IF;
      CONTINUE;
    END IF;

    -- Make sure every parent exists as a container.
    IF v IS NULL OR jsonb_typeof(v) NOT IN ('object', 'array') THEN
      v := '{}'::jsonb;
    END IF;
    FOR i IN 1 .. n - 1 LOOP
      parent := v #> path[1:i];
      IF parent IS NULL OR jsonb_typeof(parent) NOT IN ('object', 'array') THEN
        v := jsonb_set(v, path[1:i], '{}'::jsonb, true);
      END IF;
    END LOOP;
    v := jsonb_set(v, path, COALESCE(op->'value', 'null'::jsonb), true);
  END LOOP;

  IF found_row THEN
    UPDATE schedule_settings
    SET value = v, updated_by = p_updated_by, updated_at = now()
    WHERE location = p_location AND key = p_key
    RETURNING version INTO ver;
  ELSE
    INSERT INTO schedule_settings (location, key, value, updated_by, updated_at)
    VALUES (p_location, p_key, v, p_updated_by, now())
    RETURNING version INTO ver;
  END IF;

  RETURN jsonb_build_object('value', v, 'version', ver, 'conflict', false);
END $$;

REVOKE EXECUTE ON FUNCTION public.apply_schedule_settings_patch(text, text, jsonb, text, bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.schedule_settings_bump_version() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.schedule_settings_archive() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_schedule_settings_patch(text, text, jsonb, text, bigint) TO service_role;

COMMIT;

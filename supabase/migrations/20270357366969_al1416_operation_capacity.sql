-- AL-1416. The operations below name the version of the website limits
-- (packages/lib/cms/capacity-profile.ts), in the record they already write.
--
-- The database writes its own version, in the same transaction:
--   public.audit_logs.details, key database_profile, for eight actions: a page taken
--     offline by a person or by a restriction, an old address repaired or replaced, a
--     picture taken offline, a website created or renamed, a project created or changed;
--   private.site_branch_preparations.database_profile, when a large move is prepared;
--   private.cms_media_intakes.database_profile, when an upload starts and at each
--     checked step.
-- The application sends its version, and the database stores it:
--   private.cms_media_intakes.app_profile, when a picture is prepared;
--   public.media_purge_runs.app_profile, when a purge of pictures finishes.
-- A number is the version when the record was written. An upload keeps the version of its
-- last checked step. 0 in database_profile means that the version could not be read: the
-- operation goes on. Empty means an older record, an earlier application, an upload whose
-- picture is not prepared yet, or a purge that did not finish. Such a purge can have
-- deleted files.
--
-- No command is replaced. Two functions get one more assignment each. The running
-- application works unchanged: it sends no version, so app_profile stays empty.
--
-- The trigger on public.audit_logs comes last, because creating it stops writes to that
-- table until this transaction ends. Its condition names the eight actions, so no other
-- audit row calls the function.
--
-- A restore that loads audit rows into a database where the trigger exists would give old
-- rows today's version. Load them before the trigger, as a full pg_dump does, or with
-- session_replication_role = replica.
--
-- Recovery. This file can run again unchanged. It has committed when this read-only check
-- is true:
-- Check begins
-- SELECT (SELECT count(*) FROM pg_catalog.pg_trigger
--          WHERE tgname = 'fill_database_profile' AND tgenabled = 'O') = 3
--    AND (SELECT strpos(prosrc, 'capacityProfile') FROM pg_catalog.pg_proc
--          WHERE oid = 'public.cms_media_preparation(uuid,uuid,uuid,uuid,text,bigint,jsonb)'::regprocedure) > 0
--    AND (SELECT strpos(prosrc, 'appProfile') FROM pg_catalog.pg_proc
--          WHERE oid = 'public.finish_media_purge_run(uuid,text,jsonb,text)'::regprocedure) > 0 AS committed;
-- Check ends
-- If people cannot take a page offline because of the trigger, run
-- rollback_20270357366969_al1416_operation_capacity.sql first. It keeps every recorded
-- version. If it waits five seconds for a lock, it stops and changes nothing: run it
-- again.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.cms_media_intakes
  ADD COLUMN IF NOT EXISTS app_profile smallint,
  ADD COLUMN IF NOT EXISTS database_profile smallint;
ALTER TABLE private.site_branch_preparations
  ADD COLUMN IF NOT EXISTS database_profile smallint;
ALTER TABLE public.media_purge_runs
  ADD COLUMN IF NOT EXISTS app_profile smallint;

INSERT INTO public.field_policies (
  record_type, field_key, surface, visible, editable, exportable, sensitivity_category
)
SELECT 'media_purge_runs', 'app_profile', surface, false, false, false, 'internal'
FROM unnest(ARRAY['mission_control','donor','missionary','public','export']) AS surface
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE OR REPLACE FUNCTION private.fill_database_profile()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  -- The version is the default that new releases get. It is read from the catalog, and
  -- pg_get_expr gets 0 instead of the table, so public.site_releases is never opened and
  -- nothing here waits for a lock on it. Anything but a plain number counts as 0: taking
  -- a page offline must not fail because its version is unreadable.
  current_version smallint := COALESCE((
    SELECT substring(pg_catalog.pg_get_expr(d.adbin, 0) FROM '^[1-9][0-9]{0,3}$')::smallint
      FROM pg_catalog.pg_attrdef AS d
      JOIN pg_catalog.pg_attribute AS a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
     WHERE d.adrelid = pg_catalog.to_regclass('public.site_releases')
       AND a.attname = 'capacity_profile'
       AND a.attgenerated = ''
  ), 0);
BEGIN
  IF TG_TABLE_NAME = 'audit_logs' THEN
    NEW.details := COALESCE(NEW.details, '{}'::jsonb)
      || pg_catalog.jsonb_build_object('database_profile', current_version);
  ELSE
    NEW.database_profile := current_version;
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION private.fill_database_profile() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.fill_database_profile()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.fill_database_profile() IS
  'Writes the version of the website limits in the database into the record of an operation (AL-1416). 0 means that it could not be read.';

DO $patch$
DECLARE
  part record;
  target regprocedure;
  definition text;
BEGIN
  FOR part IN SELECT * FROM (VALUES
    ('public.cms_media_preparation(uuid,uuid,uuid,uuid,text,bigint,jsonb)',
     'attempt_no = attempt_no + 1,',
     $new$attempt_no = attempt_no + 1, app_profile = (p_payload->>'capacityProfile')::smallint,$new$),
    ('public.finish_media_purge_run(uuid,text,jsonb,text)',
     'finished_at = v_now,',
     $new$finished_at = v_now,
         app_profile = (p_counts->>'appProfile')::smallint,$new$)
  ) AS edits(name, anchor, replacement)
  LOOP
    target := part.name::regprocedure;
    definition := pg_catalog.pg_get_functiondef(target);
    CONTINUE WHEN pg_catalog.strpos(definition, part.replacement) > 0;
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, part.anchor)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, part.anchor, part.replacement);
  END LOOP;
END;
$patch$;

CREATE OR REPLACE TRIGGER fill_database_profile
  BEFORE INSERT OR UPDATE OF preparing_write ON private.cms_media_intakes
  FOR EACH ROW
  EXECUTE FUNCTION private.fill_database_profile();

CREATE OR REPLACE TRIGGER fill_database_profile
  BEFORE INSERT ON private.site_branch_preparations
  FOR EACH ROW
  EXECUTE FUNCTION private.fill_database_profile();

CREATE OR REPLACE TRIGGER fill_database_profile
  BEFORE INSERT ON public.audit_logs
  FOR EACH ROW
  WHEN (NEW.action IN (
    'site_release.withdrawn',
    'site_address.repaired',
    'site_address.replaced',
    'media_asset.contained',
    'site_created',
    'site_identity_updated',
    'organization_fund_created',
    'organization_fund_updated'
  ))
  EXECUTE FUNCTION private.fill_database_profile();

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');

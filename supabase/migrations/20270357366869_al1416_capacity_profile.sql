-- AL-1416. Each new release records the version of the website capacity profile
-- (packages/lib/cms/capacity-profile.ts) in force when it was released. Releases from
-- before this migration keep NULL: no profile was in force. The database can be some
-- minutes ahead of the running application while a deployment is under way, so a release
-- made in that time carries the version of the database.
--
-- A moved page's release also gets the current version. The version says what was in
-- force, and does not say that the content was measured again.
--
-- One organization can have at most 40 confirmations open at the same time
-- (publish.openConfirmations in the profile). A repeated request returns its first
-- answer before this check. A confirmation stops counting when it is published or
-- after five minutes.
--
-- Recovery. A second run fails at ADD COLUMN capacity_profile. If the ledger
-- entry is missing, record the version only when this check returns true.
-- Check begins
-- SELECT EXISTS (
--   SELECT 1 FROM pg_catalog.pg_attrdef d
--   JOIN pg_catalog.pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
--   WHERE d.adrelid = 'public.site_releases'::regclass
--     AND a.attname = 'capacity_profile' AND NOT a.attnotnull
-- ) AND EXISTS (
--   SELECT 1 FROM pg_catalog.pg_trigger
--   WHERE tgrelid = 'public.publish_intents'::regclass
--     AND tgname = 'publish_intents_open_limit' AND tgenabled = 'O'
-- ) AND 5 = (
--   SELECT count(*) FROM public.field_policies
--   WHERE tenant_id IS NULL AND record_type = 'site_releases' AND field_key = 'capacity_profile'
-- );
-- Check ends
-- To reverse, use rollback_20270357366869_al1416_capacity_profile.sql. It works only
-- until the first release records its version. After that, leave this migration in place
-- and repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.site_releases ADD COLUMN capacity_profile smallint;
ALTER TABLE public.site_releases ALTER COLUMN capacity_profile SET DEFAULT 1;

INSERT INTO public.field_policies (
  record_type, field_key, surface, visible, editable, exportable, sensitivity_category
)
SELECT 'site_releases', 'capacity_profile', surface,
       surface = 'mission_control', false, false, 'internal'
FROM unnest(ARRAY['mission_control','donor','missionary','public','export']) AS surface;

CREATE INDEX publish_intents_open_idx ON public.publish_intents (tenant_id, expires_at)
  WHERE status = 'pending';

CREATE FUNCTION private.limit_open_publish_intents()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('publish_open:' || NEW.tenant_id::text, 0)
  );

  IF (
    SELECT count(*) FROM public.publish_intents AS i
     WHERE i.tenant_id = NEW.tenant_id
       AND i.status = 'pending'
       AND i.expires_at > pg_catalog.clock_timestamp()
  ) >= 40 THEN
    RAISE EXCEPTION 'Your organization is publishing a lot of changes right now. Wait a few minutes and publish again.'
      USING ERRCODE = '55006', HINT = 'too_many_open_confirmations';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.limit_open_publish_intents() FROM PUBLIC;

CREATE TRIGGER publish_intents_open_limit
  BEFORE INSERT ON public.publish_intents
  FOR EACH ROW WHEN (NEW.status = 'pending')
  EXECUTE FUNCTION private.limit_open_publish_intents();

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');

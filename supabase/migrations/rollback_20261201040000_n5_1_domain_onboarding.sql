\set ON_ERROR_STOP on
-- AL-2676 (N5 pull request 1, with WP3a-1b-2): the single-transaction Down of
-- 20261201040000_n5_1_domain_onboarding_tables.sql and
-- 20261201040100_n5_1_domain_onboarding_commands.sql.
--
-- Not a migration: the runner applies only files named <14 digits>_<name>.sql,
-- and this file is never applied by it. An operator's last resort, ONLY after
-- the prior application build is restored, ONLY while 20261201040100 (or
-- 20261201040000 if 20261201040100 never applied) is the newest migration
-- applied, and ONLY when no release and no preview rebuild is running.
-- Run this file by its command line, never pasted, in one psql session as postgres:
--   psql "$DB" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20261201040000_n5_1_domain_onboarding.sql
-- The file also sets ON_ERROR_STOP itself: any refusal or error exits psql
-- immediately with a non-zero status, rolls back the transaction, and leaves
-- the database and migration ledger unchanged.
--
-- Locks (complete list, all held to COMMIT, never waiting while holding any):
--   - public.tenants (ACCESS EXCLUSIVE: dropping FK RI triggers on tenants)
--   - auth.users (ACCESS EXCLUSIVE: dropping FK RI triggers on auth.users)
--   - public.sites (ACCESS EXCLUSIVE: dropping FK RI trigger on sites)
--   - public.donor_portal_hosts (ACCESS SHARE: composite rowtype validated when
--     restoring tenant_guard.designate_home)
--   - public.field_policies (EXCLUSIVE: blocks concurrent writers/row locks
--     while deleting N5 field-policy rows; allows ACCESS SHARE reads)
--   - public.site_domain_proof_evidence (ACCESS EXCLUSIVE, when present)
--   - public.site_domain_verification_attempts (ACCESS EXCLUSIVE, when present)
--   - private.domain_onboarding_enabled_tenants (ACCESS EXCLUSIVE, when present)
--   - private.reserved_domain_hosts (ACCESS EXCLUSIVE, when present)
--   - supabase_migrations.schema_migrations (EXCLUSIVE, when present: locked
--     before reading for later versions and deleting 20261201040000 and
--     20261201040100 in the same transaction)
--   - public.site_domains (ACCESS EXCLUSIVE, acquired last in the NOWAIT step
--     so host reads never queue behind a wait for another lock)
-- All locks are acquired together NOWAIT in one subtransaction; if any lock is
-- busy, all locks are released immediately, the script emits a retry notice,
-- sleeps 0.10 to 0.25 seconds, and retries up to 40 times before stopping with
-- 55P03 n5_1_domain_onboarding_down_busy, holding nothing and changing nothing.
-- Once the lock block finishes, SET LOCAL lock_timeout = '2s' bounds every
-- remaining statement (including catalog/schema GRANT updates) strictly below
-- the 3-second live site_domains resolver timeout so the Down fails whole if
-- any catalog lock is contended.
--
-- Refusal rules (all checked before any schema, function, data, or ledger
-- change; refuses 55000 n5_1_domain_onboarding_down_refused):
--   1. Neither migration is applied (none of the N5 tables, functions, or
--      site_domains.claim_attempt_id exist).
--   2. A later migration version (> '20261201040100') is present in
--      supabase_migrations.schema_migrations.
--   3. Any onboarding data or owner-added reservation exists in
--      public.site_domain_proof_evidence,
--      public.site_domain_verification_attempts,
--      private.domain_onboarding_enabled_tenants,
--      private.reserved_domain_hosts (WHERE seeded IS FALSE), or
--      public.site_domains (WHERE claim_attempt_id IS NOT NULL).

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL search_path = public, pg_catalog;

DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.tenants IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE auth.users IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.sites IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.donor_portal_hosts IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.field_policies IN EXCLUSIVE MODE NOWAIT;
      IF pg_catalog.to_regclass('public.site_domain_proof_evidence') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE public.site_domain_proof_evidence IN ACCESS EXCLUSIVE MODE NOWAIT';
      END IF;
      IF pg_catalog.to_regclass('public.site_domain_verification_attempts') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE public.site_domain_verification_attempts IN ACCESS EXCLUSIVE MODE NOWAIT';
      END IF;
      IF pg_catalog.to_regclass('private.domain_onboarding_enabled_tenants') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE private.domain_onboarding_enabled_tenants IN ACCESS EXCLUSIVE MODE NOWAIT';
      END IF;
      IF pg_catalog.to_regclass('private.reserved_domain_hosts') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE private.reserved_domain_hosts IN ACCESS EXCLUSIVE MODE NOWAIT';
      END IF;
      IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE supabase_migrations.schema_migrations IN EXCLUSIVE MODE NOWAIT';
      END IF;
      LOCK TABLE public.site_domains IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'n5_1_domain_onboarding_down_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table this Down needs on each of 40 tries; it holds no lock and changed nothing.',
                HINT = 'Run the rollback file again when no release or preview rebuild is running.';
      END IF;
      RAISE NOTICE 'n5_1_domain_onboarding_down_lock_retry %', v_try;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

SET LOCAL lock_timeout = '2s';

DO $refuse$
DECLARE
  v_later TEXT;
  v_has_claim_col BOOLEAN := FALSE;
  v_has_any_object BOOLEAN := FALSE;
  v_has_evidence BOOLEAN := FALSE;
  v_has_attempts BOOLEAN := FALSE;
  v_has_enabled BOOLEAN := FALSE;
  v_has_custom_reserved BOOLEAN := FALSE;
  v_has_claim_link BOOLEAN := FALSE;
BEGIN
  SELECT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_attribute AS a
     WHERE a.attrelid = 'public.site_domains'::regclass
       AND a.attname = 'claim_attempt_id'
       AND NOT a.attisdropped
  )
    INTO v_has_claim_col;

  v_has_any_object :=
    pg_catalog.to_regclass('public.site_domain_verification_attempts') IS NOT NULL
    OR pg_catalog.to_regclass('public.site_domain_proof_evidence') IS NOT NULL
    OR pg_catalog.to_regclass('private.reserved_domain_hosts') IS NOT NULL
    OR pg_catalog.to_regclass('private.domain_onboarding_enabled_tenants') IS NOT NULL
    OR pg_catalog.to_regprocedure('public.activate_domain(uuid,text)') IS NOT NULL
    OR v_has_claim_col;

  IF NOT v_has_any_object THEN
    RAISE EXCEPTION 'n5_1_domain_onboarding_down_refused'
      USING ERRCODE = '55000',
            DETAIL = 'Neither 20261201040000 nor 20261201040100 is applied, or the Down has already run.';
  END IF;

  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT pg_catalog.max(version) FROM supabase_migrations.schema_migrations WHERE version > ''20261201040100'''
      INTO v_later;
    IF v_later IS NOT NULL THEN
      RAISE EXCEPTION 'n5_1_domain_onboarding_down_refused'
        USING ERRCODE = '55000',
              DETAIL = pg_catalog.format('A later migration is applied (%s); this Down applies only while 20261201040100 is the newest.', v_later);
    END IF;
  END IF;

  IF pg_catalog.to_regclass('public.site_domain_proof_evidence') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.site_domain_proof_evidence)'
      INTO v_has_evidence;
  END IF;
  IF pg_catalog.to_regclass('public.site_domain_verification_attempts') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.site_domain_verification_attempts)'
      INTO v_has_attempts;
  END IF;
  IF pg_catalog.to_regclass('private.domain_onboarding_enabled_tenants') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM private.domain_onboarding_enabled_tenants)'
      INTO v_has_enabled;
  END IF;
  IF pg_catalog.to_regclass('private.reserved_domain_hosts') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM private.reserved_domain_hosts WHERE seeded IS FALSE)'
      INTO v_has_custom_reserved;
  END IF;
  IF v_has_claim_col THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.site_domains WHERE claim_attempt_id IS NOT NULL)'
      INTO v_has_claim_link;
  END IF;

  IF v_has_evidence
     OR v_has_attempts
     OR v_has_enabled
     OR v_has_custom_reserved
     OR v_has_claim_link THEN
    RAISE EXCEPTION 'n5_1_domain_onboarding_down_refused'
      USING ERRCODE = '55000',
            DETAIL = 'Domain onboarding or owner-added reserved-host rows exist; inspect public.site_domain_proof_evidence, public.site_domain_verification_attempts, private.domain_onboarding_enabled_tenants, private.reserved_domain_hosts, and public.site_domains where claim_attempt_id is not null.';
  END IF;
END
$refuse$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.designate_home(p_tenant_id uuid, p_host text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $restore_designate_home$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id uuid;
  v_tenant_status text;
  v_assignment record;
  v_assignment_found boolean;
  v_home public.donor_portal_hosts;
  v_home_found boolean;
  v_domain record;
  v_domain_found boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM v_ctx.tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  SELECT * INTO v_home
    FROM public.donor_portal_hosts
   WHERE tenant_id = v_ctx.tenant_id
     FOR UPDATE;
  v_home_found := FOUND;
  SELECT * INTO v_domain FROM private.share_lock_site_domain(v_ctx.tenant_id, p_host);
  v_domain_found := FOUND;

  IF v_tenant_status IS DISTINCT FROM 'active'
     OR v_assignment_found IS NOT TRUE
     OR v_assignment.user_id IS DISTINCT FROM v_ctx.actor_id
     OR v_assignment.tenant_id IS DISTINCT FROM v_ctx.tenant_id
     OR v_assignment.is_active IS NOT TRUE
     OR v_assignment.revoked_at IS NOT NULL
     OR ('sites.manage' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: Site management is not active for this assignment'
      USING ERRCODE = '42501';
  END IF;

  IF p_host IS NULL THEN
    RAISE EXCEPTION 'designate_home: a host is required' USING ERRCODE = '22004';
  END IF;
  IF v_home_found IS NOT TRUE THEN
    RAISE EXCEPTION 'designate_home: this organization has no home record' USING ERRCODE = 'P0002';
  END IF;
  IF v_domain_found IS NOT TRUE THEN
    RAISE EXCEPTION 'designate_home: this organization has no claimed name %', p_host USING ERRCODE = 'P0002';
  END IF;
  IF v_domain.state NOT IN ('ready', 'active')
     OR NOT (v_domain.surfaces @> ARRAY['donor_account', 'staff', 'missionary']::text[]) THEN
    RAISE EXCEPTION 'designate_home: the home name must be ready and serve the donor account, staff and missionary surfaces'
      USING ERRCODE = '23514';
  END IF;
  IF v_home.primary_domain IS NOT NULL THEN
    RAISE EXCEPTION 'designate_home: home is already designated' USING ERRCODE = '55000';
  END IF;

  UPDATE public.donor_portal_hosts
     SET primary_domain = v_domain.host
   WHERE id = v_home.id
  RETURNING * INTO STRICT v_home;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'home_designated',
    'donor_portal_host',
    v_home.id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'from', pg_catalog.jsonb_build_object('primary_domain', NULL),
      'to', pg_catalog.jsonb_build_object('primary_domain', v_home.primary_domain)
    )
  );
  RETURN to_jsonb(v_home);
END;
$restore_designate_home$;
REVOKE ALL ON FUNCTION tenant_guard.designate_home(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.designate_home(uuid, text) TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION IF EXISTS
  public.start_domain_verification(uuid, text, uuid, text[], text),
  public.cancel_domain_verification(uuid, uuid),
  public.touch_domain_verification_check(uuid, uuid),
  public.read_tenant_domain_onboarding(uuid),
  public.activate_domain(uuid, text),
  public.start_first_domain_verification(uuid, text, uuid, text[], text, text),
  public.touch_operator_domain_verification_check(uuid, uuid),
  public.record_domain_attachment(uuid, text, text),
  public.designate_first_home(uuid, text, text),
  public.read_operator_domain_onboarding(uuid),
  public.claim_verified_domain(uuid, timestamptz, jsonb),
  public.record_domain_check(bigint, timestamptz, text, uuid, uuid, jsonb),
  platform.start_first_domain_verification(uuid, text, uuid, text[], text, text),
  platform.touch_operator_domain_verification_check(uuid, uuid),
  platform.record_domain_attachment(uuid, text, text),
  platform.designate_first_home(uuid, text, text),
  platform.read_operator_domain_onboarding(uuid),
  private.activate_site_domain(uuid, text, uuid, uuid),
  private.record_site_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb),
  private.claim_site_domain(uuid, uuid, timestamptz, jsonb),
  private.is_domain_onboarding_enabled(uuid),
  private.is_reserved_domain_host(text),
  private.validate_domain_host(text);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION IF EXISTS
  tenant_guard.start_domain_verification(uuid, text, uuid, text[], text),
  tenant_guard.cancel_domain_verification(uuid, uuid),
  tenant_guard.touch_domain_verification_check(uuid, uuid),
  tenant_guard.read_tenant_domain_onboarding(uuid),
  tenant_guard.activate_domain(uuid, text),
  tenant_guard.claim_verified_domain(uuid, uuid, timestamptz, jsonb),
  tenant_guard.record_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb);
RESET ROLE;

DROP TABLE IF EXISTS public.site_domain_proof_evidence;
ALTER TABLE public.site_domains DROP CONSTRAINT IF EXISTS site_domains_claim_attempt_fk;
DROP INDEX IF EXISTS public.site_domains_claim_attempt_unique;
ALTER TABLE public.site_domains DROP COLUMN IF EXISTS claim_attempt_id;
ALTER TABLE public.site_domains DROP CONSTRAINT IF EXISTS site_domains_tenant_host_generation_key;
DROP TABLE IF EXISTS public.site_domain_verification_attempts;
DROP TABLE IF EXISTS private.domain_onboarding_enabled_tenants;
DROP TABLE IF EXISTS private.reserved_domain_hosts;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND surface IN ('mission_control', 'donor', 'missionary', 'public', 'export')
   AND (
     (record_type = 'site_domains' AND field_key = 'claim_attempt_id')
     OR (
       record_type = 'site_domain_verification_attempts'
       AND field_key IN (
         'id', 'tenant_id', 'environment', 'host', 'expected_project', 'attempt_status',
         'started_by_kind', 'started_by', 'started_assignment_id',
         'last_checked_by_kind', 'last_checked_by', 'last_checked_assignment_id', 'last_checked_at',
         'expires_at', 'created_at', 'updated_at',
         'site_id', 'surfaces',
         'challenge_record_name', 'challenge_token', 'challenge_sha256', 'consumed_at', 'cancelled_at'
       )
     )
     OR (
       record_type = 'site_domain_proof_evidence'
       AND field_key IN (
         'id', 'tenant_id', 'host', 'proof_step', 'passed', 'created_at',
         'generation',
         'observed_at', 'observed_by', 'evidence'
       )
     )
   );

DO $ledger$
BEGIN
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'DELETE FROM supabase_migrations.schema_migrations WHERE version IN (''20261201040000'', ''20261201040100'')';
  END IF;
END
$ledger$;

NOTIFY pgrst, 'reload schema';

COMMIT;

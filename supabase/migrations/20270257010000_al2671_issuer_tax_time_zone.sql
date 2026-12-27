-- EXPAND-EXCEPTION: Adds columns, functions, a trigger and grants, and replaces tenant_guard.list_payment_legal_entities and the six-argument platform.provision_tenant in place, retaining signatures, owners, marks and grants. The two REVOKE CREATE statements remove only this transaction's temporary CREATE grant on the tenant_guard schema, and the REVOKEs on the new functions only clear the default PUBLIC grant before the intended one. issue=AL-2671
-- AL-2671 / FR-01, part 1 of 2: the exact legal issuer's tax time zone, and
-- the columns that will carry a gift date resolved in it.
--
-- Phase 13 PRD, story 111 and lines 1095-1096: a gift date is resolved once at
-- capture in the exact legal issuer's verified tax timezone, with the timezone
-- used frozen on the occurrence; the issuer's tax_timezone is a required
-- verified input with no database or runtime default, and missing
-- configuration blocks resolution. Before this change no legal entity had a
-- time zone and a gift took the database session's CURRENT_DATE.
--
-- 1. public.legal_entities.tax_time_zone: an IANA time zone name, NULL until
--    staff set it, no default. A trigger refuses any value that is not, in
--    exact case, a name pg_catalog.pg_timezone_names lists (posix/, right/,
--    localtime, posixrules and Factory refused), on every path
--    (22023 legal_entity_tax_time_zone_invalid). The comparison is
--    COLLATE "C", so it does not depend on the database's collation.
-- 2. New nullable columns, no default, that part 2 fills:
--    public.staged_gifts.paid_at, .gift_date, .gift_date_time_zone;
--    public.posted_gifts.gift_date_time_zone;
--    public.gift_receipt_facts.gift_date_time_zone.
-- 3. tenant_guard.set_legal_entity_tax_time_zone and its public wrapper: the
--    command that sets the zone, with the authority, fresh staff proof, reason
--    rule and logs of tenant_guard.set_legal_entity_tax_id
--    (payments.manage_account). The audit row records the previous and the new
--    zone, and the reason only as a digest.
-- 4. tenant_guard.list_payment_legal_entities also answers tax_time_zone.
-- 5. platform.provision_tenant gains a 7-argument form whose last argument is
--    the first legal entity's tax time zone. The 6-argument form checks the
--    operator and delegates with NULL. Omitting the zone keeps the original
--    digest so a provisioning key replays the same through either form.
--    tenants.default_timezone is never read.
-- 6. Field policies: five baseline rows each for legal_entities.tax_time_zone,
--    posted_gifts.gift_date_time_zone and gift_receipt_facts.gift_date_time_zone
--    (docs/security/field-policies/manifest.json). staged_gifts is not a
--    classified record type.
--
-- Nothing is backfilled: every legal entity starts with no zone. Part 2 makes
-- an online gift wait for its issuer's zone before it posts; the operator sets
-- each entity's zone after this release (docs/ops/release-job.md).
--
-- Locks: ADD COLUMN of a nullable column with no default on
-- public.staged_gifts, public.posted_gifts and public.gift_receipt_facts
-- (listed large tables) and on public.legal_entities takes a brief ACCESS
-- EXCLUSIVE lock each, with no scan or rewrite, the form supabase/AGENTS.md
-- "Locks on large tables" allows. CREATE TRIGGER on public.legal_entities
-- (not listed, one row per issuer) takes SHARE ROW EXCLUSIVE. Literal INSERT
-- into public.field_policies takes ROW EXCLUSIVE. No row of any business
-- table is read or written. lock_timeout = '5s' stops rather than queue
-- behind traffic.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at its first ALTER TABLE
-- (the column exists, 42701). This file has committed when this read-only
-- check is true: SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE
-- attrelid = 'public.legal_entities'::regclass AND attname = 'tax_time_zone'
-- AND NOT attisdropped). Then follow the steps of docs/ops/release-job.md,
-- "If the migration committed but its ledger row is missing", with this
-- check and this file's version, 20270257010000, in place of the section's
-- own.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.legal_entities ADD COLUMN tax_time_zone TEXT;

ALTER TABLE public.staged_gifts
  ADD COLUMN paid_at TIMESTAMPTZ,
  ADD COLUMN gift_date DATE,
  ADD COLUMN gift_date_time_zone TEXT;

ALTER TABLE public.posted_gifts ADD COLUMN gift_date_time_zone TEXT;

ALTER TABLE public.gift_receipt_facts ADD COLUMN gift_date_time_zone TEXT;

COMMENT ON COLUMN public.legal_entities.tax_time_zone IS
  'The issuer''s tax time zone, an exact IANA name; NULL until staff set it. Online gifts are dated in it once, at payment (AL-2671).';
COMMENT ON COLUMN public.staged_gifts.paid_at IS
  'The provider''s own time of the payment, from the stored event that recorded it (AL-2671).';
COMMENT ON COLUMN public.staged_gifts.gift_date IS
  'The gift date: paid_at in the issuer''s tax time zone, resolved once; NULL while the issuer has no zone (AL-2671).';
COMMENT ON COLUMN public.staged_gifts.gift_date_time_zone IS
  'The issuer tax time zone gift_date was resolved in, frozen with it (AL-2671).';
COMMENT ON COLUMN public.posted_gifts.gift_date_time_zone IS
  'For an online gift, the issuer tax time zone its gift_date was resolved in; NULL for imported and manual gifts (AL-2671).';
COMMENT ON COLUMN public.gift_receipt_facts.gift_date_time_zone IS
  'The posted gift''s gift_date_time_zone, copied onto every receipt fact version (AL-2671).';

CREATE FUNCTION private.is_tax_time_zone(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT p_name IS NOT NULL
     AND p_name COLLATE "C" !~ '^(posix|right)/'
     AND p_name COLLATE "C" NOT IN ('localtime', 'posixrules', 'Factory')
     AND EXISTS (
       SELECT 1
         FROM pg_catalog.pg_timezone_names AS z
        WHERE z.name COLLATE "C" = p_name COLLATE "C"
     );
$$;

ALTER FUNCTION private.is_tax_time_zone(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_tax_time_zone(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.legal_entities_tax_time_zone_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT private.is_tax_time_zone(NEW.tax_time_zone) THEN
    RAISE EXCEPTION 'legal_entity_tax_time_zone_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A tax time zone is an exact IANA time zone name, such as America/Chicago.';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.legal_entities_tax_time_zone_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.legal_entities_tax_time_zone_guard()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER legal_entities_tax_time_zone_guard
  BEFORE INSERT OR UPDATE OF tax_time_zone ON public.legal_entities
  FOR EACH ROW
  WHEN (NEW.tax_time_zone IS NOT NULL)
  EXECUTE FUNCTION private.legal_entities_tax_time_zone_guard();

GRANT SELECT (tax_time_zone) ON public.legal_entities TO tenant_guard, service_role;
GRANT UPDATE (tax_time_zone) ON public.legal_entities TO tenant_guard;
GRANT SELECT (paid_at, gift_date, gift_date_time_zone) ON public.staged_gifts
  TO tenant_guard, service_role;
GRANT SELECT (paid_at, gift_date) ON public.staged_gifts TO authenticated;
GRANT SELECT (gift_date_time_zone) ON public.gift_receipt_facts TO authenticated;

INSERT INTO public.field_policies (
  record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category
)
VALUES
  ('legal_entities', 'tax_time_zone', 'mission_control', NULL, TRUE, TRUE, FALSE, 'financial'),
  ('legal_entities', 'tax_time_zone', 'donor', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('legal_entities', 'tax_time_zone', 'missionary', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('legal_entities', 'tax_time_zone', 'public', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('legal_entities', 'tax_time_zone', 'export', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('posted_gifts', 'gift_date_time_zone', 'mission_control', NULL, TRUE, FALSE, TRUE, 'financial'),
  ('posted_gifts', 'gift_date_time_zone', 'donor', NULL, TRUE, FALSE, FALSE, 'financial'),
  ('posted_gifts', 'gift_date_time_zone', 'missionary', NULL, TRUE, FALSE, FALSE, 'financial'),
  ('posted_gifts', 'gift_date_time_zone', 'public', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('posted_gifts', 'gift_date_time_zone', 'export', NULL, TRUE, FALSE, TRUE, 'financial'),
  ('gift_receipt_facts', 'gift_date_time_zone', 'mission_control', NULL, TRUE, FALSE, TRUE, 'financial'),
  ('gift_receipt_facts', 'gift_date_time_zone', 'donor', NULL, TRUE, FALSE, FALSE, 'financial'),
  ('gift_receipt_facts', 'gift_date_time_zone', 'missionary', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('gift_receipt_facts', 'gift_date_time_zone', 'public', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('gift_receipt_facts', 'gift_date_time_zone', 'export', NULL, TRUE, FALSE, TRUE, 'financial');

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_legal_entity_tax_time_zone(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_time_zone TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_zone TEXT;
  v_reason TEXT;
  v_previous TEXT;
  v_entity_found BOOLEAN;
  v_changed BOOLEAN;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'payments.manage_account');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'payments.manage_account' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_zone := pg_catalog.btrim(
    COALESCE(p_time_zone, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF v_zone = '' THEN
    RAISE EXCEPTION 'legal_entity_tax_time_zone_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A tax time zone is an exact IANA time zone name, such as America/Chicago.';
  END IF;

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'legal_entity_tax_time_zone_reason_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A reason of 3 to 500 characters is required.';
  END IF;

  IF p_legal_entity_id IS NULL THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT le.tax_time_zone
    INTO v_previous
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = p_legal_entity_id
     FOR UPDATE;
  v_entity_found := FOUND;

  IF NOT v_entity_found THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = 'P0002',
            DETAIL = 'No legal entity with this id in the entered organization.';
  END IF;

  v_changed := v_previous IS DISTINCT FROM v_zone;

  UPDATE public.legal_entities AS le
     SET tax_time_zone = v_zone
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = p_legal_entity_id;

  v_payload := pg_catalog.jsonb_build_object(
    'legal_entity_id', p_legal_entity_id,
    'tax_time_zone', v_zone,
    'reason', v_reason
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
    'hex'
  );

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    NULL,
    'payments.legal_entity.set_tax_time_zone',
    'legal_entity',
    p_legal_entity_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'legal_entity_id', p_legal_entity_id,
      'had_tax_time_zone', v_previous IS NOT NULL,
      'changed', v_changed
    )
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'legal_entity_tax_time_zone_set',
    'legal_entity',
    p_legal_entity_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'previous_tax_time_zone', v_previous,
      'tax_time_zone', v_zone,
      'changed', v_changed,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'legal_entity_id', p_legal_entity_id,
    'tax_time_zone', v_zone,
    'changed', v_changed
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.set_legal_entity_tax_time_zone(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_legal_entity_tax_time_zone(UUID, UUID, TEXT, TEXT)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.list_payment_legal_entities(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_rows JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'payments.manage_account');

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', le.id,
               'tenant_id', le.tenant_id,
               'name', le.name,
               'legal_name', le.legal_name,
               'country_code', le.country_code,
               'currency', le.currency,
               'tax_id', le.tax_id,
               'tax_time_zone', le.tax_time_zone,
               'created_at', le.created_at
             )
             ORDER BY le.created_at, le.id
           ),
           '[]'::JSONB
         )
    INTO v_rows
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id;

  RETURN v_rows;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_legal_entity_tax_time_zone(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_time_zone TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_legal_entity_tax_time_zone(p_tenant_id, p_legal_entity_id, p_time_zone, p_reason);
$$;

ALTER FUNCTION public.set_legal_entity_tax_time_zone(UUID, UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_legal_entity_tax_time_zone(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_legal_entity_tax_time_zone(UUID, UUID, TEXT, TEXT)
  TO authenticated;

CREATE FUNCTION platform.provision_tenant(p_provisioning_key text, p_name text, p_slug text, p_admin_email text, p_staff_role text, p_reason text, p_tax_time_zone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator uuid := platform.require_operator();
  v_reason text;
  v_email_norm text;
  v_staff_role text;
  v_digest text;
  v_step_tenant uuid;
  v_step_digest text;
  v_tenant uuid;
  v_entity uuid;
  v_fund uuid;
  v_starter_fund uuid;
  v_home jsonb;
  v_invitation jsonb;
BEGIN
  IF p_provisioning_key IS NULL
     OR p_provisioning_key ~ '^[[:space:]]|[[:space:]]$'
     OR pg_catalog.length(p_provisioning_key) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'platform: a provisioning key is required: not blank, no whitespace at either end, at most 200 characters'
      USING ERRCODE = '22023';
  END IF;

  IF p_name IS NULL
     OR p_name ~ '^[[:space:]]|[[:space:]]$'
     OR pg_catalog.length(p_name) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'platform: the organization name must have no whitespace at either end and 1 to 160 characters'
      USING ERRCODE = '22023';
  END IF;

  IF p_slug IS NULL OR p_slug !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$' THEN
    RAISE EXCEPTION 'platform: the slug must be 1 to 63 lower-case letters, digits or inner hyphens'
      USING ERRCODE = '22023';
  END IF;

  v_reason := pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF p_reason IS NULL OR v_reason = '' THEN
    RAISE EXCEPTION 'platform: a reason is required' USING ERRCODE = '22023';
  END IF;

  v_email_norm := public.normalize_email(pg_catalog.btrim(COALESCE(p_admin_email, '')));
  IF p_admin_email IS NULL
     OR v_email_norm IS NULL
     OR v_email_norm !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'platform: a valid email address is required' USING ERRCODE = '22023';
  END IF;

  v_staff_role := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_staff_role, '')), ''), 'development');
  IF v_staff_role NOT IN ('finance', 'mobilizer', 'development', 'hr', 'member_care') THEN
    RAISE EXCEPTION 'platform: the first administrator''s sub-role must be finance, mobilizer, development, hr or member_care'
      USING ERRCODE = '22023';
  END IF;

  IF p_tax_time_zone IS NOT NULL AND NOT private.is_tax_time_zone(p_tax_time_zone) THEN
    RAISE EXCEPTION 'platform: the tax time zone must be an exact IANA time zone name, such as America/Chicago'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  v_digest := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        CASE WHEN p_tax_time_zone IS NULL
             THEN pg_catalog.jsonb_build_array(p_name, p_slug, v_email_norm, v_staff_role)
             ELSE pg_catalog.jsonb_build_array(p_name, p_slug, v_email_norm, v_staff_role, p_tax_time_zone)
        END::text,
        'UTF8'
      )
    ),
    'hex'
  );

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('platform.provision_tenant:' || p_provisioning_key, 0)
  );

  SELECT p.tenant_id, p.request_digest
    INTO v_step_tenant, v_step_digest
    FROM platform.tenant_provisioning AS p
   WHERE p.provisioning_key = p_provisioning_key;
  IF FOUND THEN
    IF v_step_digest = v_digest THEN
      RETURN pg_catalog.jsonb_build_object('tenant_id', v_step_tenant, 'created', false);
    END IF;
    RAISE EXCEPTION 'platform: this provisioning key was used for a different request'
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.tenants (name, slug)
  VALUES (p_name, p_slug)
  ON CONFLICT (slug) DO NOTHING
  RETURNING id INTO v_tenant;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'platform: the slug is taken' USING ERRCODE = '23505';
  END IF;

  SELECT e.legal_entity_id, e.fee_cover_fund_id, e.starter_fund_id
    INTO STRICT v_entity, v_fund, v_starter_fund
    FROM private.create_legal_entity_with_starter_funds(v_tenant, p_name, 'US', 'usd', p_name) AS e;

  IF p_tax_time_zone IS NOT NULL THEN
    UPDATE public.legal_entities AS le
       SET tax_time_zone = p_tax_time_zone
     WHERE le.tenant_id = v_tenant
       AND le.id = v_entity;
  END IF;

  INSERT INTO public.contribution_approval_policies (tenant_id, ownership_mode)
  VALUES (v_tenant, 'no_approval_required');

  v_home := private.ensure_tenant_home(v_tenant);

  v_invitation := platform.issue_admin_invitation(v_tenant, p_admin_email, v_staff_role, p_reason);

  INSERT INTO platform.tenant_provisioning (
    provisioning_key, tenant_id, request_digest, requested_by, admin_invitation_id, core_completed_at
  )
  VALUES (
    p_provisioning_key,
    v_tenant,
    v_digest,
    v_operator,
    (v_invitation ->> 'invitation_id')::uuid,
    pg_catalog.clock_timestamp()
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_tenant,
    v_operator,
    'tenant_provisioned',
    'tenant',
    v_tenant::text,
    pg_catalog.jsonb_build_object(
      'provisioning_key', p_provisioning_key,
      'reason', v_reason,
      'operator_id', v_operator,
      'tenant_id', v_tenant,
      'site_id', v_home ->> 'site_id',
      'home_id', v_home ->> 'home_id',
      'legal_entity_id', v_entity,
      'fund_id', v_fund,
      'starter_fund_id', v_starter_fund,
      'invitation_id', v_invitation ->> 'invitation_id'
    ) || CASE WHEN p_tax_time_zone IS NULL THEN '{}'::jsonb
              ELSE pg_catalog.jsonb_build_object('tax_time_zone', p_tax_time_zone)
         END
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_tenant,
    'site_id', v_home ->> 'site_id',
    'home_id', v_home ->> 'home_id',
    'legal_entity_id', v_entity,
    'fund_id', v_fund,
    'starter_fund_id', v_starter_fund,
    'created', true,
    'invitation', v_invitation
  );
END;
$function$;

ALTER FUNCTION platform.provision_tenant(text, text, text, text, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.provision_tenant(text, text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.provision_tenant(text, text, text, text, text, text, text)
  TO authenticated;

CREATE OR REPLACE FUNCTION platform.provision_tenant(p_provisioning_key text, p_name text, p_slug text, p_admin_email text, p_staff_role text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator uuid := platform.require_operator();
BEGIN
  RETURN platform.provision_tenant(
    p_provisioning_key, p_name, p_slug, p_admin_email, p_staff_role, p_reason, NULL::text
  );
END;
$function$;

CREATE FUNCTION public.provision_tenant(p_provisioning_key text, p_name text, p_slug text, p_admin_email text, p_staff_role text, p_reason text, p_tax_time_zone text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT platform.provision_tenant(p_provisioning_key, p_name, p_slug, p_admin_email, p_staff_role, p_reason, p_tax_time_zone);
$function$;

ALTER FUNCTION public.provision_tenant(text, text, text, text, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.provision_tenant(text, text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.provision_tenant(text, text, text, text, text, text, text)
  TO authenticated;

COMMIT;

-- Rollback of 20270257010000_al2671_issuer_tax_time_zone.sql (AL-2671 FR-01).
-- Apply it after rollback_20270257020000. The tax time zone command
-- (tenant_guard.set_legal_entity_tax_time_zone and its public wrapper) and the
-- 7-argument platform.provision_tenant and its wrapper are dropped; the
-- previous 6-argument platform body is restored. tenant_guard.list_payment_legal_entities
-- returns to its earlier definition, owner and grants, without
-- tax_time_zone. The validation trigger and its functions are dropped, as
-- are the grants signed-in callers and tenant_guard received. The columns
-- legal_entities.tax_time_zone, posted_gifts.gift_date_time_zone and
-- gift_receipt_facts.gift_date_time_zone, their values and their
-- field_policies rows stay, so docs/security/field-policies/manifest.json
-- still describes the database.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION platform.provision_tenant(p_provisioning_key text, p_name text, p_slug text, p_admin_email text, p_staff_role text, p_reason text)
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

  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  v_digest := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.jsonb_build_array(p_name, p_slug, v_email_norm, v_staff_role)::text,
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
    )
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

DROP FUNCTION public.provision_tenant(text, text, text, text, text, text, text);
DROP FUNCTION platform.provision_tenant(text, text, text, text, text, text, text);
DROP FUNCTION public.set_legal_entity_tax_time_zone(uuid, uuid, text, text);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.set_legal_entity_tax_time_zone(uuid, uuid, text, text);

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

DROP TRIGGER legal_entities_tax_time_zone_guard ON public.legal_entities;
DROP FUNCTION private.legal_entities_tax_time_zone_guard();
DROP FUNCTION private.is_tax_time_zone(text);

REVOKE UPDATE (tax_time_zone) ON public.legal_entities FROM tenant_guard;
REVOKE SELECT (paid_at, gift_date) ON public.staged_gifts FROM authenticated;
REVOKE SELECT (gift_date_time_zone) ON public.gift_receipt_facts FROM authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;

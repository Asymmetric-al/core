-- AL-2681 (WP8d PR 1, M1): organization-level funds schema on ordinary
-- public.funds rows (no parallel table), existing-row classification before
-- CHECK constraints, six-pin deferrable unique cap, field-policy updates and
-- rows, widened tenant_guard policy and column grants (no UPDATE on
-- legal_entity_id/system_purpose/fund_kind, no DELETE), single transactional
-- Legal Entity creator (private.create_legal_entity_with_starter_funds) used
-- by platform.provision_tenant, and idempotent backfill of one hidden starter
-- organization-level fund per existing Legal Entity.
--
-- Locks, taken first in writer order and held to COMMIT:
--   SHARE ROW EXCLUSIVE on public.tenants, public.legal_entities;
--   ACCESS EXCLUSIVE on public.funds.
-- lock_timeout = '5s' stops the run rather than queue behind live traffic.
--
-- Recovery. A run lost between COMMIT and its ledger row stops on replay at
-- ALTER TABLE public.funds ADD COLUMN fund_kind (42701, duplicate column).
-- This file has committed when this read-only check returns true:
--   SELECT EXISTS (
--            SELECT 1 FROM pg_catalog.pg_attribute
--             WHERE attrelid = to_regclass('public.funds')
--               AND attname = 'shortcut_rank'
--               AND NOT attisdropped
--          )
--      AND to_regprocedure('private.create_legal_entity_with_starter_funds(uuid,text,text,text,text)') IS NOT NULL
--      AS committed;
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with version 20261203010000.
--
-- Down. Once any organization-level fund has been created, edited, hidden,
-- pinned, closed, or referenced by money or audit rows, the way back is a
-- forward fix. This Down is an operator last resort for an UNUSED release
-- only, run AFTER the Down of 20261203010100, in one transaction. Each
-- \lines line stands for those lines of that migration file, verbatim.
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   LOCK TABLE public.tenants IN SHARE ROW EXCLUSIVE MODE;
--   LOCK TABLE public.legal_entities IN SHARE ROW EXCLUSIVE MODE;
--   LOCK TABLE public.funds IN ACCESS EXCLUSIVE MODE;
--   DO $$
--   DECLARE
--     v_money_refs BIGINT;
--     v_audit_refs BIGINT;
--     v_hidden_non_starter BIGINT;
--     v_non_starter_org BIGINT;
--   BEGIN
--     SELECT (
--       (SELECT count(*) FROM public.donations AS d JOIN public.funds AS f ON f.id = d.fund_id WHERE f.fund_kind = 'organization') +
--       (SELECT count(*) FROM public.donation_intake_lines AS l JOIN public.funds AS f ON f.id = l.fund_id WHERE f.fund_kind = 'organization') +
--       (SELECT count(*) FROM public.staged_gifts AS g JOIN public.funds AS f ON f.id = g.fund_id WHERE f.fund_kind = 'organization') +
--       (SELECT count(*) FROM public.staged_gift_allocations AS a JOIN public.funds AS f ON f.id = a.fund_id WHERE f.fund_kind = 'organization') +
--       (SELECT count(*) FROM public.posted_gift_lines AS pl JOIN public.funds AS f ON f.id = pl.fund_id WHERE f.fund_kind = 'organization') +
--       (SELECT count(*) FROM public.donor_pledges AS dp JOIN public.funds AS f ON f.id = dp.fund_id WHERE f.fund_kind = 'organization') +
--       (SELECT count(*) FROM public.donation_saga_outbox AS o JOIN public.funds AS f ON f.id = o.fund_id WHERE f.fund_kind = 'organization') +
--       (SELECT count(*) FROM public.giving_target_entity_locks AS lk JOIN public.funds AS f ON f.id = lk.fund_id WHERE f.fund_kind = 'organization')
--     ) INTO v_money_refs;
--     IF v_money_refs > 0 THEN
--       RAISE EXCEPTION 'Down refused: % money row(s) reference an organization-level fund; use a forward fix instead.', v_money_refs
--         USING ERRCODE = '55000';
--     END IF;
--     SELECT count(*) INTO v_audit_refs
--       FROM public.audit_logs AS al
--      WHERE al.action IN (
--        'organization_fund_created',
--        'organization_fund_updated',
--        'organization_fund_visibility_changed',
--        'organization_fund_shortcuts_updated',
--        'organization_fund_pinned',
--        'organization_fund_closed'
--      );
--     IF v_audit_refs > 0 THEN
--       RAISE EXCEPTION 'Down refused: % organization-fund audit row(s) exist; use a forward fix instead.', v_audit_refs
--         USING ERRCODE = '55000';
--     END IF;
--     SELECT count(*) INTO v_hidden_non_starter
--       FROM public.funds AS f
--      WHERE f.public_visibility = 'hidden'
--        AND f.system_purpose IS DISTINCT FROM 'fee_cover'
--        AND NOT (
--          f.fund_kind = 'organization'
--          AND f.id = md5(f.legal_entity_id::TEXT || ':starter_org_fund')::UUID
--          AND f.name = 'General Fund'
--          AND f.restriction_class = 'unrestricted'
--          AND f.public_note IS NULL
--          AND f.shortcut_rank IS NULL
--          AND f.is_active IS TRUE
--        );
--     IF v_hidden_non_starter > 0 THEN
--       RAISE EXCEPTION 'Down refused: % fund(s) are hidden beyond migration-created fee-cover and untouched starter funds; use a forward fix instead.', v_hidden_non_starter
--         USING ERRCODE = '55000';
--     END IF;
--     SELECT count(*) INTO v_non_starter_org
--       FROM public.funds AS f
--      WHERE f.fund_kind = 'organization'
--        AND NOT (
--          f.id = md5(f.legal_entity_id::TEXT || ':starter_org_fund')::UUID
--          AND f.name = 'General Fund'
--          AND f.public_visibility = 'hidden'
--          AND f.restriction_class = 'unrestricted'
--          AND f.public_note IS NULL
--          AND f.shortcut_rank IS NULL
--          AND f.is_active IS TRUE
--        );
--     IF v_non_starter_org > 0 THEN
--       RAISE EXCEPTION 'Down refused: % non-starter or modified organization-level fund(s) exist; use a forward fix instead.', v_non_starter_org
--         USING ERRCODE = '55000';
--     END IF;
--   END;
--   $$;
--   DELETE FROM public.funds WHERE fund_kind = 'organization';
--   DROP FUNCTION platform.provision_tenant(text, text, text, text, text, text);
--   \lines 135-325 of 20261125070000_wp3a2_tenant_provisioning.sql
--   DROP FUNCTION private.create_legal_entity_with_starter_funds(uuid, text, text, text, text);
--   DROP TRIGGER funds_default_fund_kind ON public.funds;
--   DROP FUNCTION private.funds_default_fund_kind();
--   DROP POLICY tenant_guard_isolation ON public.funds;
--   CREATE POLICY tenant_guard_isolation
--     ON public.funds
--     FOR SELECT
--     TO tenant_guard
--     USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));
--   REVOKE INSERT, UPDATE ON TABLE public.funds FROM tenant_guard;
--   REVOKE SELECT (
--     fund_kind, public_visibility, restriction_class, public_note, shortcut_rank,
--     currency, missionary_id, system_purpose, created_at, updated_at
--   ) ON TABLE public.funds FROM tenant_guard;
--   UPDATE public.field_policies
--      SET visible = false
--    WHERE record_type = 'funds'
--      AND field_key = 'name'
--      AND surface IN ('donor', 'public')
--      AND tenant_id IS NULL;
--   DELETE FROM public.field_policies
--    WHERE record_type = 'funds'
--      AND field_key IN ('fund_kind', 'public_visibility', 'restriction_class', 'public_note', 'shortcut_rank')
--      AND tenant_id IS NULL;
--   DROP INDEX public.funds_tenant_org_active_idx;
--   ALTER TABLE public.funds
--     DROP CONSTRAINT funds_tenant_shortcut_rank_key,
--     DROP CONSTRAINT funds_public_note_length_check,
--     DROP CONSTRAINT funds_shortcut_rank_active_org_check,
--     DROP CONSTRAINT funds_shortcut_rank_range_check,
--     DROP CONSTRAINT funds_restriction_class_check,
--     DROP CONSTRAINT funds_reserved_hidden_check,
--     DROP CONSTRAINT funds_public_visibility_check,
--     DROP CONSTRAINT funds_missionary_kind_check,
--     DROP CONSTRAINT funds_system_kind_check,
--     DROP CONSTRAINT funds_organization_kind_check,
--     DROP CONSTRAINT funds_fund_kind_check,
--     DROP COLUMN shortcut_rank,
--     DROP COLUMN public_note,
--     DROP COLUMN restriction_class,
--     DROP COLUMN public_visibility,
--     DROP COLUMN fund_kind;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.tenants IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.legal_entities IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.funds IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.funds
  ADD COLUMN fund_kind TEXT,
  ADD COLUMN public_visibility TEXT,
  ADD COLUMN restriction_class TEXT,
  ADD COLUMN public_note TEXT,
  ADD COLUMN shortcut_rank SMALLINT;

UPDATE public.funds
   SET fund_kind = CASE
         WHEN system_purpose IS NOT NULL THEN 'system'
         WHEN missionary_id IS NOT NULL THEN 'missionary'
         WHEN start_date IS NOT NULL OR end_date IS NOT NULL THEN 'campaign'
         WHEN COALESCE(goal_amount, 0) > 0 THEN 'project'
         ELSE 'other'
       END,
       public_visibility = CASE
         WHEN system_purpose IS NOT NULL THEN 'hidden'
         ELSE 'direct_link_only'
       END,
       restriction_class = 'unrestricted';

ALTER TABLE public.funds
  ALTER COLUMN fund_kind SET NOT NULL,
  ALTER COLUMN public_visibility SET NOT NULL,
  ALTER COLUMN public_visibility SET DEFAULT 'hidden',
  ALTER COLUMN restriction_class SET NOT NULL,
  ALTER COLUMN restriction_class SET DEFAULT 'unrestricted';

ALTER TABLE public.funds
  ADD CONSTRAINT funds_fund_kind_check
    CHECK (fund_kind IN ('organization', 'missionary', 'project', 'campaign', 'other', 'system')),
  ADD CONSTRAINT funds_organization_kind_check
    CHECK (fund_kind <> 'organization' OR (missionary_id IS NULL AND system_purpose IS NULL)),
  ADD CONSTRAINT funds_system_kind_check
    CHECK ((system_purpose IS NOT NULL) = (fund_kind = 'system')),
  ADD CONSTRAINT funds_missionary_kind_check
    CHECK ((missionary_id IS NOT NULL) = (fund_kind = 'missionary')),
  ADD CONSTRAINT funds_public_visibility_check
    CHECK (public_visibility IN ('listed', 'direct_link_only', 'hidden')),
  ADD CONSTRAINT funds_reserved_hidden_check
    CHECK (system_purpose IS NULL OR public_visibility = 'hidden'),
  ADD CONSTRAINT funds_restriction_class_check
    CHECK (restriction_class IN ('unrestricted', 'purpose_restricted')),
  ADD CONSTRAINT funds_shortcut_rank_range_check
    CHECK (shortcut_rank IS NULL OR shortcut_rank BETWEEN 1 AND 6),
  ADD CONSTRAINT funds_shortcut_rank_active_org_check
    CHECK (shortcut_rank IS NULL OR (is_active IS TRUE AND fund_kind = 'organization')),
  ADD CONSTRAINT funds_public_note_length_check
    CHECK (public_note IS NULL OR (pg_catalog.char_length(public_note) BETWEEN 1 AND 500)),
  ADD CONSTRAINT funds_tenant_shortcut_rank_key
    UNIQUE (tenant_id, shortcut_rank)
    DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION private.funds_default_fund_kind()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NEW.fund_kind IS NULL THEN
    NEW.fund_kind := CASE
      WHEN NEW.system_purpose IS NOT NULL THEN 'system'
      WHEN NEW.missionary_id IS NOT NULL THEN 'missionary'
      WHEN NEW.start_date IS NOT NULL OR NEW.end_date IS NOT NULL THEN 'campaign'
      WHEN COALESCE(NEW.goal_amount, 0) > 0 THEN 'project'
      ELSE 'other'
    END;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.funds_default_fund_kind() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.funds_default_fund_kind()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER funds_default_fund_kind
  BEFORE INSERT ON public.funds
  FOR EACH ROW
  EXECUTE FUNCTION private.funds_default_fund_kind();

CREATE INDEX funds_tenant_org_active_idx
  ON public.funds (tenant_id, shortcut_rank ASC NULLS LAST, id)
  WHERE fund_kind = 'organization' AND is_active IS TRUE;

UPDATE public.field_policies
   SET visible = true
 WHERE record_type = 'funds'
   AND field_key = 'name'
   AND surface IN ('donor', 'public')
   AND tenant_id IS NULL;

INSERT INTO public.field_policies (
  record_type,
  field_key,
  surface,
  visible,
  editable,
  exportable,
  sensitivity_category
)
SELECT 'funds',
       f.field_key,
       s.surface,
       pg_catalog.substr(s.flags, 1, 1) = 'v',
       pg_catalog.substr(s.flags, 2, 1) = 'e',
       pg_catalog.substr(s.flags, 3, 1) = 'x',
       f.category::public.field_sensitivity_category
  FROM (
    VALUES
      ('fund_kind', 'internal', 'v--', '---', '---', '---', '---'),
      ('public_visibility', 'internal', 've-', '---', '---', '---', '---'),
      ('restriction_class', 'financial', 've-', '---', '---', '---', '---'),
      ('public_note', 'public', 've-', 'v--', '---', 'v--', '---'),
      ('shortcut_rank', 'internal', 've-', '---', '---', '---', '---')
  ) AS f(field_key, category, mc, dn, ms, pb, ex)
 CROSS JOIN LATERAL (
   VALUES
     ('mission_control', f.mc),
     ('donor', f.dn),
     ('missionary', f.ms),
     ('public', f.pb),
     ('export', f.ex)
 ) AS s(surface, flags);

DROP POLICY tenant_guard_isolation ON public.funds;
CREATE POLICY tenant_guard_isolation
  ON public.funds
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT SELECT (
  fund_kind,
  public_visibility,
  restriction_class,
  public_note,
  shortcut_rank,
  currency,
  missionary_id,
  system_purpose,
  created_at,
  updated_at
) ON TABLE public.funds TO tenant_guard;

GRANT INSERT (
  tenant_id,
  legal_entity_id,
  name,
  currency,
  fund_kind,
  public_visibility,
  restriction_class,
  public_note,
  is_active,
  created_at,
  updated_at
) ON TABLE public.funds TO tenant_guard;

GRANT UPDATE (
  name,
  public_visibility,
  restriction_class,
  public_note,
  shortcut_rank,
  is_active,
  updated_at
) ON TABLE public.funds TO tenant_guard;

CREATE FUNCTION private.create_legal_entity_with_starter_funds(
  p_tenant_id UUID,
  p_name TEXT,
  p_country_code TEXT DEFAULT 'US',
  p_currency TEXT DEFAULT 'usd',
  p_legal_name TEXT DEFAULT NULL
)
RETURNS TABLE (
  legal_entity_id UUID,
  fee_cover_fund_id UUID,
  starter_fund_id UUID
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_country TEXT;
  v_currency TEXT;
  v_legal_name TEXT;
  v_entity UUID;
  v_fee_fund UUID;
  v_starter_fund UUID;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'private: organization not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
     FROM public.tenants AS t
    WHERE t.id = p_tenant_id
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'private: organization not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_name IS NULL
     OR p_name ~ '^[[:space:]]|[[:space:]]$'
     OR pg_catalog.length(p_name) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'private: a valid legal entity name is required' USING ERRCODE = '22023';
  END IF;

  v_country := COALESCE(NULLIF(pg_catalog.upper(pg_catalog.btrim(p_country_code)), ''), 'US');
  v_currency := COALESCE(NULLIF(pg_catalog.lower(pg_catalog.btrim(p_currency)), ''), 'usd');
  v_legal_name := COALESCE(NULLIF(p_legal_name, ''), p_name);

  INSERT INTO public.legal_entities (tenant_id, name, country_code, currency, legal_name)
  VALUES (p_tenant_id, p_name, v_country, v_currency, v_legal_name)
  RETURNING id INTO v_entity;

  INSERT INTO public.funds (
    tenant_id,
    legal_entity_id,
    name,
    currency,
    system_purpose,
    fund_kind,
    public_visibility,
    restriction_class,
    is_active
  )
  VALUES (
    p_tenant_id,
    v_entity,
    'Fee cover',
    v_currency,
    'fee_cover',
    'system',
    'hidden',
    'unrestricted',
    true
  )
  RETURNING id INTO v_fee_fund;

  INSERT INTO public.funds (
    id,
    tenant_id,
    legal_entity_id,
    name,
    currency,
    fund_kind,
    public_visibility,
    restriction_class,
    is_active
  )
  VALUES (
    pg_catalog.md5(v_entity::TEXT || ':starter_org_fund')::UUID,
    p_tenant_id,
    v_entity,
    'General Fund',
    v_currency,
    'organization',
    'hidden',
    'unrestricted',
    true
  )
  RETURNING id INTO v_starter_fund;

  RETURN QUERY SELECT v_entity, v_fee_fund, v_starter_fund;
END;
$$;

COMMENT ON FUNCTION private.create_legal_entity_with_starter_funds(UUID, TEXT, TEXT, TEXT, TEXT) IS
  'Single transactional Legal Entity creation path (AL-2681 WP8d PR 1, B3): creates a Legal Entity, its reserved Fee cover fund, and its hidden unrestricted starter organization-level fund atomically.';

ALTER FUNCTION private.create_legal_entity_with_starter_funds(UUID, TEXT, TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.create_legal_entity_with_starter_funds(UUID, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION platform.provision_tenant(
  p_provisioning_key text,
  p_name text,
  p_slug text,
  p_admin_email text,
  p_staff_role text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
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
$$;

ALTER FUNCTION platform.provision_tenant(text, text, text, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.provision_tenant(text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.provision_tenant(text, text, text, text, text, text) TO authenticated;

INSERT INTO public.funds (
  id,
  tenant_id,
  legal_entity_id,
  name,
  currency,
  fund_kind,
  public_visibility,
  restriction_class,
  is_active
)
SELECT pg_catalog.md5(le.id::TEXT || ':starter_org_fund')::UUID,
       le.tenant_id,
       le.id,
       'General Fund',
       le.currency,
       'organization',
       'hidden',
       'unrestricted',
       true
  FROM public.legal_entities AS le
 WHERE NOT EXISTS (
   SELECT 1
     FROM public.funds AS f
    WHERE f.tenant_id = le.tenant_id
      AND f.legal_entity_id = le.id
      AND f.fund_kind = 'organization'
 )
ON CONFLICT (id) DO NOTHING;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');

-- AL-2681 (WP8d PR 1, M2): governed tenant_guard organization-level fund
-- lifecycle commands (create, update, visibility, shortcuts, pin, close) and
-- public invoker wrappers; private.normalize_fund_text and
-- private.fund_has_money_history helpers; a contribution_adjustments trigger
-- (private.lock_contribution_adjustment_funds) that takes FOR KEY SHARE on
-- each destination fund, so a correction serializes with a fund edit like
-- every other money road; host-resolved public org-fund
-- projection (public.list_public_organization_funds); checkout_giving_config
-- name and visibility updates; begin_line_gift hidden-fund refusal and
-- FOR KEY SHARE serialization; check_signed_in_repeat_gift hidden/closed
-- refusal; review_staged_gift_allocations R2/A1/A3 rules;
-- approve_and_post_staged_gift (20261202020000's definition, its refund
-- guard included) with org-only restriction_class stamping on
-- gift_receipt_facts.lines_snapshot; platform.provision_tenant replacement
-- calling private.create_legal_entity_with_starter_funds; and idempotent
-- backfill of one hidden starter organization-level fund per existing Legal
-- Entity (installed atomically with visibility checks so no committed state
-- ever exposes a starter fund without visibility enforcement, A2).
--
-- Locks. Rule: this file never waits for a lock while it holds one, so no live
-- transaction (including a staff tax-ID edit holding a Legal Entity row FOR
-- UPDATE) is ever the victim of a deadlock with it. It acquires every lock it
-- needs in one step, each NOWAIT, using EXCLUSIVE on every table whose rows
-- the starter backfill's foreign keys or writes lock (EXCLUSIVE excludes ROW
-- SHARE as well as writers, leaving no row lock to wait on), ROW SHARE on
-- public.missionaries (SQL body validation + nullable FK check), SHARE ROW
-- EXCLUSIVE on public.contribution_adjustments (CREATE TRIGGER), and ACCESS
-- SHARE on the four remaining tables validated by SQL function bodies:
--   EXCLUSIVE on public.tenants, public.legal_entities, public.funds,
--   public.currency_metadata, private.wp8d_1_org_funds_down;
--   SHARE ROW EXCLUSIVE on public.contribution_adjustments;
--   ROW SHARE on public.missionaries;
--   ACCESS SHARE on public.site_domains, public.sites,
--   public.donor_portal_hosts, public.payment_account_bindings.
-- When any lock is held elsewhere, the inner block releases all acquired locks,
-- sleeps 0.10 to 0.25 seconds, and retries up to 40 times (~4 to 10 seconds).
-- After 40 tries it stops with 55P03 wp8d_1_commands_busy, holding no lock and
-- having changed nothing; the release job shows that error under its Supabase
-- migrations step, deploys nothing, and a fresh run can apply the file again.
-- While it runs, plain SELECT reads of all tables and all live reads/writes of
-- missionaries, sites, site_domains, donor_portal_hosts, and
-- payment_account_bindings proceed unblocked; locking/write requests on
-- tenants, legal_entities, funds, and currency_metadata, and writes of
-- contribution_adjustments, meet only a short wait until COMMIT.
-- lock_timeout = '5s' bounds any remaining catalog lock.
--
-- Recovery. A run lost between COMMIT and its ledger row stops on replay at
-- INSERT INTO private.wp8d_1_org_funds_down (23505, duplicate key) or
-- CREATE FUNCTION private.normalize_fund_text (42723, function already exists).
-- This file has committed when this read-only check returns true:
--   SELECT to_regprocedure('public.list_public_organization_funds(text)') IS NOT NULL
--      AND to_regprocedure('public.close_organization_fund(uuid,uuid,text)') IS NOT NULL
--      AS committed;
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with version 20261203010100.
--
-- Down. Once any organization-level fund has been created, edited, hidden,
-- pinned, closed, or referenced by money or audit rows, the way back is a
-- forward fix. For an UNUSED release, run the standalone single-transaction
-- rollback script (which reverts both 20261203010100 and 20261203010000 in
-- one transaction, removes both versions from schema_migrations, and documents
-- the Web Studio draft check):
--   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20261203010100_wp8d_1_org_funds.sql
-- as postgres in one psql session after rolling back application code.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.tenants IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.legal_entities IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.funds IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.currency_metadata IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE private.wp8d_1_org_funds_down IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.contribution_adjustments IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.missionaries IN ROW SHARE MODE NOWAIT;
      LOCK TABLE public.site_domains IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.sites IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.donor_portal_hosts IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.payment_account_bindings IN ACCESS SHARE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'wp8d_1_commands_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table 20261203010100 needs on each of 40 tries; it holds no lock and changed nothing.',
                HINT = 'Run the migration again.';
      END IF;
      RAISE NOTICE 'wp8d_1_lock_retry try=%', v_try;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

INSERT INTO private.wp8d_1_org_funds_down (kind, name, definition, owner, acl)
SELECT 'replaced',
       f.name,
       pg_catalog.pg_get_functiondef(p.oid),
       pg_catalog.pg_get_userbyid(p.proowner),
       p.proacl::TEXT
  FROM (VALUES
    ('platform.provision_tenant(text,text,text,text,text,text)'),
    ('public.checkout_giving_config(text,jsonb,text,uuid)'),
    ('tenant_guard.begin_line_gift(uuid,text,text,text,jsonb,bigint,text,boolean,text,jsonb,jsonb,uuid)'),
    ('tenant_guard.review_staged_gift_allocations(uuid,uuid,jsonb,timestamptz,text)'),
    ('tenant_guard.approve_and_post_staged_gift(uuid,uuid,timestamptz,uuid,text)'),
    ('tenant_guard.check_signed_in_repeat_gift(uuid,text,text,jsonb,bigint,uuid,jsonb)')
  ) AS f(name)
  JOIN pg_catalog.pg_proc AS p
    ON p.oid = pg_catalog.to_regprocedure(f.name);

DO $$
DECLARE
  v_recorded INTEGER;
BEGIN
  SELECT pg_catalog.count(*)::INTEGER
    INTO v_recorded
    FROM private.wp8d_1_org_funds_down
   WHERE kind = 'replaced';
  IF v_recorded <> 6 THEN
    RAISE EXCEPTION 'wp8d_1_down_snapshot_incomplete: expected 6 replaced functions, recorded %', v_recorded
      USING ERRCODE = '55000';
  END IF;
END;
$$;

CREATE FUNCTION private.normalize_fund_text(p_value TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_trimmed TEXT;
BEGIN
  IF p_value IS NULL THEN
    RETURN NULL;
  END IF;

  IF p_value ~ E'[\u0001-\u0008\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]' THEN
    RAISE EXCEPTION 'fund_text_invalid_characters'
      USING ERRCODE = '22023',
            DETAIL = 'Control and bidirectional formatting characters are not allowed.';
  END IF;

  v_trimmed := pg_catalog.btrim(
    p_value,
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF\u200B\u200C\u200D\u2060'
  );

  IF v_trimmed ~ E'[\u0001-\u001F\u007F-\u009F\u2028\u2029]' THEN
    RAISE EXCEPTION 'fund_text_invalid_characters'
      USING ERRCODE = '22023',
            DETAIL = 'Control and line-separator characters are not allowed.';
  END IF;

  RETURN v_trimmed;
END;
$$;

ALTER FUNCTION private.normalize_fund_text(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.normalize_fund_text(TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.normalize_fund_text(TEXT) TO tenant_guard;

CREATE FUNCTION private.fund_has_money_history(p_tenant_id UUID, p_fund_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL
     OR p_fund_id IS NULL
     OR (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch'
      USING ERRCODE = '42501';
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.fund_id = p_fund_id
  ) OR EXISTS (
    SELECT 1
      FROM public.donation_intake_lines AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.fund_id = p_fund_id
  ) OR EXISTS (
    SELECT 1
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.fund_id = p_fund_id
  ) OR EXISTS (
    SELECT 1
      FROM public.staged_gift_allocations AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.fund_id = p_fund_id
  ) OR EXISTS (
    SELECT 1
      FROM public.posted_gift_lines AS pl
     WHERE pl.tenant_id = p_tenant_id
       AND pl.fund_id = p_fund_id
  ) OR EXISTS (
    SELECT 1
      FROM public.donor_pledges AS dp
     WHERE dp.tenant_id = p_tenant_id
       AND dp.fund_id = p_fund_id
  ) OR EXISTS (
    SELECT 1
      FROM public.donation_saga_outbox AS o
     WHERE o.tenant_id = p_tenant_id
       AND o.fund_id = p_fund_id
  ) OR EXISTS (
    SELECT 1
      FROM public.giving_target_entity_locks AS lk
     WHERE lk.tenant_id = p_tenant_id
       AND lk.fund_id = p_fund_id
  ) OR EXISTS (
    SELECT 1
      FROM public.contribution_adjustments AS ca
     WHERE ca.tenant_id = p_tenant_id
       AND (
         pg_catalog.lower(ca.effective_values ->> 'fundId') = p_fund_id::TEXT
         OR EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(
                    CASE
                      WHEN pg_catalog.jsonb_typeof(ca.effective_values -> 'designationLines') = 'array'
                        THEN ca.effective_values -> 'designationLines'
                      ELSE '[]'::JSONB
                    END
                  ) AS line(value)
            WHERE pg_catalog.lower(line.value ->> 'fundId') = p_fund_id::TEXT
         )
       )
  );
END;
$$;

ALTER FUNCTION private.fund_has_money_history(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.fund_has_money_history(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.fund_has_money_history(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.lock_contribution_adjustment_funds()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1
     FROM public.funds AS f
    WHERE f.tenant_id = NEW.tenant_id
      AND f.id IN (
        SELECT pg_catalog.lower(d.fund_text)::UUID
          FROM (
            SELECT NEW.effective_values ->> 'fundId' AS fund_text
            UNION ALL
            SELECT line.value ->> 'fundId'
              FROM pg_catalog.jsonb_array_elements(
                     CASE
                       WHEN pg_catalog.jsonb_typeof(NEW.effective_values -> 'designationLines') = 'array'
                         THEN NEW.effective_values -> 'designationLines'
                       ELSE '[]'::JSONB
                     END
                   ) AS line(value)
          ) AS d
         WHERE pg_catalog.lower(d.fund_text) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      )
    ORDER BY f.id
      FOR KEY SHARE;
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.lock_contribution_adjustment_funds() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.lock_contribution_adjustment_funds()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER contribution_adjustments_lock_destination_funds
  AFTER INSERT OR UPDATE OF tenant_id, effective_values ON public.contribution_adjustments
  FOR EACH ROW
  EXECUTE FUNCTION private.lock_contribution_adjustment_funds();

CREATE FUNCTION tenant_guard.create_organization_fund(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_name TEXT,
  p_restriction_class TEXT,
  p_public_visibility TEXT,
  p_public_note TEXT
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
  v_name TEXT;
  v_name_visible_len INTEGER;
  v_restriction_class TEXT;
  v_public_visibility TEXT;
  v_public_note TEXT;
  v_entity_id UUID;
  v_entity_currency TEXT;
  v_entity_ids UUID[];
  v_entity_currencies TEXT[];
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_fund RECORD;
  v_after JSONB;
  v_payload JSONB;
  v_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');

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

  v_capability_held := 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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

  v_name := private.normalize_fund_text(p_name);
  v_name_visible_len := pg_catalog.char_length(
    pg_catalog.regexp_replace(COALESCE(v_name, ''), E'[\u200B\u200C\u200D\u2060\uFEFF]', '', 'g')
  );
  IF v_name IS NULL
     OR v_name_visible_len < 1
     OR pg_catalog.char_length(v_name) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'fund_name_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A non-blank fund name of 1 to 160 characters is required.';
  END IF;

  v_restriction_class := COALESCE(NULLIF(pg_catalog.btrim(p_restriction_class), ''), 'unrestricted');
  IF v_restriction_class NOT IN ('unrestricted', 'purpose_restricted') THEN
    RAISE EXCEPTION 'fund_restriction_class_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_public_visibility := COALESCE(NULLIF(pg_catalog.btrim(p_public_visibility), ''), 'hidden');
  IF v_public_visibility NOT IN ('listed', 'direct_link_only', 'hidden') THEN
    RAISE EXCEPTION 'fund_visibility_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_public_note := NULLIF(private.normalize_fund_text(p_public_note), '');
  IF v_public_note IS NOT NULL AND pg_catalog.char_length(v_public_note) > 500 THEN
    RAISE EXCEPTION 'fund_public_note_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A public note must be at most 500 characters.';
  END IF;

  IF p_legal_entity_id IS NOT NULL THEN
    SELECT le.id, le.currency
      INTO v_entity_id, v_entity_currency
      FROM public.legal_entities AS le
     WHERE le.tenant_id = v_ctx.tenant_id
       AND le.id = p_legal_entity_id
       FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'legal_entity_not_found'
        USING ERRCODE = 'P0002';
    END IF;
  ELSE
    SELECT pg_catalog.array_agg(e.id), pg_catalog.array_agg(e.currency)
      INTO v_entity_ids, v_entity_currencies
      FROM (
        SELECT le.id, le.currency
          FROM public.legal_entities AS le
         WHERE le.tenant_id = v_ctx.tenant_id
         ORDER BY le.id
           FOR SHARE
      ) AS e;
    IF COALESCE(pg_catalog.cardinality(v_entity_ids), 0) <> 1 THEN
      RAISE EXCEPTION 'legal_entity_required'
        USING ERRCODE = '22023';
    END IF;
    v_entity_id := v_entity_ids[1];
    v_entity_currency := v_entity_currencies[1];
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  INSERT INTO public.funds (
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
  )
  VALUES (
    v_ctx.tenant_id,
    v_entity_id,
    v_name,
    v_entity_currency,
    'organization',
    v_public_visibility,
    v_restriction_class,
    v_public_note,
    true,
    v_now,
    v_now
  )
  RETURNING id,
            tenant_id,
            legal_entity_id,
            name,
            currency,
            fund_kind,
            public_visibility,
            restriction_class,
            public_note,
            is_active,
            shortcut_rank,
            created_at,
            updated_at
    INTO v_fund;

  v_after := pg_catalog.jsonb_build_object(
    'id', v_fund.id,
    'legal_entity_id', v_fund.legal_entity_id,
    'name', v_fund.name,
    'currency', v_fund.currency,
    'fund_kind', v_fund.fund_kind,
    'public_visibility', v_fund.public_visibility,
    'restriction_class', v_fund.restriction_class,
    'public_note', v_fund.public_note,
    'is_active', v_fund.is_active,
    'shortcut_rank', v_fund.shortcut_rank
  );

  v_payload := pg_catalog.jsonb_build_object(
    'legal_entity_id', v_entity_id,
    'name', v_name,
    'restriction_class', v_restriction_class,
    'public_visibility', v_public_visibility,
    'public_note', v_public_note
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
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
    v_profile_id,
    'contributions.organization_fund.create',
    'fund',
    v_fund.id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    v_after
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
    'organization_fund_created',
    'fund',
    v_fund.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'fund_id', v_fund.id,
      'before', NULL,
      'after', v_after
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'id', v_fund.id,
    'legal_entity_id', v_fund.legal_entity_id,
    'name', v_fund.name,
    'currency', v_fund.currency,
    'fund_kind', v_fund.fund_kind,
    'public_visibility', v_fund.public_visibility,
    'restriction_class', v_fund.restriction_class,
    'public_note', v_fund.public_note,
    'is_active', v_fund.is_active,
    'shortcut_rank', v_fund.shortcut_rank,
    'created_at', v_fund.created_at,
    'updated_at', v_fund.updated_at
  );
END;
$$;

CREATE FUNCTION tenant_guard.update_organization_fund(
  p_tenant_id UUID,
  p_fund_id UUID,
  p_name TEXT DEFAULT NULL,
  p_public_note TEXT DEFAULT NULL,
  p_restriction_class TEXT DEFAULT NULL,
  p_clear_public_note BOOLEAN DEFAULT false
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
  v_name TEXT;
  v_name_visible_len INTEGER;
  v_public_note TEXT;
  v_update_note BOOLEAN;
  v_clear_note BOOLEAN;
  v_restriction_class TEXT;
  v_fund RECORD;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_before JSONB;
  v_after JSONB;
  v_payload JSONB;
  v_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');
  v_update_note := false;
  v_clear_note := COALESCE(p_clear_public_note, false);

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

  v_capability_held := 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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

  IF p_fund_id IS NULL THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_name IS NOT NULL THEN
    v_name := private.normalize_fund_text(p_name);
    v_name_visible_len := pg_catalog.char_length(
      pg_catalog.regexp_replace(COALESCE(v_name, ''), E'[\u200B\u200C\u200D\u2060\uFEFF]', '', 'g')
    );
    IF v_name IS NULL
       OR v_name_visible_len < 1
       OR pg_catalog.char_length(v_name) NOT BETWEEN 1 AND 160 THEN
      RAISE EXCEPTION 'fund_name_invalid'
        USING ERRCODE = '22023',
              DETAIL = 'A non-blank fund name of 1 to 160 characters is required.';
    END IF;
  END IF;

  IF v_clear_note THEN
    IF p_public_note IS NOT NULL
       AND NULLIF(private.normalize_fund_text(p_public_note), '') IS NOT NULL THEN
      RAISE EXCEPTION 'fund_public_note_invalid'
        USING ERRCODE = '22023',
              DETAIL = 'Cannot provide a non-empty public note while clearing it.';
    END IF;
    v_update_note := true;
    v_public_note := NULL;
  ELSIF p_public_note IS NOT NULL THEN
    v_update_note := true;
    v_public_note := NULLIF(private.normalize_fund_text(p_public_note), '');
    IF v_public_note IS NOT NULL AND pg_catalog.char_length(v_public_note) > 500 THEN
      RAISE EXCEPTION 'fund_public_note_invalid'
        USING ERRCODE = '22023',
              DETAIL = 'A public note must be at most 500 characters.';
    END IF;
  END IF;

  IF p_restriction_class IS NOT NULL
     AND p_restriction_class NOT IN ('unrestricted', 'purpose_restricted') THEN
    RAISE EXCEPTION 'fund_restriction_class_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT f.id,
         f.tenant_id,
         f.legal_entity_id,
         f.name,
         f.currency,
         f.fund_kind,
         f.public_visibility,
         f.restriction_class,
         f.public_note,
         f.is_active,
         f.is_reserved_fee_cover,
         f.shortcut_rank,
         f.created_at,
         f.updated_at
    INTO v_fund
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_fund.fund_kind IS DISTINCT FROM 'organization' OR v_fund.is_reserved_fee_cover THEN
    RAISE EXCEPTION 'fund_not_organization'
      USING ERRCODE = '23514';
  END IF;

  v_name := COALESCE(v_name, v_fund.name);
  v_public_note := CASE WHEN v_update_note THEN v_public_note ELSE v_fund.public_note END;
  v_restriction_class := COALESCE(p_restriction_class, v_fund.restriction_class);

  IF v_restriction_class IS DISTINCT FROM v_fund.restriction_class THEN
    IF private.fund_has_money_history(v_ctx.tenant_id, p_fund_id) THEN
      RAISE EXCEPTION 'This fund has received a gift. Close this fund and open another to use a different restriction class.'
        USING ERRCODE = '23514',
              HINT = 'fund_restriction_class_locked';
    END IF;
  END IF;

  IF v_name IS DISTINCT FROM v_fund.name
     AND (
       v_fund.restriction_class = 'purpose_restricted'
       OR v_restriction_class = 'purpose_restricted'
     ) THEN
    IF private.fund_has_money_history(v_ctx.tenant_id, p_fund_id) THEN
      RAISE EXCEPTION 'This fund has received a gift. Close this fund and open another to change what it is for.'
        USING ERRCODE = '23514',
              HINT = 'fund_purpose_name_locked';
    END IF;
  END IF;

  v_before := pg_catalog.jsonb_build_object(
    'name', v_fund.name,
    'public_note', v_fund.public_note,
    'restriction_class', v_fund.restriction_class
  );

  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  UPDATE public.funds AS f
     SET name = v_name,
         public_note = v_public_note,
         restriction_class = v_restriction_class,
         updated_at = v_now
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id;

  v_after := pg_catalog.jsonb_build_object(
    'name', v_name,
    'public_note', v_public_note,
    'restriction_class', v_restriction_class
  );

  v_payload := pg_catalog.jsonb_build_object(
    'fund_id', p_fund_id,
    'name', v_name,
    'public_note', v_public_note,
    'restriction_class', v_restriction_class
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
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
    v_profile_id,
    'contributions.organization_fund.update',
    'fund',
    p_fund_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object('before', v_before, 'after', v_after)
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
    'organization_fund_updated',
    'fund',
    p_fund_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'fund_id', p_fund_id,
      'before', v_before,
      'after', v_after
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'id', v_fund.id,
    'legal_entity_id', v_fund.legal_entity_id,
    'name', v_name,
    'currency', v_fund.currency,
    'fund_kind', v_fund.fund_kind,
    'public_visibility', v_fund.public_visibility,
    'restriction_class', v_restriction_class,
    'public_note', v_public_note,
    'is_active', v_fund.is_active,
    'shortcut_rank', v_fund.shortcut_rank,
    'created_at', v_fund.created_at,
    'updated_at', v_now
  );
END;
$$;

CREATE FUNCTION tenant_guard.set_organization_fund_visibility(
  p_tenant_id UUID,
  p_fund_id UUID,
  p_public_visibility TEXT,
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
  v_reason TEXT;
  v_reason_visible_len INTEGER;
  v_fund RECORD;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_before JSONB;
  v_after JSONB;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');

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

  v_capability_held := 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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

  IF p_fund_id IS NULL THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_public_visibility IS NULL
     OR p_public_visibility NOT IN ('listed', 'direct_link_only', 'hidden') THEN
    RAISE EXCEPTION 'fund_visibility_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := NULLIF(private.normalize_fund_text(p_reason), '');
  IF v_reason IS NOT NULL AND pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'fund_visibility_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('org_fund_pins:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT f.id,
         f.tenant_id,
         f.legal_entity_id,
         f.name,
         f.currency,
         f.fund_kind,
         f.public_visibility,
         f.restriction_class,
         f.public_note,
         f.is_active,
         f.is_reserved_fee_cover,
         f.shortcut_rank,
         f.created_at,
         f.updated_at
    INTO v_fund
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_fund.fund_kind IS DISTINCT FROM 'organization' OR v_fund.is_reserved_fee_cover THEN
    RAISE EXCEPTION 'fund_not_organization'
      USING ERRCODE = '23514';
  END IF;

  IF v_fund.is_active IS NOT TRUE AND p_public_visibility <> 'hidden' THEN
    RAISE EXCEPTION 'closed_fund_cannot_be_exposed'
      USING ERRCODE = '23514';
  END IF;

  IF v_fund.public_visibility = 'listed' AND p_public_visibility = 'hidden' THEN
    v_reason_visible_len := pg_catalog.char_length(
      pg_catalog.regexp_replace(COALESCE(v_reason, ''), E'[\u200B\u200C\u200D\u2060\uFEFF]', '', 'g')
    );
    IF v_reason IS NULL OR v_reason_visible_len < 3 OR pg_catalog.char_length(v_reason) > 500 THEN
      RAISE EXCEPTION 'fund_visibility_reason_required'
        USING ERRCODE = '22023',
              DETAIL = 'A non-blank reason of 3 to 500 characters is required to hide a listed fund.';
    END IF;
  END IF;

  v_before := pg_catalog.jsonb_build_object(
    'public_visibility', v_fund.public_visibility,
    'is_active', v_fund.is_active
  );
  v_after := pg_catalog.jsonb_build_object(
    'public_visibility', p_public_visibility,
    'is_active', v_fund.is_active
  );

  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  UPDATE public.funds AS f
     SET public_visibility = p_public_visibility,
         updated_at = v_now
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id;

  v_payload := pg_catalog.jsonb_build_object(
    'fund_id', p_fund_id,
    'public_visibility', p_public_visibility,
    'reason', v_reason
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := CASE
    WHEN v_reason IS NOT NULL
    THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')), 'hex')
    ELSE NULL
  END;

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
    v_profile_id,
    'contributions.organization_fund.set_visibility',
    'fund',
    p_fund_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object('before', v_before, 'after', v_after)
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
    'organization_fund_visibility_changed',
    'fund',
    p_fund_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'fund_id', p_fund_id,
      'before', v_before,
      'after', v_after,
      'reason', v_reason,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'id', v_fund.id,
    'legal_entity_id', v_fund.legal_entity_id,
    'name', v_fund.name,
    'currency', v_fund.currency,
    'fund_kind', v_fund.fund_kind,
    'public_visibility', p_public_visibility,
    'restriction_class', v_fund.restriction_class,
    'public_note', v_fund.public_note,
    'is_active', v_fund.is_active,
    'shortcut_rank', v_fund.shortcut_rank,
    'created_at', v_fund.created_at,
    'updated_at', v_now
  );
END;
$$;

CREATE FUNCTION tenant_guard.set_organization_fund_shortcuts(
  p_tenant_id UUID,
  p_fund_ids UUID[]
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
  v_ids UUID[];
  v_count INTEGER;
  v_distinct_count INTEGER;
  v_before_ids UUID[];
  v_target RECORD;
  v_rank SMALLINT;
  v_id UUID;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_payload JSONB;
  v_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');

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

  v_capability_held := 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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

  v_ids := COALESCE(p_fund_ids, ARRAY[]::UUID[]);
  IF COALESCE(pg_catalog.array_ndims(v_ids), 0) > 1 THEN
    RAISE EXCEPTION 'fund_shortcut_invalid'
      USING ERRCODE = '22023';
  END IF;
  v_count := COALESCE(pg_catalog.cardinality(v_ids), 0);

  IF v_count > 6 THEN
    RAISE EXCEPTION 'fund_shortcut_cap_exceeded'
      USING ERRCODE = '23514',
            DETAIL = 'At most 6 active organization-level funds may be pinned.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.unnest(v_ids) AS u(id)
     WHERE u.id IS NULL
  ) THEN
    RAISE EXCEPTION 'fund_shortcut_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(DISTINCT u.id)::INTEGER
    INTO v_distinct_count
    FROM pg_catalog.unnest(v_ids) AS u(id);

  IF v_distinct_count <> v_count THEN
    RAISE EXCEPTION 'fund_shortcut_duplicate'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('org_fund_pins:' || v_ctx.tenant_id::TEXT, 0)
  );

  PERFORM 1
     FROM public.funds AS f
    WHERE f.tenant_id = v_ctx.tenant_id
      AND (f.shortcut_rank IS NOT NULL OR f.id = ANY (v_ids))
    ORDER BY f.id
      FOR UPDATE;

  SELECT COALESCE(pg_catalog.array_agg(f.id ORDER BY f.shortcut_rank ASC), ARRAY[]::UUID[])
    INTO v_before_ids
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.shortcut_rank IS NOT NULL;

  FOREACH v_id IN ARRAY v_ids LOOP
    SELECT f.id, f.fund_kind, f.is_active, f.is_reserved_fee_cover
      INTO v_target
      FROM public.funds AS f
     WHERE f.tenant_id = v_ctx.tenant_id
       AND f.id = v_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'fund_not_found'
        USING ERRCODE = 'P0002';
    END IF;

    IF v_target.fund_kind IS DISTINCT FROM 'organization'
       OR v_target.is_reserved_fee_cover
       OR v_target.is_active IS NOT TRUE THEN
      RAISE EXCEPTION 'fund_shortcut_ineligible'
        USING ERRCODE = '23514',
              DETAIL = 'Only active organization-level funds may be pinned.';
    END IF;
  END LOOP;

  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  UPDATE public.funds AS f
     SET shortcut_rank = NULL,
         updated_at = v_now
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.shortcut_rank IS NOT NULL
     AND NOT (f.id = ANY (v_ids));

  v_rank := 0;
  FOREACH v_id IN ARRAY v_ids LOOP
    v_rank := v_rank + 1;
    UPDATE public.funds AS f
       SET shortcut_rank = v_rank,
           updated_at = v_now
     WHERE f.tenant_id = v_ctx.tenant_id
       AND f.id = v_id;
  END LOOP;

  v_payload := pg_catalog.jsonb_build_object('fund_ids', v_ids);
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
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
    v_profile_id,
    'contributions.organization_fund.set_shortcuts',
    'fund_shortcuts',
    v_ctx.tenant_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'before', v_before_ids,
      'after', v_ids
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
    'organization_fund_shortcuts_updated',
    'fund_shortcuts',
    v_ctx.tenant_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'before', v_before_ids,
      'after', v_ids
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'shortcut_fund_ids', v_ids,
    'count', v_count
  );
END;
$$;

CREATE FUNCTION tenant_guard.pin_organization_fund(
  p_tenant_id UUID,
  p_fund_id UUID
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
  v_fund RECORD;
  v_before_ids UUID[];
  v_after_ids UUID[];
  v_pinned_count INTEGER;
  v_next_rank SMALLINT;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_payload JSONB;
  v_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');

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

  v_capability_held := 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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

  IF p_fund_id IS NULL THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('org_fund_pins:' || v_ctx.tenant_id::TEXT, 0)
  );

  PERFORM 1
     FROM public.funds AS f
    WHERE f.tenant_id = v_ctx.tenant_id
      AND (f.shortcut_rank IS NOT NULL OR f.id = p_fund_id)
    ORDER BY f.id
      FOR UPDATE;

  SELECT f.id,
         f.tenant_id,
         f.legal_entity_id,
         f.name,
         f.currency,
         f.fund_kind,
         f.public_visibility,
         f.restriction_class,
         f.public_note,
         f.is_active,
         f.is_reserved_fee_cover,
         f.shortcut_rank,
         f.created_at,
         f.updated_at
    INTO v_fund
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_fund.fund_kind IS DISTINCT FROM 'organization'
     OR v_fund.is_reserved_fee_cover
     OR v_fund.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'fund_shortcut_ineligible'
      USING ERRCODE = '23514',
            DETAIL = 'Only active organization-level funds may be pinned.';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(f.id ORDER BY f.shortcut_rank ASC), ARRAY[]::UUID[])
    INTO v_before_ids
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.shortcut_rank IS NOT NULL;

  IF v_fund.shortcut_rank IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'id', v_fund.id,
      'shortcut_rank', v_fund.shortcut_rank,
      'shortcut_fund_ids', v_before_ids,
      'changed', false
    );
  END IF;

  v_pinned_count := COALESCE(pg_catalog.cardinality(v_before_ids), 0);
  IF v_pinned_count >= 6 THEN
    RAISE EXCEPTION 'fund_shortcut_cap_exceeded'
      USING ERRCODE = '23514',
            DETAIL = 'At most 6 active organization-level funds may be pinned.';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();
  v_next_rank := (v_pinned_count + 1)::SMALLINT;

  -- Compact existing ranks if there were any gaps before appending at v_next_rank.
  v_after_ids := pg_catalog.array_append(v_before_ids, p_fund_id);
  FOR v_pinned_count IN 1 .. pg_catalog.cardinality(v_after_ids) LOOP
    UPDATE public.funds AS f
       SET shortcut_rank = v_pinned_count::SMALLINT,
           updated_at = v_now
     WHERE f.tenant_id = v_ctx.tenant_id
       AND f.id = v_after_ids[v_pinned_count];
  END LOOP;

  v_payload := pg_catalog.jsonb_build_object('fund_id', p_fund_id, 'shortcut_rank', v_next_rank);
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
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
    v_profile_id,
    'contributions.organization_fund.pin',
    'fund',
    p_fund_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'before', v_before_ids,
      'after', v_after_ids,
      'shortcut_rank', v_next_rank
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
    'organization_fund_pinned',
    'fund',
    p_fund_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'fund_id', p_fund_id,
      'shortcut_rank', v_next_rank,
      'before', v_before_ids,
      'after', v_after_ids
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'id', v_fund.id,
    'shortcut_rank', v_next_rank,
    'shortcut_fund_ids', v_after_ids,
    'changed', true
  );
END;
$$;

CREATE FUNCTION tenant_guard.close_organization_fund(
  p_tenant_id UUID,
  p_fund_id UUID,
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
  v_reason TEXT;
  v_reason_visible_len INTEGER;
  v_fund RECORD;
  v_pin_removed BOOLEAN;
  v_remaining_ids UUID[];
  v_idx INTEGER;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_before JSONB;
  v_after JSONB;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');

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

  v_capability_held := 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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

  IF p_fund_id IS NULL THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  v_reason := private.normalize_fund_text(p_reason);
  v_reason_visible_len := pg_catalog.char_length(
    pg_catalog.regexp_replace(COALESCE(v_reason, ''), E'[\u200B\u200C\u200D\u2060\uFEFF]', '', 'g')
  );
  IF v_reason IS NULL
     OR v_reason_visible_len < 3
     OR pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'fund_close_reason_required'
      USING ERRCODE = '22023',
            DETAIL = 'A non-blank reason of 3 to 500 characters is required to close a fund.';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('org_fund_pins:' || v_ctx.tenant_id::TEXT, 0)
  );

  PERFORM 1
     FROM public.funds AS f
    WHERE f.tenant_id = v_ctx.tenant_id
      AND (f.shortcut_rank IS NOT NULL OR f.id = p_fund_id)
    ORDER BY f.id
      FOR UPDATE;

  SELECT f.id,
         f.tenant_id,
         f.legal_entity_id,
         f.name,
         f.currency,
         f.fund_kind,
         f.public_visibility,
         f.restriction_class,
         f.public_note,
         f.is_active,
         f.is_reserved_fee_cover,
         f.shortcut_rank,
         f.created_at,
         f.updated_at
    INTO v_fund
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_fund.fund_kind IS DISTINCT FROM 'organization' OR v_fund.is_reserved_fee_cover THEN
    RAISE EXCEPTION 'fund_not_organization'
      USING ERRCODE = '23514';
  END IF;

  IF v_fund.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'fund_already_closed'
      USING ERRCODE = '23514';
  END IF;

  v_pin_removed := v_fund.shortcut_rank IS NOT NULL;
  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  UPDATE public.funds AS f
     SET is_active = false,
         shortcut_rank = NULL,
         updated_at = v_now
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id;

  SELECT COALESCE(pg_catalog.array_agg(f.id ORDER BY f.shortcut_rank ASC), ARRAY[]::UUID[])
    INTO v_remaining_ids
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.shortcut_rank IS NOT NULL;

  IF v_pin_removed AND COALESCE(pg_catalog.cardinality(v_remaining_ids), 0) > 0 THEN
    FOR v_idx IN 1 .. pg_catalog.cardinality(v_remaining_ids) LOOP
      UPDATE public.funds AS f
         SET shortcut_rank = v_idx::SMALLINT,
             updated_at = v_now
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.id = v_remaining_ids[v_idx];
    END LOOP;
  END IF;

  v_before := pg_catalog.jsonb_build_object(
    'is_active', v_fund.is_active,
    'public_visibility', v_fund.public_visibility,
    'shortcut_rank', v_fund.shortcut_rank
  );
  v_after := pg_catalog.jsonb_build_object(
    'is_active', false,
    'public_visibility', v_fund.public_visibility,
    'shortcut_rank', NULL
  );

  v_payload := pg_catalog.jsonb_build_object(
    'fund_id', p_fund_id,
    'reason', v_reason,
    'pin_removed', v_pin_removed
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
    v_profile_id,
    'contributions.organization_fund.close',
    'fund',
    p_fund_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'before', v_before,
      'after', v_after,
      'pin_removed', v_pin_removed,
      'remaining_shortcut_fund_ids', v_remaining_ids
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
    'organization_fund_closed',
    'fund',
    p_fund_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'fund_id', p_fund_id,
      'reason', v_reason,
      'reason_sha256', v_reason_digest,
      'pin_removed', v_pin_removed,
      'previous_shortcut_rank', v_fund.shortcut_rank,
      'remaining_shortcut_fund_ids', v_remaining_ids,
      'before', v_before,
      'after', v_after
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'id', v_fund.id,
    'legal_entity_id', v_fund.legal_entity_id,
    'name', v_fund.name,
    'currency', v_fund.currency,
    'fund_kind', v_fund.fund_kind,
    'public_visibility', v_fund.public_visibility,
    'restriction_class', v_fund.restriction_class,
    'public_note', v_fund.public_note,
    'is_active', false,
    'shortcut_rank', NULL,
    'pin_removed', v_pin_removed,
    'remaining_shortcut_fund_ids', v_remaining_ids,
    'created_at', v_fund.created_at,
    'updated_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.create_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, TEXT),
  tenant_guard.update_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN),
  tenant_guard.set_organization_fund_visibility(UUID, UUID, TEXT, TEXT),
  tenant_guard.set_organization_fund_shortcuts(UUID, UUID[]),
  tenant_guard.pin_organization_fund(UUID, UUID),
  tenant_guard.close_organization_fund(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.create_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, TEXT),
  tenant_guard.update_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN),
  tenant_guard.set_organization_fund_visibility(UUID, UUID, TEXT, TEXT),
  tenant_guard.set_organization_fund_shortcuts(UUID, UUID[]),
  tenant_guard.pin_organization_fund(UUID, UUID),
  tenant_guard.close_organization_fund(UUID, UUID, TEXT)
  TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.create_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.update_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.set_organization_fund_visibility(UUID, UUID, TEXT, TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.set_organization_fund_shortcuts(UUID, UUID[]) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.pin_organization_fund(UUID, UUID) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.close_organization_fund(UUID, UUID, TEXT) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.create_organization_fund(
  p_tenant_id UUID,
  p_legal_entity_id UUID DEFAULT NULL,
  p_name TEXT DEFAULT NULL,
  p_restriction_class TEXT DEFAULT 'unrestricted',
  p_public_visibility TEXT DEFAULT 'hidden',
  p_public_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.create_organization_fund(
    p_tenant_id,
    p_legal_entity_id,
    p_name,
    p_restriction_class,
    p_public_visibility,
    p_public_note
  );
$$;

CREATE FUNCTION public.update_organization_fund(
  p_tenant_id UUID,
  p_fund_id UUID,
  p_name TEXT DEFAULT NULL,
  p_public_note TEXT DEFAULT NULL,
  p_restriction_class TEXT DEFAULT NULL,
  p_clear_public_note BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.update_organization_fund(
    p_tenant_id,
    p_fund_id,
    p_name,
    p_public_note,
    p_restriction_class,
    p_clear_public_note
  );
$$;

CREATE FUNCTION public.set_organization_fund_visibility(
  p_tenant_id UUID,
  p_fund_id UUID,
  p_public_visibility TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_organization_fund_visibility(
    p_tenant_id,
    p_fund_id,
    p_public_visibility,
    p_reason
  );
$$;

CREATE FUNCTION public.set_organization_fund_shortcuts(
  p_tenant_id UUID,
  p_fund_ids UUID[]
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_organization_fund_shortcuts(
    p_tenant_id,
    p_fund_ids
  );
$$;

CREATE FUNCTION public.pin_organization_fund(
  p_tenant_id UUID,
  p_fund_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.pin_organization_fund(
    p_tenant_id,
    p_fund_id
  );
$$;

CREATE FUNCTION public.close_organization_fund(
  p_tenant_id UUID,
  p_fund_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.close_organization_fund(
    p_tenant_id,
    p_fund_id,
    p_reason
  );
$$;

ALTER FUNCTION public.create_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.update_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN) OWNER TO postgres;
ALTER FUNCTION public.set_organization_fund_visibility(UUID, UUID, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.set_organization_fund_shortcuts(UUID, UUID[]) OWNER TO postgres;
ALTER FUNCTION public.pin_organization_fund(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION public.close_organization_fund(UUID, UUID, TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.create_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, TEXT),
  public.update_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN),
  public.set_organization_fund_visibility(UUID, UUID, TEXT, TEXT),
  public.set_organization_fund_shortcuts(UUID, UUID[]),
  public.pin_organization_fund(UUID, UUID),
  public.close_organization_fund(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.create_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, TEXT),
  public.update_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN),
  public.set_organization_fund_visibility(UUID, UUID, TEXT, TEXT),
  public.set_organization_fund_shortcuts(UUID, UUID[]),
  public.pin_organization_fund(UUID, UUID),
  public.close_organization_fund(UUID, UUID, TEXT)
  TO authenticated;

CREATE FUNCTION public.list_public_organization_funds(p_host TEXT)
RETURNS TABLE (id UUID, name TEXT, public_note TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH host AS (
    SELECT d.tenant_id
      FROM public.site_domains AS d
      JOIN public.tenants AS t
        ON t.id = d.tenant_id
       AND t.status = 'active'
      JOIN public.sites AS s
        ON s.tenant_id = d.tenant_id
       AND s.id = d.site_id
       AND s.status = 'active'
     WHERE d.host = CASE
             WHEN pg_catalog.octet_length(p_host) <= 300
             THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
           END
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
  )
  SELECT f.id, f.name, f.public_note
    FROM host
    JOIN public.funds AS f
      ON f.tenant_id = host.tenant_id
     AND f.fund_kind = 'organization'
     AND f.is_active IS TRUE
     AND f.public_visibility = 'listed'
     AND NOT f.is_reserved_fee_cover
   ORDER BY pg_catalog.lower(f.name) ASC, f.id ASC;
$fn$;

COMMENT ON FUNCTION public.list_public_organization_funds(TEXT) IS
  'Host-resolved public projection of active listed organization-level funds (AL-2681 WP8d PR 1, Ruling 4): returns only public-classified safe fields (id, name, public_note) regardless of Stripe binding state.';

ALTER FUNCTION public.list_public_organization_funds(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.list_public_organization_funds(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_public_organization_funds(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.checkout_giving_config(
  p_host TEXT,
  p_targets JSONB,
  p_surface TEXT,
  p_source_site UUID
)
RETURNS TABLE (connected_account_id TEXT, way_back_host TEXT, recipient_name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH host AS (
    SELECT d.tenant_id
      FROM public.site_domains AS d
      JOIN public.tenants AS t
        ON t.id = d.tenant_id
       AND t.status = 'active'
     WHERE d.host = CASE
             WHEN pg_catalog.octet_length(p_host) <= 300
             THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
           END
       AND d.state = 'active'
       AND (
         (p_surface = 'website'
          AND 'website' = ANY (d.surfaces)
          AND EXISTS (
            SELECT 1
              FROM public.sites AS s
             WHERE s.tenant_id = d.tenant_id
               AND s.id = d.site_id
               AND s.status = 'active'
          ))
         OR (p_surface = 'donor_account'
          AND 'donor_account' = ANY (d.surfaces)
          AND EXISTS (
            SELECT 1
              FROM public.donor_portal_hosts AS h
             WHERE h.tenant_id = d.tenant_id
               AND h.primary_domain = d.host
          ))
       )
  ),
  asked AS (
    SELECT e.value
      FROM pg_catalog.jsonb_array_elements(
             CASE
               WHEN pg_catalog.jsonb_typeof(p_targets) = 'array'
                    AND pg_catalog.jsonb_array_length(p_targets) BETWEEN 1 AND 99
               THEN p_targets
               ELSE '[]'::JSONB
             END
           ) AS e(value)
  ),
  resolved AS (
    SELECT f.legal_entity_id AS entity,
           f.missionary_id AS worker,
           CASE WHEN f.missionary_id IS NULL THEN f.name ELSE NULL END AS fund_name
      FROM asked AS a
      JOIN host ON true
      JOIN public.funds AS f
        ON f.tenant_id = host.tenant_id
       AND f.id::TEXT = pg_catalog.lower(a.value ->> 'fund_id')
       AND f.is_active IS TRUE
       AND f.public_visibility <> 'hidden'
       AND NOT f.is_reserved_fee_cover
     WHERE NOT (a.value ? 'missionary_id')
    UNION ALL
    SELECT m.legal_entity_id,
           m.id,
           NULL::TEXT
      FROM asked AS a
      JOIN host ON true
      JOIN public.missionaries AS m
        ON m.tenant_id = host.tenant_id
       AND m.id::TEXT = pg_catalog.lower(a.value ->> 'missionary_id')
     WHERE NOT (a.value ? 'fund_id')
  ),
  entity AS (
    SELECT pg_catalog.min(r.entity::TEXT)::UUID AS id
      FROM resolved AS r
    HAVING pg_catalog.count(*) > 0
       AND pg_catalog.count(*) = (SELECT pg_catalog.count(*) FROM asked)
       AND pg_catalog.count(DISTINCT r.entity) = 1
  ),
  way_back AS (
    SELECT s.primary_domain
      FROM host
      JOIN public.sites AS s
        ON s.tenant_id = host.tenant_id
       AND s.id = p_source_site
       AND s.status = 'active'
      JOIN public.site_domains AS d
        ON d.tenant_id = s.tenant_id
       AND d.site_id = s.id
       AND d.host = s.primary_domain
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
  )
  SELECT b.provider_account_ref,
         (SELECT w.primary_domain FROM way_back AS w LIMIT 1),
         (SELECT CASE
                   WHEN r.worker IS NOT NULL
                   THEN private.worker_published_name(host.tenant_id, r.worker)
                   ELSE r.fund_name
                 END
            FROM resolved AS r
           WHERE (SELECT pg_catalog.count(*) FROM asked) = 1
           LIMIT 1)
    FROM entity
    JOIN host ON true
    JOIN public.payment_account_bindings AS b
      ON b.tenant_id = host.tenant_id
     AND b.legal_entity_id = entity.id
     AND b.livemode = false
     AND b.status = 'active';
$fn$;

ALTER FUNCTION public.checkout_giving_config(TEXT, JSONB, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.checkout_giving_config(TEXT, JSONB, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.checkout_giving_config(TEXT, JSONB, TEXT, UUID) TO anon, authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.begin_line_gift(
  p_tenant_id UUID,
  p_host TEXT,
  p_entry_surface TEXT,
  p_client_key TEXT,
  p_lines JSONB,
  p_fee_cover BIGINT,
  p_payment_method TEXT,
  p_is_anonymous BOOLEAN,
  p_source_code TEXT,
  p_contact JSONB,
  p_actor JSONB,
  p_site_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status TEXT;
  v_host TEXT;
  v_state TEXT;
  v_site UUID;
  v_surfaces TEXT[];
  v_site_status TEXT;
  v_key_digest TEXT;
  v_code TEXT;
  v_email TEXT;
  v_first TEXT;
  v_last TEXT;
  v_address JSONB;
  v_actor_user UUID;
  v_actor_email TEXT;
  v_actor_confirmed BOOLEAN;
  v_request JSONB;
  v_request_digest TEXT;
  v_existing RECORD;
  v_line RECORD;
  v_target TEXT;
  v_line_entity UUID;
  v_reserved BOOLEAN;
  v_active BOOLEAN;
  v_visibility TEXT;
  v_entity UUID;
  v_sum BIGINT;
  v_binding RECORD;
  v_fee_fund UUID;
  v_currency TEXT;
  v_source UUID;
  v_unlisted TEXT;
  v_id UUID;
  v_number INTEGER;
  v_operation UUID;
  v_operation_status TEXT;
  v_operation_unknown BOOLEAN;
  v_replay RECORD;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The intake command runs only at READ COMMITTED.';
  END IF;

  v_status := private.share_lock_tenant(p_tenant_id);
  v_host := CASE
              WHEN pg_catalog.octet_length(p_host) <= 300
              THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
            END;
  v_actor_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_actor ->> 'email')), '');
  v_actor_confirmed := CASE WHEN pg_catalog.jsonb_typeof(p_actor -> 'email_confirmed') = 'boolean'
                            THEN (p_actor ->> 'email_confirmed')::BOOLEAN END;
  v_actor_user := CASE WHEN (p_actor ->> 'user_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       THEN (p_actor ->> 'user_id')::UUID END;

  IF p_entry_surface = 'website' THEN
    SELECT l.state, l.surfaces
      INTO v_state, v_surfaces
      FROM private.share_lock_site_domain(p_tenant_id, v_host) AS l;
    IF FOUND THEN
      SELECT d.site_id
        INTO v_site
        FROM public.site_domains AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.host = v_host;
    END IF;
    IF (v_state = 'active'
        AND 'website' = ANY (v_surfaces)
        AND v_site IS NOT NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'host_not_admitted'
        USING ERRCODE = '42501',
              DETAIL = 'A guest gives only on an active claimed name of a Site.';
    END IF;
    SELECT s.status
      INTO v_site_status
      FROM public.sites AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.id = v_site
       FOR SHARE;
    IF (v_site_status = 'active') IS NOT TRUE THEN
      RAISE EXCEPTION 'host_not_admitted'
        USING ERRCODE = '42501',
              DETAIL = 'A guest gives only on an active Site.';
    END IF;
    IF p_actor IS NOT NULL THEN
      PERFORM 1
         FROM public.donor_portal_hosts AS h
        WHERE h.tenant_id = p_tenant_id
          AND h.primary_domain = v_host
          FOR SHARE;
      IF (FOUND AND 'donor_account' = ANY (v_surfaces)) IS NOT TRUE THEN
        RAISE EXCEPTION 'actor_not_admitted'
          USING ERRCODE = '22023',
                DETAIL = 'A signed-in giver gives in place only where the Site''s name is also the organization''s home domain.';
      END IF;
      IF (v_actor_user IS NOT NULL AND v_actor_confirmed IS NOT NULL) IS NOT TRUE THEN
        RAISE EXCEPTION 'actor_required'
          USING ERRCODE = '22023',
                DETAIL = 'A signed-in gift names the verified signed-in giver.';
      END IF;
    END IF;
    IF p_site_id IS NOT NULL THEN
      RAISE EXCEPTION 'source_site_not_admitted'
        USING ERRCODE = '22023',
              DETAIL = 'A Site''s checkout takes its Site from its name; only a hand-off to the home domain names one.';
    END IF;
  ELSIF p_entry_surface = 'donor_account' THEN
    PERFORM 1
       FROM public.donor_portal_hosts AS h
      WHERE h.tenant_id = p_tenant_id
        AND h.primary_domain = v_host
        FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'host_not_admitted'
        USING ERRCODE = '42501',
              DETAIL = 'A signed-in gift comes only from the organization''s home name.';
    END IF;
    SELECT l.state, l.surfaces
      INTO v_state, v_surfaces
      FROM private.share_lock_site_domain(p_tenant_id, v_host) AS l;
    IF (v_state = 'active' AND 'donor_account' = ANY (v_surfaces)) IS NOT TRUE THEN
      RAISE EXCEPTION 'host_not_admitted'
        USING ERRCODE = '42501',
              DETAIL = 'The home name is not an active claimed name serving the account area.';
    END IF;
    IF (v_actor_user IS NOT NULL AND v_actor_confirmed IS NOT NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'actor_required'
        USING ERRCODE = '22023',
              DETAIL = 'An account-area gift names the verified signed-in giver.';
    END IF;
    v_site := NULL;
    IF p_site_id IS NOT NULL THEN
      SELECT s.id
        INTO v_site
        FROM public.sites AS s
       WHERE s.tenant_id = p_tenant_id
         AND s.id = p_site_id
         AND s.status = 'active'
         FOR SHARE;
    END IF;
  ELSE
    RAISE EXCEPTION 'host_not_admitted'
      USING ERRCODE = '42501',
            DETAIL = 'The entry surface is website or donor_account.';
  END IF;

  IF (v_status = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  IF (p_client_key IS NOT NULL
      AND pg_catalog.char_length(p_client_key) BETWEEN 1 AND 200
      AND p_client_key !~ '[[:cntrl:]]') IS NOT TRUE THEN
    RAISE EXCEPTION 'client_key_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A client key is 1 to 200 characters with no control character.';
  END IF;

  v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex');
  v_code := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_source_code)), '');
  v_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_contact ->> 'email')), '');
  v_first := NULLIF(pg_catalog.btrim(p_contact ->> 'first_name'), '');
  v_last := NULLIF(pg_catalog.btrim(p_contact ->> 'last_name'), '');
  v_address := CASE WHEN pg_catalog.jsonb_typeof(p_contact -> 'address') = 'object'
                    THEN p_contact -> 'address' END;
  v_request := pg_catalog.jsonb_build_object(
    'host', v_host,
    'entry_surface', p_entry_surface,
    'lines', p_lines,
    'fee_cover', p_fee_cover,
    'payment_method', p_payment_method,
    'is_anonymous', p_is_anonymous,
    'source_code', v_code,
    'contact', pg_catalog.jsonb_build_object(
      'email', v_email, 'first_name', v_first, 'last_name', v_last, 'address', v_address
    ),
    'actor', pg_catalog.jsonb_build_object(
      'user_id', v_actor_user, 'email', v_actor_email, 'email_confirmed', v_actor_confirmed
    ),
    'source_site', p_site_id
  );
  v_request_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_request::TEXT, 'UTF8')), 'hex');

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('begin_line_gift:' || p_tenant_id::TEXT || ':' || v_key_digest, 0)
  );

  SELECT r.request_digest, r.donation_id
    INTO v_existing
    FROM public.donation_intake_requests AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.key_digest = v_key_digest;

  IF NOT FOUND THEN
    IF (p_payment_method = 'card') IS NOT TRUE THEN
      RAISE EXCEPTION 'payment_method_refused'
        USING ERRCODE = '22023',
              DETAIL = 'A gift is paid by card.';
    END IF;

    IF p_is_anonymous IS NULL THEN
      RAISE EXCEPTION 'anonymity_required'
        USING ERRCODE = '22023',
              DETAIL = 'The giver chooses whether the gift is anonymous.';
    END IF;

    IF (pg_catalog.jsonb_typeof(p_contact) = 'object'
        AND v_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
        AND pg_catalog.char_length(v_email) <= 254
        AND pg_catalog.char_length(COALESCE(v_first, '')) <= 200
        AND pg_catalog.char_length(COALESCE(v_last, '')) <= 200) IS NOT TRUE THEN
      RAISE EXCEPTION 'contact_required'
        USING ERRCODE = '22023',
              DETAIL = 'A gift names an address to write to.';
    END IF;

    IF (pg_catalog.jsonb_typeof(p_lines) = 'array'
        AND pg_catalog.jsonb_array_length(p_lines) BETWEEN 1 AND 99
        AND p_fee_cover IS NOT NULL
        AND p_fee_cover >= 0
        AND p_fee_cover <= 1000000000000) IS NOT TRUE THEN
      RAISE EXCEPTION 'lines_invalid'
        USING ERRCODE = '22023',
              DETAIL = 'A gift has 1 to 99 donor lines and a fee cover of zero or more cents.';
    END IF;

    PERFORM 1
       FROM public.funds AS f
      WHERE f.tenant_id = p_tenant_id
        AND f.id IN (
          SELECT (l.value ->> 'fund_id')::UUID
            FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
           WHERE pg_catalog.jsonb_typeof(l.value) = 'object'
             AND l.value ? 'fund_id'
             AND NOT (l.value ? 'missionary_id')
             AND (l.value ->> 'fund_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        )
      ORDER BY f.id
        FOR KEY SHARE;

    v_sum := 0;
    v_entity := NULL;
    FOR v_line IN
      SELECT l.value, l.ordinality
        FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ordinality)
    LOOP
      IF (pg_catalog.jsonb_typeof(v_line.value) = 'object'
          AND pg_catalog.jsonb_typeof(v_line.value -> 'amount') = 'number'
          AND (v_line.value ->> 'amount') ~ '^[1-9][0-9]{0,11}$'
          AND ((v_line.value ? 'fund_id') <> (v_line.value ? 'missionary_id'))
          AND (SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_object_keys(v_line.value)) = 2
          AND COALESCE(v_line.value ->> 'fund_id', v_line.value ->> 'missionary_id')
                ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'lines_invalid'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names one fund or worker and a whole number of cents above zero.', v_line.ordinality);
      END IF;

      v_target := COALESCE(v_line.value ->> 'fund_id', v_line.value ->> 'missionary_id');
      v_line_entity := NULL;
      v_reserved := false;
      v_active := true;
      v_visibility := NULL;
      IF v_line.value ? 'fund_id' THEN
        SELECT f.legal_entity_id, f.is_reserved_fee_cover, f.is_active, f.public_visibility
          INTO v_line_entity, v_reserved, v_active, v_visibility
          FROM public.funds AS f
         WHERE f.tenant_id = p_tenant_id
           AND f.id = v_target::UUID;
      ELSE
        SELECT m.legal_entity_id
          INTO v_line_entity
          FROM public.missionaries AS m
         WHERE m.tenant_id = p_tenant_id
           AND m.id = v_target::UUID;
      END IF;

      IF v_line_entity IS NULL THEN
        RAISE EXCEPTION 'target_not_found'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names no active fund or worker of the organization.', v_line.ordinality);
      END IF;
      IF v_reserved THEN
        RAISE EXCEPTION 'reserved_fund_line'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names the reserved fee-cover fund.', v_line.ordinality);
      END IF;
      IF v_active IS NOT TRUE OR (v_line.value ? 'fund_id' AND v_visibility = 'hidden') THEN
        RAISE EXCEPTION 'target_not_found'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names no active fund or worker of the organization.', v_line.ordinality);
      END IF;
      IF v_entity IS NULL THEN
        v_entity := v_line_entity;
      ELSIF v_entity <> v_line_entity THEN
        RAISE EXCEPTION 'lines_span_entities'
          USING ERRCODE = '22023',
                DETAIL = 'A gift''s lines name targets of one legal entity.';
      END IF;
      v_sum := v_sum + (v_line.value ->> 'amount')::BIGINT;
    END LOOP;

    IF p_fee_cover * 100 > v_sum * 5 + 10000 THEN
      RAISE EXCEPTION 'fee_cover_out_of_range'
        USING ERRCODE = '22023',
              DETAIL = 'A fee cover is at most five percent of the donor''s lines plus 100 cents.';
    END IF;

    SELECT b.id, b.provider_account_ref, b.livemode, b.status
      INTO v_binding
      FROM public.payment_account_bindings AS b
     WHERE b.tenant_id = p_tenant_id
       AND b.legal_entity_id = v_entity
       AND b.livemode = false
       AND b.status IN ('pending', 'active', 'restricted')
       FOR SHARE;

    IF NOT FOUND OR (v_binding.status = 'active') IS NOT TRUE THEN
      RAISE EXCEPTION 'binding_unavailable'
        USING ERRCODE = '55000',
              DETAIL = 'The legal entity has no active test-mode payment account binding.';
    END IF;

    IF p_fee_cover > 0 THEN
      SELECT f.id
        INTO v_fee_fund
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.legal_entity_id = v_entity
         AND f.is_reserved_fee_cover;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'fee_fund_missing'
          USING ERRCODE = '55000',
                DETAIL = 'The legal entity has no reserved fee-cover fund.';
      END IF;
    END IF;

    SELECT e.currency
      INTO v_currency
      FROM public.legal_entities AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.id = v_entity;

    IF v_currency = 'usd' AND (v_sum + p_fee_cover NOT BETWEEN 50 AND 99999999) THEN
      RAISE EXCEPTION 'amount_out_of_range'
        USING ERRCODE = '22023',
              DETAIL = 'A gift in US dollars is between 50 and 99,999,999 cents, fee cover included.';
    END IF;

    IF v_code ~ '^[a-z0-9][a-z0-9_-]{0,63}$' THEN
      SELECT c.id
        INTO v_source
        FROM public.giving_source_codes AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.code = v_code
         AND c.is_active;
      IF NOT FOUND THEN
        v_unlisted := v_code;
      END IF;
    END IF;

    v_id := pg_catalog.gen_random_uuid();

    INSERT INTO public.donation_intake_requests (tenant_id, key_digest, request_digest, donation_id)
    VALUES (p_tenant_id, v_key_digest, v_request_digest, v_id)
    ON CONFLICT (tenant_id, key_digest) DO NOTHING;

    IF FOUND THEN
      INSERT INTO public.donations (
        id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode,
        amount, currency, payment_method, is_anonymous, site_id, entry_surface, source_code_id,
        unlisted_source_code
      )
      VALUES (
        v_id, p_tenant_id, v_entity, v_binding.id, v_binding.provider_account_ref, false,
        v_sum + p_fee_cover, v_currency, p_payment_method, p_is_anonymous, v_site, p_entry_surface,
        v_source, v_unlisted
      );

      v_number := 0;
      FOR v_line IN
        SELECT l.value
          FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ordinality)
         ORDER BY l.ordinality
      LOOP
        v_number := v_number + 1;
        INSERT INTO public.donation_intake_lines (
          tenant_id, donation_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount
        )
        VALUES (
          p_tenant_id, v_id, v_entity, v_number,
          (v_line.value ->> 'fund_id')::UUID, (v_line.value ->> 'missionary_id')::UUID,
          false, (v_line.value ->> 'amount')::BIGINT
        );
      END LOOP;

      IF p_fee_cover > 0 THEN
        INSERT INTO public.donation_intake_lines (
          tenant_id, donation_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount
        )
        VALUES (p_tenant_id, v_id, v_entity, v_number + 1, v_fee_fund, NULL, true, p_fee_cover);
      END IF;

      INSERT INTO public.donation_intake_contacts (
        tenant_id, donation_id, legal_entity_id, email, first_name, last_name, address,
        actor_user_id, actor_email, actor_email_confirmed
      )
      VALUES (
        p_tenant_id, v_id, v_entity, v_email, v_first, v_last, v_address,
        v_actor_user, v_actor_email, v_actor_confirmed
      );

      v_operation := tenant_guard.money_enqueue_payment_request(v_id);

      INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
      VALUES (
        p_tenant_id,
        v_actor_user,
        'gift_intake_begun',
        'donation',
        v_id::TEXT,
        pg_catalog.jsonb_build_object(
          'entry_surface', p_entry_surface,
          'site_id', v_site,
          'lines', pg_catalog.jsonb_array_length(p_lines),
          'fee_cover', p_fee_cover,
          'request_digest', v_request_digest,
          'operation_id', v_operation
        )
      );

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'created',
        'donation_id', v_id,
        'operation_id', v_operation,
        'tenant_id', tenant_guard.current_tenant_id(),
        'amount', v_sum + p_fee_cover,
        'currency', v_currency,
        'provider_account', v_binding.provider_account_ref,
        'payment_intent', NULL,
        'gift_state', 'open'
      );
    END IF;

    SELECT r.request_digest, r.donation_id
      INTO v_existing
      FROM public.donation_intake_requests AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.key_digest = v_key_digest;
  END IF;

  IF (v_existing.request_digest = v_request_digest) IS NOT TRUE THEN
    RAISE EXCEPTION 'idempotency_key_reused'
      USING ERRCODE = '23505',
            DETAIL = 'This key began another gift; a new gift needs a new key.';
  END IF;

  SELECT d.id, d.amount, d.currency, d.provider_account_ref, d.stripe_payment_intent_id, d.status
    INTO v_replay
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = v_existing.donation_id;

  SELECT o.id, o.status, o.outcome_unknown
    INTO v_operation, v_operation_status, v_operation_unknown
    FROM public.donation_saga_outbox AS o
   WHERE o.tenant_id = p_tenant_id
     AND o.donation_id = v_existing.donation_id
     AND o.request_kind = 'create_payment';

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'replayed',
    'donation_id', v_replay.id,
    'operation_id', v_operation,
    'tenant_id', tenant_guard.current_tenant_id(),
    'amount', v_replay.amount,
    'currency', v_replay.currency,
    'provider_account', v_replay.provider_account_ref,
    'payment_intent', v_replay.stripe_payment_intent_id,
    'gift_state', CASE
                    WHEN v_replay.status = 'completed'
                      OR EXISTS (
                           SELECT 1
                             FROM public.payment_observations AS p
                            WHERE p.tenant_id = p_tenant_id
                              AND p.donation_id = v_replay.id
                              AND p.effect_kind = 'succeeded'
                         )
                      OR EXISTS (
                           SELECT 1
                             FROM public.payment_event_cases AS c
                            WHERE c.tenant_id = p_tenant_id
                              AND c.donation_id = v_replay.id
                              AND c.kind IN ('paid_after_abandon', 'paid_while_parked')
                         )
                    THEN 'paid'
                    WHEN EXISTS (
                           SELECT 1
                             FROM public.payment_observations AS p
                            WHERE p.tenant_id = p_tenant_id
                              AND p.donation_id = v_replay.id
                              AND p.effect_kind = 'canceled'
                         )
                      OR EXISTS (
                           SELECT 1
                             FROM public.donation_saga_outbox AS c
                            WHERE c.tenant_id = p_tenant_id
                              AND c.donation_id = v_replay.id
                              AND c.request_kind = 'cancel_payment'
                              AND c.status = 'linked'
                         )
                      OR (v_replay.stripe_payment_intent_id IS NULL
                          AND v_operation_status IN ('refused', 'abandoned'))
                      OR (v_replay.stripe_payment_intent_id IS NULL
                          AND v_operation_status = 'dead_letter'
                          AND v_operation_unknown IS FALSE)
                    THEN 'closed'
                    WHEN v_replay.status = 'abandoned'
                      OR v_operation_status IN ('refused', 'dead_letter', 'abandoned')
                    THEN 'unconfirmed'
                    ELSE 'open'
                  END
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.review_staged_gift_allocations(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_allocations JSONB,
  p_expected_updated_at TIMESTAMPTZ,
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
  v_reason TEXT;
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_fee RECORD;
  v_has_fee BOOLEAN;
  v_item RECORD;
  v_fund_id UUID;
  v_missionary_id UUID;
  v_lock_fund_ids UUID[];
  v_lock_missionary_ids UUID[];
  v_amount BIGINT;
  v_memo TEXT;
  v_line_number INTEGER;
  v_is_fee BOOLEAN;
  v_fund_active BOOLEAN;
  v_fund_visibility TEXT;
  v_target_ok BOOLEAN;
  v_rows JSONB;
  v_total_sum BIGINT;
  v_donor_count INTEGER;
  v_fee_elements INTEGER;
  v_taken INTEGER[];
  v_next INTEGER;
  v_plan JSONB;
  v_plan_item RECORD;
  v_assigned_line INTEGER;
  v_alloc_status TEXT;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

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

  v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_review_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_expected_updated_at IS NULL
     OR p_allocations IS NULL
     OR pg_catalog.jsonb_typeof(p_allocations) <> 'array'
     OR pg_catalog.jsonb_array_length(p_allocations) = 0 THEN
    RAISE EXCEPTION 'staged_gift_review_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT g.id, g.donation_id, g.legal_entity_id, g.amount, g.status, g.updated_at
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;
  v_gift_found := FOUND;

  IF NOT v_gift_found THEN
    IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND pg.staged_gift_id = p_staged_gift_id
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status NOT IN ('received', 'needs_review') THEN
    RAISE EXCEPTION 'staged_gift_not_reviewable'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  SELECT a.line_number, a.fund_id, a.amount
    INTO v_fee
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id
     AND a.is_fee_cover;
  v_has_fee := FOUND;

  v_rows := '[]'::JSONB;
  v_total_sum := 0;
  v_donor_count := 0;
  v_fee_elements := 0;
  v_taken := ARRAY[]::INTEGER[];

  IF v_has_fee THEN
    v_taken := pg_catalog.array_append(v_taken, v_fee.line_number);
  END IF;

  v_lock_fund_ids := ARRAY[]::UUID[];
  v_lock_missionary_ids := ARRAY[]::UUID[];

  FOR v_item IN
    SELECT e.ordinality AS position, e.value AS element
      FROM pg_catalog.jsonb_array_elements(p_allocations) WITH ORDINALITY AS e(value, ordinality)
     ORDER BY e.ordinality
  LOOP
    IF pg_catalog.jsonb_typeof(v_item.element) <> 'object' THEN
      RAISE EXCEPTION 'staged_gift_allocation_invalid'
        USING ERRCODE = '22023';
    END IF;

    v_fund_id := NULLIF(v_item.element ->> 'fund_id', '')::UUID;
    v_missionary_id := NULLIF(v_item.element ->> 'missionary_id', '')::UUID;

    IF v_fund_id IS NOT NULL THEN
      v_lock_fund_ids := pg_catalog.array_append(v_lock_fund_ids, v_fund_id);
    END IF;
    IF v_missionary_id IS NOT NULL THEN
      v_lock_missionary_ids := pg_catalog.array_append(v_lock_missionary_ids, v_missionary_id);
    END IF;
  END LOOP;

  IF COALESCE(pg_catalog.cardinality(v_lock_fund_ids), 0) > 0 THEN
    PERFORM 1
       FROM public.funds AS f
      WHERE f.tenant_id = v_ctx.tenant_id
        AND f.id = ANY (v_lock_fund_ids)
      ORDER BY f.id
        FOR KEY SHARE;
  END IF;

  IF COALESCE(pg_catalog.cardinality(v_lock_missionary_ids), 0) > 0 THEN
    PERFORM 1
       FROM public.missionaries AS m
      WHERE m.tenant_id = v_ctx.tenant_id
        AND m.id = ANY (v_lock_missionary_ids)
      ORDER BY m.id
        FOR KEY SHARE;
  END IF;

  FOR v_item IN
    SELECT e.ordinality AS position, e.value AS element
      FROM pg_catalog.jsonb_array_elements(p_allocations) WITH ORDINALITY AS e(value, ordinality)
     ORDER BY e.ordinality
  LOOP
    IF pg_catalog.jsonb_typeof(v_item.element) <> 'object' THEN
      RAISE EXCEPTION 'staged_gift_allocation_invalid'
        USING ERRCODE = '22023';
    END IF;

    v_fund_id := NULLIF(v_item.element ->> 'fund_id', '')::UUID;
    v_missionary_id := NULLIF(v_item.element ->> 'missionary_id', '')::UUID;
    v_amount := (v_item.element ->> 'amount')::BIGINT;
    v_memo := v_item.element ->> 'memo';
    v_line_number := (v_item.element ->> 'line_number')::INTEGER;

    IF ((v_fund_id IS NOT NULL)::INTEGER + (v_missionary_id IS NOT NULL)::INTEGER) <> 1
       OR v_amount IS NULL
       OR v_amount <= 0 THEN
      RAISE EXCEPTION 'staged_gift_allocation_invalid'
        USING ERRCODE = '22023';
    END IF;

    IF v_line_number IS NOT NULL AND (v_line_number < 1 OR v_line_number > 100) THEN
      RAISE EXCEPTION 'staged_gift_allocation_line_number_invalid'
        USING ERRCODE = '22023';
    END IF;

    v_is_fee := false;
    v_fund_active := true;
    v_fund_visibility := NULL;
    IF v_fund_id IS NOT NULL THEN
      SELECT f.is_reserved_fee_cover, f.is_active, f.public_visibility
        INTO v_is_fee, v_fund_active, v_fund_visibility
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.id = v_fund_id
         AND f.legal_entity_id = v_gift.legal_entity_id;
      v_target_ok := FOUND;
    ELSE
      SELECT true
        INTO v_target_ok
        FROM public.missionaries AS m
       WHERE m.tenant_id = v_ctx.tenant_id
         AND m.id = v_missionary_id
         AND m.legal_entity_id = v_gift.legal_entity_id;
      v_target_ok := FOUND;
    END IF;

    IF v_target_ok IS NOT TRUE THEN
      RAISE EXCEPTION 'staged_gift_allocation_target_invalid'
        USING ERRCODE = '23514';
    END IF;

    IF v_fund_id IS NOT NULL
       AND NOT v_is_fee
       AND (v_fund_active IS NOT TRUE OR v_fund_visibility = 'hidden')
       AND NOT EXISTS (
         SELECT 1
           FROM public.donation_intake_lines AS dil
          WHERE dil.tenant_id = v_ctx.tenant_id
            AND dil.donation_id = v_gift.donation_id
            AND dil.fund_id = v_fund_id
            AND NOT dil.is_fee_cover
       ) THEN
      RAISE EXCEPTION 'staged_gift_allocation_fund_unavailable'
        USING ERRCODE = '23514',
              DETAIL = 'A closed or hidden fund cannot be chosen as a new allocation destination.';
    END IF;

    IF v_is_fee THEN
      v_fee_elements := v_fee_elements + 1;
      IF NOT v_has_fee
         OR v_fund_id IS DISTINCT FROM v_fee.fund_id
         OR v_amount IS DISTINCT FROM v_fee.amount
         OR v_missionary_id IS NOT NULL
         OR (v_line_number IS NOT NULL AND v_line_number IS DISTINCT FROM v_fee.line_number) THEN
        RAISE EXCEPTION 'staged_gift_fee_line_fixed'
          USING ERRCODE = '23514';
      END IF;
    ELSE
      v_donor_count := v_donor_count + 1;
      IF v_line_number IS NOT NULL THEN
        IF v_line_number = ANY (v_taken) THEN
          RAISE EXCEPTION 'staged_gift_fee_line_fixed'
            USING ERRCODE = '23514';
        END IF;
        v_taken := pg_catalog.array_append(v_taken, v_line_number);
      END IF;
    END IF;

    v_total_sum := v_total_sum + v_amount;
    v_rows := v_rows || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'position', v_item.position,
        'fund_id', v_fund_id,
        'missionary_id', v_missionary_id,
        'amount', v_amount,
        'memo', v_memo,
        'line_number', v_line_number,
        'fee', v_is_fee
      )
    );
  END LOOP;

  IF (v_has_fee AND v_fee_elements <> 1)
     OR (NOT v_has_fee AND v_fee_elements <> 0) THEN
    RAISE EXCEPTION 'staged_gift_fee_line_fixed'
      USING ERRCODE = '23514';
  END IF;

  IF v_donor_count < 1 OR v_total_sum <> v_gift.amount THEN
    RAISE EXCEPTION 'staged_gift_allocations_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  -- Closed or hidden funds may be kept or restored up to what the donor gave
  -- them at intake (by amount and line count), never above what the donor gave it.
  IF EXISTS (
    SELECT 1
      FROM (
        SELECT (r.value ->> 'fund_id')::UUID AS fund_id,
               pg_catalog.sum((r.value ->> 'amount')::BIGINT) AS req_amount,
               pg_catalog.count(*)::BIGINT AS req_lines
          FROM pg_catalog.jsonb_array_elements(v_rows) AS r(value)
         WHERE (r.value ->> 'fee')::BOOLEAN IS NOT TRUE
           AND r.value ->> 'fund_id' IS NOT NULL
         GROUP BY (r.value ->> 'fund_id')::UUID
      ) AS req
      JOIN public.funds AS f
        ON f.tenant_id = v_ctx.tenant_id
       AND f.id = req.fund_id
      LEFT JOIN (
        SELECT dil.fund_id,
               pg_catalog.sum(dil.amount)::BIGINT AS intake_amount,
               pg_catalog.count(*)::BIGINT AS intake_lines
          FROM public.donation_intake_lines AS dil
         WHERE dil.tenant_id = v_ctx.tenant_id
           AND dil.donation_id = v_gift.donation_id
           AND NOT dil.is_fee_cover
           AND dil.fund_id IS NOT NULL
         GROUP BY dil.fund_id
      ) AS intake
        ON intake.fund_id = req.fund_id
     WHERE (f.is_active IS NOT TRUE OR f.public_visibility = 'hidden')
       AND (
         req.req_amount > COALESCE(intake.intake_amount, 0)
         OR req.req_lines > COALESCE(intake.intake_lines, 0)
       )
  ) THEN
    RAISE EXCEPTION 'staged_gift_allocation_fund_unavailable'
      USING ERRCODE = '23514',
            DETAIL = 'A closed or hidden fund cannot receive an amount or line count above what the donor gave it.';
  END IF;

  SELECT COALESCE(pg_catalog.max(n), 0)
    INTO v_next
    FROM (
      SELECT a.line_number AS n
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.staged_gift_id = p_staged_gift_id
      UNION ALL
      SELECT (r.value ->> 'line_number')::INTEGER AS n
        FROM pg_catalog.jsonb_array_elements(v_rows) AS r(value)
    ) AS nums;

  v_plan := '[]'::JSONB;

  FOR v_plan_item IN
    SELECT (r.value ->> 'fund_id')::UUID AS fund_id,
           (r.value ->> 'missionary_id')::UUID AS missionary_id,
           (r.value ->> 'amount')::BIGINT AS amount,
           r.value ->> 'memo' AS memo,
           (r.value ->> 'line_number')::INTEGER AS line_number,
           (r.value ->> 'fee')::BOOLEAN AS fee
      FROM pg_catalog.jsonb_array_elements(v_rows) AS r(value)
     ORDER BY (r.value ->> 'position')::BIGINT
  LOOP
    IF v_plan_item.fee THEN
      v_assigned_line := v_fee.line_number;
    ELSIF v_plan_item.line_number IS NOT NULL THEN
      v_assigned_line := v_plan_item.line_number;
    ELSE
      SELECT a.line_number
        INTO v_assigned_line
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.staged_gift_id = p_staged_gift_id
         AND NOT a.is_fee_cover
         AND a.fund_id IS NOT DISTINCT FROM v_plan_item.fund_id
         AND a.missionary_id IS NOT DISTINCT FROM v_plan_item.missionary_id
         AND (a.line_number = ANY (v_taken)) IS NOT TRUE
       ORDER BY a.line_number
       LIMIT 1;
      IF NOT FOUND THEN
        v_next := v_next + 1;
        IF v_next > 100 THEN
          RAISE EXCEPTION 'staged_gift_allocation_line_number_invalid'
            USING ERRCODE = '22023';
        END IF;
        v_assigned_line := v_next;
      END IF;
      v_taken := pg_catalog.array_append(v_taken, v_assigned_line);
    END IF;

    v_plan := v_plan || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'line_number', v_assigned_line,
        'fund_id', v_plan_item.fund_id,
        'missionary_id', v_plan_item.missionary_id,
        'amount', v_plan_item.amount,
        'memo', v_plan_item.memo,
        'is_fee_cover', v_plan_item.fee
      )
    );
  END LOOP;

  DELETE FROM public.staged_gift_allocations
   WHERE tenant_id = v_ctx.tenant_id
     AND staged_gift_id = p_staged_gift_id;

  INSERT INTO public.staged_gift_allocations (
    tenant_id,
    staged_gift_id,
    legal_entity_id,
    line_number,
    fund_id,
    missionary_id,
    is_fee_cover,
    amount,
    memo
  )
  SELECT v_ctx.tenant_id,
         p_staged_gift_id,
         v_gift.legal_entity_id,
         plan.line_number,
         plan.fund_id,
         plan.missionary_id,
         plan.is_fee_cover,
         plan.amount,
         plan.memo
    FROM pg_catalog.jsonb_to_recordset(v_plan) AS plan(
           line_number INTEGER,
           fund_id UUID,
           missionary_id UUID,
           amount BIGINT,
           memo TEXT,
           is_fee_cover BOOLEAN
         )
   ORDER BY plan.line_number;

  v_alloc_status := CASE WHEN v_donor_count > 1 THEN 'split' ELSE 'corrected' END;
  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  UPDATE public.staged_gifts AS g
     SET allocation_status = v_alloc_status,
         reviewed_at = v_now,
         reviewed_by_profile_id = v_profile_id,
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
    'plan', v_plan,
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
    v_profile_id,
    'contributions.staged_gift.review_allocations',
    'staged_gift',
    p_staged_gift_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'staged_gift_id', p_staged_gift_id,
      'allocation_status', v_alloc_status,
      'line_count', pg_catalog.jsonb_array_length(v_plan)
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
    'staged_gift_allocations_reviewed',
    'staged_gift',
    p_staged_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'allocation_status', v_alloc_status,
      'line_count', pg_catalog.jsonb_array_length(v_plan),
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'allocation_status', v_alloc_status,
    'line_count', pg_catalog.jsonb_array_length(v_plan),
    'updated_at', v_now
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.approve_and_post_staged_gift(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_idempotency_key UUID,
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
  v_reason TEXT;
  v_key TEXT;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
  v_donation_id UUID;
  v_donation RECORD;
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_log RECORD;
  v_entity RECORD;
  v_donor RECORD;
  v_alloc RECORD;
  v_fund_name TEXT;
  v_fund_kind TEXT;
  v_fund_restriction_class TEXT;
  v_label TEXT;
  v_line_obj JSONB;
  v_line_count BIGINT;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_lines_snapshot JSONB;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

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

  v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_approve_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_expected_updated_at IS NULL
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'staged_gift_approve_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_key := p_idempotency_key::TEXT;
  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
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

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT d.id,
         d.status,
         d.amount,
         d.currency,
         d.legal_entity_id,
         d.payment_account_binding_id,
         d.provider_account_ref,
         d.livemode,
         d.stripe_payment_intent_id,
         d.is_anonymous,
         d.gift_date,
         d.created_at,
         d.refund_amount,
         d.site_id,
         d.entry_surface,
         d.source_code_id
    INTO v_donation
    FROM public.donations AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_donation_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT g.id,
         g.donation_id,
         g.donor_id,
         g.legal_entity_id,
         g.amount,
         g.currency,
         g.status,
         g.updated_at
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;
  v_gift_found := FOUND;

  IF NOT v_gift_found THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT l.id, l.action, l.actor_user_id, l.resource_id, l.command_payload, l.result_summary
    INTO v_log
    FROM public.crm_command_logs AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.idempotency_key = v_key;

  IF FOUND THEN
    IF v_log.action IS DISTINCT FROM 'contributions.staged_gift.approve_and_post'
       OR v_log.actor_user_id IS DISTINCT FROM v_ctx.actor_id
       OR v_log.resource_id IS DISTINCT FROM p_staged_gift_id::TEXT
       OR v_log.command_payload IS DISTINCT FROM pg_catalog.jsonb_build_object('sha256', v_digest) THEN
      RAISE EXCEPTION 'approve_idempotency_key_conflict'
        USING ERRCODE = '23505';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id,
      'posted_gift_id', (v_log.result_summary ->> 'posted_gift_id')::UUID,
      'receipt_eligibility', v_log.result_summary ->> 'receipt_eligibility',
      'receipt_fact_id', NULLIF(v_log.result_summary ->> 'receipt_fact_id', '')::UUID,
      'receipt_number', NULLIF(v_log.result_summary ->> 'receipt_number', '')::BIGINT,
      'duplicate', true
    );
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status IN ('refunded', 'voided', 'failed')
     OR v_donation.status = 'refunded'
     OR COALESCE(v_donation.refund_amount, 0) > 0 THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF v_donation.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'staged_gift_unpaid'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  IF v_gift.donor_id IS NULL THEN
    RAISE EXCEPTION 'staged_gift_donor_required'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.staged_gift_holds AS h
     WHERE h.tenant_id = v_ctx.tenant_id
       AND h.staged_gift_id = p_staged_gift_id
       AND h.resolved_at IS NULL
  ) THEN
    RAISE EXCEPTION 'staged_gift_held'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND (
         r.state = 'claimed'
         OR (
           r.state = 'finalized'
           AND COALESCE(r.provider_outcome ->> 'status', '') IN ('pending', 'requires_action')
         )
       )
  ) THEN
    RAISE EXCEPTION 'staged_gift_refund_reserved'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND r.state = 'finalized'
       AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
  ) THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF (
    v_donation.stripe_payment_intent_id IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.processing_status NOT IN ('processed', 'ignored')
         AND e.provider_account_id = v_donation.provider_account_ref
         AND e.livemode = v_donation.livemode
         AND (
           e.event_type LIKE 'charge.refund%'
           OR e.event_type LIKE 'refund.%'
           OR e.event_type LIKE 'charge.dispute.%'
         )
         AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = v_donation.stripe_payment_intent_id
    )
  ) OR EXISTS (
    SELECT 1
      FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t
        ON t.id = l.task_id
       AND t.tenant_id = v_ctx.tenant_id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.record_type = 'donation'
       AND l.record_id = v_donation.id::TEXT
       AND t.issue_type = 'payment_event_deferred'
       AND t.status NOT IN ('resolved', 'closed', 'completed')
  ) THEN
    RAISE EXCEPTION 'staged_gift_deferred_event'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*),
         COALESCE(pg_catalog.sum(a.amount), 0),
         COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
    INTO v_line_count, v_line_total, v_fee_total
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id;

  IF v_line_count < 1 OR v_line_total <> v_gift.amount THEN
    RAISE EXCEPTION 'staged_gift_allocations_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  SELECT le.legal_name, le.country_code, le.tax_id
    INTO v_entity
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = v_gift.legal_entity_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT dn.name, dn.address
    INTO v_donor
    FROM public.donors AS dn
   WHERE dn.tenant_id = v_ctx.tenant_id
     AND dn.id = v_gift.donor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'donor_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_entity.country_code IS DISTINCT FROM 'US' THEN
    v_eligibility := 'issuer_not_supported';
    v_ineligibility := 'issuer_not_supported';
  ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
    v_eligibility := 'issuer_tax_id_missing';
    v_ineligibility := 'issuer_tax_id_missing';
  ELSIF v_donor.name IS NULL OR pg_catalog.btrim(v_donor.name) = '' THEN
    v_eligibility := 'donor_legal_name_missing';
    v_ineligibility := 'donor_legal_name_missing';
  ELSE
    v_eligibility := 'eligible';
    v_ineligibility := NULL;
  END IF;

  v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);
  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  INSERT INTO public.posted_gifts (
    tenant_id,
    donation_id,
    staged_gift_id,
    source_occurrence_key,
    posting_kind,
    donor_id,
    legal_entity_id,
    payment_account_binding_id,
    is_anonymous,
    amount,
    fee_cover_amount_cents,
    currency,
    gift_date,
    site_id,
    entry_surface,
    source_code_id,
    recorded_outside_asym,
    import_batch_id,
    receipt_eligibility,
    receipt_ineligibility_reason,
    posted_by_mode,
    posted_by_user_id,
    posted_by_assignment_id,
    auto_posting_policy_version,
    posted_at
  )
  VALUES (
    v_ctx.tenant_id,
    v_donation.id,
    p_staged_gift_id,
    'donation:' || v_donation.id::TEXT,
    'online_intake',
    v_gift.donor_id,
    v_gift.legal_entity_id,
    v_donation.payment_account_binding_id,
    COALESCE(v_donation.is_anonymous, false),
    v_gift.amount,
    v_fee_total,
    v_gift.currency,
    v_gift_date,
    v_donation.site_id,
    v_donation.entry_surface,
    v_donation.source_code_id,
    false,
    NULL,
    v_eligibility,
    v_ineligibility,
    'human',
    v_ctx.actor_id,
    v_ctx.assignment_id,
    NULL,
    v_now
  )
  RETURNING id INTO v_posted_gift_id;

  INSERT INTO public.posted_gift_lines (
    tenant_id,
    posted_gift_id,
    legal_entity_id,
    currency,
    line_number,
    fund_id,
    missionary_id,
    is_fee_cover,
    amount
  )
  SELECT v_ctx.tenant_id,
         v_posted_gift_id,
         v_gift.legal_entity_id,
         v_gift.currency,
         a.line_number,
         a.fund_id,
         a.missionary_id,
         a.is_fee_cover,
         a.amount
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id
   ORDER BY a.line_number;

  v_receipt_fact_id := NULL;
  v_receipt_number := NULL;

  IF v_eligibility = 'eligible' THEN
    v_lines_snapshot := '[]'::JSONB;
    FOR v_alloc IN
      SELECT a.line_number, a.fund_id, a.missionary_id, a.is_fee_cover, a.amount
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.staged_gift_id = p_staged_gift_id
       ORDER BY a.line_number
    LOOP
      v_fund_kind := NULL;
      v_fund_restriction_class := NULL;
      IF v_alloc.fund_id IS NOT NULL THEN
        SELECT f.name, f.fund_kind, f.restriction_class
          INTO v_fund_name, v_fund_kind, v_fund_restriction_class
          FROM public.funds AS f
         WHERE f.tenant_id = v_ctx.tenant_id
           AND f.id = v_alloc.fund_id;
        v_label := v_fund_name;
      ELSE
        v_label := private.worker_public_name_in_tenant(v_ctx.tenant_id, v_alloc.missionary_id);
      END IF;

      v_line_obj := pg_catalog.jsonb_build_object(
        'line_number', v_alloc.line_number,
        'amount_cents', v_alloc.amount,
        'is_fee_cover', v_alloc.is_fee_cover,
        'fund_id', v_alloc.fund_id,
        'missionary_id', v_alloc.missionary_id,
        'label', v_label
      );
      IF v_alloc.fund_id IS NOT NULL
         AND NOT v_alloc.is_fee_cover
         AND v_fund_kind = 'organization' THEN
        v_line_obj := v_line_obj || pg_catalog.jsonb_build_object(
          'restriction_class', v_fund_restriction_class
        );
      END IF;

      v_lines_snapshot := v_lines_snapshot || pg_catalog.jsonb_build_array(v_line_obj);
    END LOOP;

    INSERT INTO public.legal_entity_receipt_sequences (
      tenant_id,
      legal_entity_id,
      next_number,
      updated_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_gift.legal_entity_id,
      2,
      v_now
    )
    ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
      SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
          updated_at = v_now
    RETURNING next_number - 1 INTO v_receipt_number;

    INSERT INTO public.gift_receipt_facts (
      tenant_id,
      posted_gift_id,
      legal_entity_id,
      donor_id,
      receipt_number,
      facts_version,
      fact_reason,
      donor_legal_name,
      donor_address,
      issuer_legal_name,
      issuer_country_code,
      issuer_tax_id,
      currency,
      gift_date,
      total_amount_cents,
      tax_deductible_amount_cents,
      lines_snapshot,
      issued_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_posted_gift_id,
      v_gift.legal_entity_id,
      v_gift.donor_id,
      v_receipt_number,
      1,
      'initial',
      pg_catalog.btrim(v_donor.name),
      v_donor.address,
      v_entity.legal_name,
      v_entity.country_code,
      v_entity.tax_id,
      v_gift.currency,
      v_gift_date,
      v_gift.amount,
      v_gift.amount,
      v_lines_snapshot,
      v_now
    )
    RETURNING id INTO v_receipt_fact_id;
  END IF;

  UPDATE public.staged_gifts AS g
     SET status = 'posted',
         posted_at = v_now,
         posted_by_profile_id = v_profile_id,
         reviewed_at = COALESCE(g.reviewed_at, v_now),
         reviewed_by_profile_id = COALESCE(g.reviewed_by_profile_id, v_profile_id),
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    idempotency_key,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.staged_gift.approve_and_post',
    'staged_gift',
    p_staged_gift_id::TEXT,
    v_key,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'posted_gift_id', v_posted_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number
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
    'staged_gift_posted',
    'posted_gift',
    v_posted_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'staged_gift_id', p_staged_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'posted_gift_id', v_posted_gift_id,
    'receipt_eligibility', v_eligibility,
    'receipt_fact_id', v_receipt_fact_id,
    'receipt_number', v_receipt_number,
    'duplicate', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.check_signed_in_repeat_gift(
  p_tenant_id UUID,
  p_entry_surface TEXT,
  p_client_key TEXT,
  p_lines JSONB,
  p_fee_cover BIGINT,
  p_user_id UUID,
  p_provider JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_window TIMESTAMPTZ;
  v_key_digest TEXT;
  v_terms TEXT;
  v_want JSONB;
  v_party UUID;
  v_donor UUID;
  v_donors INTEGER;
  v_gift RECORD;
  v_line RECORD;
  v_target TEXT;
  v_line_entity UUID;
  v_reserved BOOLEAN;
  v_active BOOLEAN;
  v_visibility TEXT;
  v_entity UUID;
  v_sum BIGINT;
  v_currency TEXT;
  v_seen INTEGER;
  v_paid_at TIMESTAMPTZ;
  v_processing_at TIMESTAMPTZ;
  v_request_status TEXT;
  v_reading JSONB;
  v_reads JSONB;
  v_uncertain TEXT;
  v_match_state TEXT;
  v_match_at TIMESTAMPTZ;
  v_match_id UUID;
  v_match_amount BIGINT;
  v_match_currency TEXT;
  v_expires TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The repeat check runs only at READ COMMITTED.';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  IF (p_user_id IS NOT NULL
      AND p_entry_surface IN ('website', 'donor_account')
      AND p_client_key IS NOT NULL
      AND pg_catalog.char_length(p_client_key) BETWEEN 1 AND 200
      AND p_client_key !~ '[[:cntrl:]]'
      AND pg_catalog.jsonb_typeof(p_lines) = 'array'
      AND pg_catalog.jsonb_array_length(p_lines) BETWEEN 1 AND 99
      AND p_fee_cover IS NOT NULL
      AND p_fee_cover >= 0
      AND p_fee_cover <= 1000000000000
      AND (p_provider IS NULL OR pg_catalog.jsonb_typeof(p_provider) = 'object')) IS NOT TRUE THEN
    RAISE EXCEPTION 'repeat_check_input_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A repeat check names a signed-in login, a client key, 1 to 99 lines and a fee cover of 0 to 1,000,000,000,000 cents.';
  END IF;

  IF EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
        WHERE (pg_catalog.jsonb_typeof(l.value) = 'object'
               AND pg_catalog.jsonb_typeof(l.value -> 'amount') = 'number'
               AND (l.value ->> 'amount') ~ '^[1-9][0-9]{0,11}$'
               AND ((l.value ? 'fund_id') <> (l.value ? 'missionary_id'))
               AND COALESCE(l.value ->> 'fund_id', l.value ->> 'missionary_id')
                     ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE
     ) THEN
    RAISE EXCEPTION 'lines_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'Each line names one fund or worker and a whole number of cents above zero.';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_window := v_now - INTERVAL '15 minutes';
  v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex');
  v_terms := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'entry_surface', p_entry_surface, 'lines', p_lines, 'fee_cover', p_fee_cover
    )::TEXT, 'UTF8')), 'hex');
  v_want := (
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(x.fund, x.worker, x.amount)
                                ORDER BY x.fund NULLS FIRST, x.worker NULLS FIRST, x.amount)
      FROM (
        SELECT pg_catalog.lower(l.value ->> 'fund_id') AS fund,
               pg_catalog.lower(l.value ->> 'missionary_id') AS worker,
               (l.value ->> 'amount')::BIGINT AS amount
          FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
      ) AS x
  );

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('begin_line_gift:' || p_tenant_id::TEXT || ':' || v_key_digest, 0)
  );

  IF EXISTS (
       SELECT 1
         FROM public.donation_intake_requests AS r
        WHERE r.tenant_id = p_tenant_id
          AND r.key_digest = v_key_digest
     ) THEN
    RETURN pg_catalog.jsonb_build_object('state', 'existing');
  END IF;

  v_sum := 0;
  FOR v_line IN
    SELECT l.value, l.ordinality
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ordinality)
  LOOP
    v_target := COALESCE(v_line.value ->> 'fund_id', v_line.value ->> 'missionary_id');
    v_line_entity := NULL;
    v_reserved := false;
    v_active := true;
    v_visibility := NULL;
    IF v_line.value ? 'fund_id' THEN
      SELECT f.legal_entity_id, f.is_reserved_fee_cover, f.is_active, f.public_visibility
        INTO v_line_entity, v_reserved, v_active, v_visibility
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.id = v_target::UUID;
    ELSE
      SELECT m.legal_entity_id
        INTO v_line_entity
        FROM public.missionaries AS m
       WHERE m.tenant_id = p_tenant_id
         AND m.id = v_target::UUID;
    END IF;
    IF v_line_entity IS NULL THEN
      RAISE EXCEPTION 'target_not_found'
        USING ERRCODE = '22023',
              DETAIL = pg_catalog.format('Line %s names no active fund or worker of the organization.', v_line.ordinality);
    END IF;
    IF v_reserved THEN
      RAISE EXCEPTION 'reserved_fund_line'
        USING ERRCODE = '22023',
              DETAIL = pg_catalog.format('Line %s names the reserved fee-cover fund.', v_line.ordinality);
    END IF;
    IF v_active IS NOT TRUE OR (v_line.value ? 'fund_id' AND v_visibility = 'hidden') THEN
      RAISE EXCEPTION 'target_not_found'
        USING ERRCODE = '22023',
              DETAIL = pg_catalog.format('Line %s names no active fund or worker of the organization.', v_line.ordinality);
    END IF;
    IF v_entity IS NULL THEN
      v_entity := v_line_entity;
    ELSIF v_entity <> v_line_entity THEN
      RAISE EXCEPTION 'lines_span_entities'
        USING ERRCODE = '22023',
              DETAIL = 'A gift''s lines name targets of one legal entity.';
    END IF;
    v_sum := v_sum + (v_line.value ->> 'amount')::BIGINT;
  END LOOP;

  IF p_fee_cover * 100 > v_sum * 5 + 10000 THEN
    RAISE EXCEPTION 'fee_cover_out_of_range'
      USING ERRCODE = '22023',
            DETAIL = 'A fee cover is at most five percent of the donor''s lines plus 100 cents.';
  END IF;

  SELECT e.currency
    INTO v_currency
    FROM public.legal_entities AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.id = v_entity;

  IF v_currency = 'usd' AND (v_sum + p_fee_cover NOT BETWEEN 50 AND 99999999) THEN
    RAISE EXCEPTION 'amount_out_of_range'
      USING ERRCODE = '22023',
            DETAIL = 'A gift in US dollars is between 50 and 99,999,999 cents, fee cover included.';
  END IF;

  SELECT k.party_id
    INTO v_party
    FROM public.account_links AS k
   WHERE k.tenant_id = p_tenant_id
     AND k.user_id = p_user_id;

  IF v_party IS NOT NULL THEN
    SELECT pg_catalog.count(*)::INTEGER, (pg_catalog.array_agg(d.id))[1]
      INTO v_donors, v_donor
      FROM (
        SELECT o.id
          FROM public.donors AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.party_id = v_party
         LIMIT 2
      ) AS d;
    IF v_donors > 1 THEN
      v_uncertain := 'multiple_donors';
      v_donor := NULL;
    ELSIF v_donors = 0 THEN
      v_donor := NULL;
    END IF;
  END IF;

  v_seen := 0;
  v_reads := '[]'::JSONB;

  IF v_uncertain IS NULL THEN
    FOR v_gift IN
      SELECT d.id, d.status, d.amount, d.currency, d.created_at, d.livemode,
             d.stripe_payment_intent_id, d.provider_account_ref
        FROM public.donations AS d
        JOIN public.donation_intake_contacts AS c
          ON c.tenant_id = d.tenant_id
         AND c.donation_id = d.id
       WHERE d.tenant_id = p_tenant_id
         AND d.intake_format = 'line_based'
         AND d.created_at >= v_now - INTERVAL '24 hours'
         AND private.is_own_line_gift(v_donor, p_user_id, d.donor_id, c.actor_user_id)
         AND NOT EXISTS (
               SELECT 1
                 FROM public.payment_observations AS x
                WHERE x.tenant_id = d.tenant_id
                  AND x.donation_id = d.id
                  AND x.effect_kind = 'canceled'
             )
         AND (
               SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
                        pg_catalog.lower(i.fund_id::TEXT), pg_catalog.lower(i.missionary_id::TEXT), i.amount)
                      ORDER BY pg_catalog.lower(i.fund_id::TEXT) NULLS FIRST,
                               pg_catalog.lower(i.missionary_id::TEXT) NULLS FIRST, i.amount)
                 FROM public.donation_intake_lines AS i
                WHERE i.tenant_id = d.tenant_id
                  AND i.donation_id = d.id
                  AND NOT i.is_fee_cover
             ) = v_want
       ORDER BY d.created_at DESC, d.id
       LIMIT 21
    LOOP
      v_seen := v_seen + 1;
      IF v_seen > 20 THEN
        v_uncertain := COALESCE(v_uncertain, 'scan_past_cap');
        EXIT;
      END IF;

      SELECT LEAST(
               (SELECT pg_catalog.min(p.provider_created_at)
                  FROM public.payment_observations AS p
                 WHERE p.tenant_id = p_tenant_id
                   AND p.donation_id = v_gift.id
                   AND p.effect_kind = 'succeeded'),
               (SELECT pg_catalog.min(COALESCE(v.event_created_at, e.created_at))
                  FROM public.payment_event_cases AS e
                  LEFT JOIN public.stripe_connect_events AS v
                    ON v.tenant_id = e.tenant_id
                   AND v.id = e.event_id
                 WHERE e.tenant_id = p_tenant_id
                   AND e.donation_id = v_gift.id
                   AND e.kind IN ('paid_after_abandon', 'paid_while_parked'))
             )
        INTO v_paid_at;

      IF v_gift.status = 'completed' OR v_paid_at IS NOT NULL THEN
        v_paid_at := COALESCE(v_paid_at, v_gift.created_at);
        IF v_paid_at >= v_window AND (v_match_state IS DISTINCT FROM 'paid' OR v_paid_at > v_match_at) THEN
          v_match_state := 'paid';
          v_match_at := v_paid_at;
          v_match_id := v_gift.id;
          v_match_amount := v_gift.amount;
          v_match_currency := v_gift.currency;
        END IF;
        CONTINUE;
      END IF;

      IF v_gift.status = 'processing' THEN
        SELECT pg_catalog.max(p.provider_created_at)
          INTO v_processing_at
          FROM public.payment_observations AS p
         WHERE p.tenant_id = p_tenant_id
           AND p.donation_id = v_gift.id
           AND p.effect_kind = 'processing';
        v_processing_at := COALESCE(v_processing_at, v_gift.created_at);
        IF v_processing_at >= v_window AND v_match_state IS NULL THEN
          v_match_state := 'processing';
          v_match_at := v_processing_at;
          v_match_id := v_gift.id;
          v_match_amount := v_gift.amount;
          v_match_currency := v_gift.currency;
        END IF;
        CONTINUE;
      END IF;

      IF v_gift.stripe_payment_intent_id IS NULL THEN
        SELECT o.status
          INTO v_request_status
          FROM public.donation_saga_outbox AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.donation_id = v_gift.id
           AND o.request_kind = 'create_payment';
        IF v_request_status IN ('sending', 'retry_wait', 'parked', 'dead_letter')
           AND v_gift.created_at >= v_window THEN
          v_uncertain := COALESCE(v_uncertain, 'send_unknown');
        END IF;
        CONTINUE;
      END IF;

      IF v_gift.status NOT IN ('pending', 'failed', 'abandoned') THEN
        CONTINUE;
      END IF;

      v_reading := CASE WHEN p_provider IS NOT NULL THEN p_provider -> v_gift.stripe_payment_intent_id END;
      IF v_reading IS NULL THEN
        v_reads := v_reads || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'payment_intent', v_gift.stripe_payment_intent_id,
          'account', v_gift.provider_account_ref
        ));
        CONTINUE;
      END IF;

      IF pg_catalog.jsonb_typeof(v_reading) <> 'object'
         OR (v_reading ->> 'fault') = 'true'
         OR (v_reading ->> 'id') IS DISTINCT FROM v_gift.stripe_payment_intent_id
         OR (v_reading -> 'livemode') IS DISTINCT FROM 'false'::JSONB
         OR (v_reading ->> 'amount') IS DISTINCT FROM v_gift.amount::TEXT
         OR (v_reading ->> 'currency') IS DISTINCT FROM v_gift.currency THEN
        v_uncertain := COALESCE(v_uncertain, 'provider_unclear');
        CONTINUE;
      END IF;

      IF (v_reading ->> 'status') IN ('succeeded', 'processing') THEN
        IF v_gift.created_at < v_window THEN
          v_uncertain := COALESCE(v_uncertain, 'time_unknown');
        ELSIF (v_reading ->> 'status') = 'succeeded'
              AND (v_match_state IS DISTINCT FROM 'paid' OR v_gift.created_at > v_match_at) THEN
          v_match_state := 'paid';
          v_match_at := v_gift.created_at;
          v_match_id := v_gift.id;
          v_match_amount := v_gift.amount;
          v_match_currency := v_gift.currency;
        ELSIF (v_reading ->> 'status') = 'processing' AND v_match_state IS NULL THEN
          v_match_state := 'processing';
          v_match_at := v_gift.created_at;
          v_match_id := v_gift.id;
          v_match_amount := v_gift.amount;
          v_match_currency := v_gift.currency;
        END IF;
      ELSIF ((v_reading ->> 'status') IN ('requires_payment_method', 'canceled')) IS NOT TRUE THEN
        v_uncertain := COALESCE(v_uncertain, 'provider_unresolved');
      END IF;
    END LOOP;
  END IF;

  IF v_match_state IS NULL AND v_uncertain IS NULL AND pg_catalog.jsonb_array_length(v_reads) > 0 THEN
    IF pg_catalog.jsonb_array_length(v_reads) > 3 THEN
      v_uncertain := 'scan_past_cap';
    ELSE
      RETURN pg_catalog.jsonb_build_object('state', 'needs_provider', 'reads', v_reads);
    END IF;
  END IF;

  IF v_match_state IS NULL AND v_uncertain IS NULL THEN
    DELETE FROM public.signed_in_repeat_checks AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.key_digest = v_key_digest;
    RETURN pg_catalog.jsonb_build_object('state', 'clear');
  END IF;

  v_expires := v_now + INTERVAL '10 minutes';
  INSERT INTO public.signed_in_repeat_checks AS s (
    tenant_id, key_digest, actor_user_id, terms_digest, outcome, prior_donation_id, checked_at, expires_at
  )
  VALUES (
    p_tenant_id, v_key_digest, p_user_id, v_terms,
    CASE WHEN v_match_state IS NOT NULL THEN 'match_found' ELSE 'check_unavailable' END,
    v_match_id, v_now, v_expires
  )
  ON CONFLICT (tenant_id, key_digest) DO UPDATE
    SET actor_user_id = EXCLUDED.actor_user_id,
        terms_digest = EXCLUDED.terms_digest,
        outcome = EXCLUDED.outcome,
        prior_donation_id = EXCLUDED.prior_donation_id,
        checked_at = EXCLUDED.checked_at,
        expires_at = EXCLUDED.expires_at;

  IF v_match_state IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'state', 'paused',
      'outcome', 'match_found',
      'prior_state', v_match_state,
      'prior_amount', v_match_amount,
      'prior_currency', v_match_currency,
      'minutes_ago', GREATEST(0, pg_catalog.floor(pg_catalog.date_part('epoch', v_now - v_match_at) / 60))::INTEGER,
      'expires_at', v_expires
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'state', 'paused',
    'outcome', 'check_unavailable',
    'reason', v_uncertain,
    'expires_at', v_expires
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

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

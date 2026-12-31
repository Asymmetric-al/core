-- AL-1153 and AL-1161. Choosing a view neither starts accounts nor changes
-- money. A Legal Entity has no missionary publication until explicitly set.
-- The last committed version governs new reads, including of older activity.
-- A successor never changes the version a previous read used.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- SELECT to_regclass('private.field_account_publications') IS NOT NULL;
-- Down: rollback_20270357366789_al1153_support_publication.sql before use only.
-- Grants: docs/security/function-execute-grants/al-1153-support-publication.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_account_publications (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  version BIGINT NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991),
  profile TEXT NOT NULL CHECK (profile IN ('activity_only', 'balance_and_activity')),
  effective_at TIMESTAMPTZ NOT NULL CHECK (pg_catalog.isfinite(effective_at)),
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, version),
  UNIQUE (tenant_id, legal_entity_id, effective_at),
  UNIQUE (tenant_id, command_id),
  FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recorded_by_assignment_id)
    REFERENCES authz.memberships(tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.field_account_publications OWNER TO postgres;
ALTER TABLE private.field_account_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_publications FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_publications FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_account_publications TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.field_account_publications
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER field_account_publications_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_account_publications
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_publications ENABLE ALWAYS TRIGGER field_account_publications_no_mutate;
CREATE TRIGGER field_account_publications_no_truncate
  BEFORE TRUNCATE ON private.field_account_publications
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_publications ENABLE ALWAYS TRIGGER field_account_publications_no_truncate;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_field_account_publication(p_tenant_id UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_allowed UUID[];
  v_entities JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_publication');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.manage_publication');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL ORDER BY g.id FOR SHARE;
  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);

  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', le.id, 'name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
           'version', COALESCE(p.version, 0), 'profile', p.profile, 'effectiveAt', p.effective_at
         ) ORDER BY le.name, le.id)
    INTO v_entities
    FROM public.legal_entities AS le
    LEFT JOIN LATERAL (
      SELECT v.version, v.profile, v.effective_at
        FROM private.field_account_publications AS v
       WHERE v.tenant_id = le.tenant_id AND v.legal_entity_id = le.id
       ORDER BY v.version DESC LIMIT 1
    ) AS p ON TRUE
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = ANY (v_allowed);

  IF v_entities IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', 'found', 'legalEntities', v_entities);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_field_account_publication(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_account_publication(UUID) TO authenticated;

CREATE FUNCTION tenant_guard.save_field_account_publication(
  p_tenant_id UUID, p_legal_entity_id UUID, p_expected_version BIGINT, p_profile TEXT,
  p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_prior private.field_account_publications;
  v_latest private.field_account_publications;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_publication');
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF (p_expected_version BETWEEN 0 AND 9007199254740990) IS NOT TRUE
     OR (p_profile IN ('activity_only', 'balance_and_activity')) IS NOT TRUE
     OR p_command_id IS NULL OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'invalid_publication' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.manage_publication');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL AND (g.scope = 'all_legal_entities' OR g.legal_entity_id = p_legal_entity_id)
   ORDER BY g.id FOR SHARE;

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_account_publication:' || v_ctx.tenant_id::TEXT || ':' || p_legal_entity_id::TEXT, 0));
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  SELECT * INTO v_latest FROM private.field_account_publications AS p
   WHERE p.tenant_id = v_ctx.tenant_id AND p.legal_entity_id = p_legal_entity_id
   ORDER BY p.version DESC LIMIT 1;
  SELECT * INTO v_prior FROM private.field_account_publications AS p
   WHERE p.tenant_id = v_ctx.tenant_id AND p.command_id = p_command_id;

  IF FOUND THEN
    IF v_prior.recorded_by <> v_ctx.actor_id OR v_prior.recorded_by_assignment_id <> v_ctx.assignment_id
       OR v_prior.legal_entity_id <> p_legal_entity_id THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
    IF v_prior.version <> p_expected_version + 1 OR v_prior.profile <> p_profile THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'exact_replay', 'version', v_prior.version,
                                         'superseded', v_latest.version > v_prior.version);
  END IF;

  IF COALESCE(v_latest.version, 0) <> p_expected_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;
  v_now := pg_catalog.clock_timestamp();
  IF v_now <= v_latest.effective_at THEN
    RAISE EXCEPTION 'publication_clock_unavailable' USING ERRCODE = '40001';
  END IF;

  INSERT INTO private.field_account_publications (
    tenant_id, legal_entity_id, version, profile, effective_at, recorded_by, recorded_by_assignment_id, command_id
  ) VALUES (
    v_ctx.tenant_id, p_legal_entity_id, p_expected_version + 1, p_profile, v_now,
    v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  ) ON CONFLICT (tenant_id, command_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_account_publication_changed', 'legal_entity',
          p_legal_entity_id::TEXT, pg_catalog.jsonb_build_object(
            'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id, 'correlation_id', p_correlation_id,
            'version', p_expected_version + 1, 'profile', p_profile, 'effective_at', v_now
          ));
  RETURN pg_catalog.jsonb_build_object('outcome', 'applied', 'version', p_expected_version + 1, 'superseded', FALSE);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.save_field_account_publication(UUID, UUID, BIGINT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_field_account_publication(UUID, UUID, BIGINT, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_field_account_publication(p_tenant_id UUID)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.read_field_account_publication(p_tenant_id);
$$;
ALTER FUNCTION public.read_field_account_publication(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_account_publication(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_account_publication(UUID) TO authenticated;

CREATE FUNCTION public.save_field_account_publication(
  p_tenant_id UUID, p_legal_entity_id UUID, p_expected_version BIGINT, p_profile TEXT,
  p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.save_field_account_publication(
    p_tenant_id, p_legal_entity_id, p_expected_version, p_profile, p_command_id, p_correlation_id
  );
$$;
ALTER FUNCTION public.save_field_account_publication(UUID, UUID, BIGINT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_field_account_publication(UUID, UUID, BIGINT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_field_account_publication(UUID, UUID, BIGINT, TEXT, UUID, UUID)
  TO authenticated;

-- The guard has no grant on the ledger. This read-only helper sees exactly
-- the requested account of the current principal, under the read's snapshot.
-- No worker lookup grants access. It can only further restrict a giver name.
CREATE FUNCTION private.published_support_account(
  p_tenant_id UUID, p_field_account_id UUID, p_as_of TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_account private.field_accounts;
  v_profile TEXT;
  v_start RECORD;
  v_worker UUID;
  v_exponent SMALLINT;
  v_activity JSONB;
  v_balance JSONB;
  v_hidden CONSTANT JSONB := '{"status":"not_started"}';
BEGIN
  SELECT a.* INTO v_account
    FROM private.field_accounts AS a
    JOIN authz.request_assignment() AS r ON r.tenant_id = a.tenant_id
   WHERE a.tenant_id = p_tenant_id AND a.tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)
     AND a.id = p_field_account_id
     AND 'field_accounts.view_own' = ANY (authz.assignment_capabilities(r.membership_id))
     AND a.support_assignment_id = ANY (authz.assignment_support_assignments(r.membership_id));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_account_not_found' USING ERRCODE = '42501';
  END IF;

  SELECT p.profile INTO v_profile FROM private.field_account_publications AS p
   WHERE p.tenant_id = v_account.tenant_id AND p.legal_entity_id = v_account.legal_entity_id
   ORDER BY p.version DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN v_hidden;
  END IF;
  SELECT * INTO v_start FROM private.field_accounts_started_at(
    v_account.tenant_id, v_account.legal_entity_id, v_account.currency);
  IF v_start.started_at IS NULL OR v_start.started_at > p_as_of THEN
    RETURN v_hidden;
  END IF;
  SELECT c.exponent INTO v_exponent FROM public.currency_metadata AS c WHERE c.code = v_account.currency;
  IF v_exponent IS NULL OR NULLIF(v_start.cutover_zone, '') IS NULL THEN
    RETURN '{"status":"unavailable"}'::JSONB;
  END IF;

  BEGIN
    SELECT w.out_worker_id INTO v_worker FROM private.require_caller_missionary_worker() AS w;
  EXCEPTION WHEN insufficient_privilege THEN
    v_worker := NULL;
  END;

  -- Roll up only the lines of this occurrence on this side of this account.
  -- The day comes from the immutable occurrence, never a processor timestamp.
  -- The newest twenty are chosen first, so a long history asks for no more names.
  WITH events AS (
    SELECT o.id, o.posted_gift_id, o.recorded_at, o.occurred_on, o.kind, pg_catalog.sum(e.amount_minor) AS amount
      FROM private.field_account_entries AS e
      JOIN private.field_account_occurrences AS o
        ON o.tenant_id = e.tenant_id AND o.legal_entity_id = e.legal_entity_id
       AND o.currency = e.currency AND o.id = e.occurrence_id AND o.posted_gift_id = e.posted_gift_id
     WHERE e.tenant_id = v_account.tenant_id AND e.legal_entity_id = v_account.legal_entity_id
       AND e.currency = v_account.currency AND e.field_account_id = v_account.id AND e.side = 'account'
     GROUP BY o.id
     ORDER BY o.recorded_at DESC, o.id DESC
     LIMIT 20
  ), recent AS MATERIALIZED (
    SELECT event.*, CASE WHEN state.is_anonymous IS FALSE AND v_worker IS NOT NULL THEN (
      SELECT NULLIF(pg_catalog.btrim(d.name), '')
        FROM private.worker_visible_donor_ids(v_account.tenant_id, ARRAY[g.donor_id]) AS visible_donor
        JOIN public.donors AS d ON d.tenant_id = v_account.tenant_id AND d.id = visible_donor.donor_id
       WHERE private.donor_named_to_worker(d, v_worker) IS TRUE
    ) END AS supporter
      FROM events AS event
      JOIN public.posted_gifts AS g ON g.tenant_id = v_account.tenant_id AND g.id = event.posted_gift_id
      LEFT JOIN private.posted_gift_revision_state AS state
        ON state.tenant_id = g.tenant_id AND state.posted_gift_id = g.id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'kind', kind, 'occurredOn', occurred_on, 'amountMinor', amount::TEXT, 'supporter', supporter
         ) ORDER BY recorded_at DESC, id DESC), '[]'::JSONB)
    INTO v_activity FROM recent;

  IF v_profile = 'balance_and_activity' THEN
    BEGIN
      SELECT pg_catalog.jsonb_build_object(
               'amountMinor', b.amount_minor::TEXT, 'pendingCount', b.pending_count::TEXT
             ) INTO v_balance
        FROM private.field_account_live_balance(v_account.tenant_id, v_account.id) AS b
       WHERE b.amount_minor IS NOT NULL AND b.pending_count IS NOT NULL;
    EXCEPTION WHEN data_exception OR check_violation THEN
      v_balance := NULL;
    END;
    RETURN pg_catalog.jsonb_build_object(
      'status', 'published', 'exponent', v_exponent, 'activity', v_activity, 'balance', v_balance);
  END IF;
  RETURN pg_catalog.jsonb_build_object('status', 'published', 'exponent', v_exponent, 'activity', v_activity);
END;
$$;
ALTER FUNCTION private.published_support_account(UUID, UUID, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.published_support_account(UUID, UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.published_support_account(UUID, UUID, TIMESTAMPTZ) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.read_own_support_accounts(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_allowed UUID[];
  v_accounts JSONB;
  v_alike BOOLEAN;
  v_as_of TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.view_own');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.view_own');
  PERFORM 1 FROM authz.assignment_support_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.membership_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL ORDER BY g.id FOR SHARE;
  v_as_of := pg_catalog.clock_timestamp();
  v_allowed := authz.assignment_support_assignments(v_ctx.assignment_id);

  -- Navigation can only narrow this read. No account details leave the
  -- database and no publication, entry or amount is inspected for a link.
  IF NULLIF(pg_catalog.current_setting('request.headers', TRUE), '')::JSONB
       ->> 'x-asym-support-view' = 'entry' THEN
    IF EXISTS (
      SELECT 1 FROM private.field_accounts AS a
       WHERE a.tenant_id = v_ctx.tenant_id AND a.support_assignment_id = ANY (v_allowed)
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'offered');
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  -- Accounts with the same legal entity and currency read the same until each has
  -- a name that is written for missionaries, so none of them is shown then.
  SELECT pg_catalog.count(*) > pg_catalog.count(DISTINCT (a.legal_entity_id, a.currency)),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'field_account_id', a.id,
             'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
             'currency', a.currency
           ) || private.published_support_account(a.tenant_id, a.id, v_as_of)
           ORDER BY COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name), a.currency COLLATE "C", a.id
         )
    INTO v_alike, v_accounts
    FROM private.field_accounts AS a
    JOIN public.legal_entities AS le
      ON le.tenant_id = a.tenant_id
     AND le.id = a.legal_entity_id
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.support_assignment_id = ANY (v_allowed);

  IF v_accounts IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF v_alike THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'multiple');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'accounts', v_accounts,
    'observed_at', v_as_of
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = pg_catalog.to_regprocedure('authz.assignment_capabilities(uuid)')
       AND pg_catalog.md5(p.prosrc) = 'c627c5451a604a7ae5d23a25eb80b2df'
       AND p.proowner = 'postgres'::pg_catalog.regrole
       AND pg_catalog.cardinality(p.proacl) = 2
       AND p.proacl @> ARRAY['postgres=X/postgres', 'tenant_guard=X/postgres']::pg_catalog.aclitem[]
  ) THEN
    RAISE EXCEPTION 'Unexpected definition, owner or grants for authz.assignment_capabilities(uuid)';
  END IF;
END
$check$;

CREATE OR REPLACE FUNCTION authz.assignment_capabilities(p_assignment_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE
 PARALLEL SAFE
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
  WITH assignment AS (
    SELECT m.role, m.staff_role, m.is_tenant_admin
      FROM authz.memberships AS m
     WHERE m.id = p_assignment_id
       AND m.is_active
       AND m.revoked_at IS NULL
  ),
  subject (key) AS (
    SELECT CASE a.role
             WHEN 'staff' THEN 'staff:' || a.staff_role::TEXT
             ELSE 'member:' || a.role::TEXT
           END
      FROM assignment AS a
    UNION ALL
    SELECT 'tenant_admin'
      FROM assignment AS a
     WHERE a.is_tenant_admin
  ),
  -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners and missionary_support.
  subject_bundle (subject, bundle) AS (
    VALUES
      ('staff:finance', 'staff_base'),
      ('staff:finance', 'staff_finance'),
      ('staff:mobilizer', 'staff_base'),
      ('staff:mobilizer', 'staff_mobilizer'),
      ('staff:development', 'staff_base'),
      ('staff:development', 'staff_development'),
      ('staff:hr', 'staff_base'),
      ('staff:hr', 'staff_hr'),
      ('staff:member_care', 'staff_base'),
      ('staff:member_care', 'staff_member_care'),
      ('tenant_admin', 'staff_base'),
      ('tenant_admin', 'contribution_admin'),
      ('tenant_admin', 'permissions_proposer'),
      ('tenant_admin', 'tenant_administration'),
      ('member:missionary', 'missionary_partners'),
      ('member:missionary', 'missionary_support')
  ),
  -- CAPABILITY_BUNDLES, for the bundles a subject holds.
  bundle_capability (bundle, capability) AS (
    VALUES
      ('staff_base', 'admin.dashboard.access'),
      ('staff_base', 'admin.crm.manage'),
      ('staff_base', 'admin.gifts.manage'),
      ('staff_base', 'admin.reports.view'),

      ('staff_finance', 'web_studio.edit'),
      ('staff_finance', 'updates.review'),
      ('staff_finance', 'contributions.view_detail'),
      ('staff_finance', 'contributions.request_corrections'),
      ('staff_finance', 'contributions.manage_table_preferences'),
      ('staff_finance', 'contributions.apply_corrections'),
      ('staff_finance', 'contributions.manage_receipts'),
      ('staff_finance', 'contributions.approve_corrections'),
      ('staff_finance', 'contributions.run_refunds'),
      ('staff_finance', 'accounting.view'),
      ('staff_finance', 'accounting.manage_setup'),
      ('staff_finance', 'accounting.confirm_policy'),
      ('staff_finance', 'accounting.adjust_closed_periods'),
      ('staff_finance', 'accounting.release'),
      ('staff_finance', 'field_accounts.view'),
      ('staff_finance', 'field_accounts.view_assignments'),
      ('staff_finance', 'field_accounts.manage_assignments'),
      ('staff_finance', 'field_accounts.manage_people'),
      ('staff_finance', 'field_accounts.manage_publication'),
      ('staff_finance', 'expenses.manage_program'),
      ('staff_finance', 'expenses.activate_program'),
      ('staff_finance', 'expenses.assign_reviewer'),
      ('staff_finance', 'expenses.cancel_program'),
      ('staff_finance', 'expenses.review'),

      ('staff_mobilizer', 'web_studio.edit'),
      ('staff_mobilizer', 'updates.review'),
      ('staff_mobilizer', 'contributions.view_detail'),
      ('staff_mobilizer', 'contributions.request_corrections'),
      ('staff_mobilizer', 'contributions.manage_table_preferences'),

      ('staff_development', 'web_studio.edit'),
      ('staff_development', 'updates.review'),
      ('staff_development', 'contributions.view_detail'),
      ('staff_development', 'contributions.request_corrections'),
      ('staff_development', 'contributions.manage_table_preferences'),
      ('staff_development', 'web_studio.publish'),

      ('staff_hr', 'web_studio.edit'),
      ('staff_hr', 'updates.review'),
      ('staff_hr', 'contributions.view_detail'),
      ('staff_hr', 'contributions.request_corrections'),
      ('staff_hr', 'contributions.manage_table_preferences'),

      ('staff_member_care', 'web_studio.edit'),
      ('staff_member_care', 'updates.review'),
      ('staff_member_care', 'contributions.view_detail'),
      ('staff_member_care', 'contributions.request_corrections'),
      ('staff_member_care', 'contributions.manage_table_preferences'),
      ('staff_member_care', 'care.access'),

      ('contribution_admin', 'contributions.view_detail'),
      ('contribution_admin', 'contributions.request_corrections'),
      ('contribution_admin', 'contributions.manage_table_preferences'),
      ('contribution_admin', 'contributions.apply_corrections'),
      ('contribution_admin', 'contributions.manage_receipts'),
      ('contribution_admin', 'contributions.approve_corrections'),
      ('contribution_admin', 'contributions.run_refunds'),
      ('contribution_admin', 'contributions.use_provider_actions'),
      ('contribution_admin', 'contributions.manage_settings'),
      ('contribution_admin', 'crm.gift_history.manage_view_defaults'),

      ('permissions_proposer', 'permissions.view'),
      ('permissions_proposer', 'permissions.propose_widening'),

      ('tenant_administration', 'people.manage_members'),
      ('tenant_administration', 'people.erase'),
      ('tenant_administration', 'sites.manage'),
      ('tenant_administration', 'payments.manage_account'),
      ('tenant_administration', 'web_studio.publish'),
      ('tenant_administration', 'safety.restrict_publication'),
      ('tenant_administration', 'imports.commit'),
      ('tenant_administration', 'accounting.view'),
      ('tenant_administration', 'accounting.manage_setup'),
      ('tenant_administration', 'accounting.confirm_policy'),
      ('tenant_administration', 'accounting.adjust_closed_periods'),
      ('tenant_administration', 'accounting.open_closed_periods'),
      ('tenant_administration', 'accounting.release'),
      ('tenant_administration', 'workspace_guide.manage'),
      ('tenant_administration', 'workspace_resources.manage'),
      ('tenant_administration', 'field_accounts.view'),
      ('tenant_administration', 'field_accounts.view_assignments'),
      ('tenant_administration', 'field_accounts.manage_assignments'),

      ('missionary_partners', 'partners.add'),

      ('missionary_support', 'field_accounts.view_own')
  )
  SELECT COALESCE(
           pg_catalog.array_agg(DISTINCT bc.capability COLLATE "C" ORDER BY bc.capability COLLATE "C"),
           ARRAY[]::TEXT[]
         )
    FROM subject AS s
    JOIN subject_bundle AS sb ON sb.subject = s.key
    JOIN bundle_capability AS bc ON bc.bundle = sb.bundle;
$function$;

COMMENT ON FUNCTION authz.assignment_capabilities(uuid) IS
  'The capabilities one live membership row holds: its sub-role or member bundle '
  'and, with the flag, the tenant-administrator grant. Mirrors '
  'packages/auth/capabilities/bundles.ts (AL-2675; AL-2678 adds the missionary''s '
  'partners.add; AL-2910 leaves eve.manage with no holder; AL-2681 retires '
  'contributions.retry_crm_post; AL-1041 adds accounting.view and '
  'accounting.manage_setup to finance staff and tenant administrators, and '
  'AL-1052 adds accounting.confirm_policy to the same two; AL-2147 '
  'adds workspace_guide.manage to tenant administrators, AL-1134 adds '
  'field_accounts.view to finance staff and tenant administrators, AL-1136 adds '
  'field_accounts.view_assignments and field_accounts.manage_assignments to the '
  'same two, AL-2145 adds workspace_resources.manage to tenant administrators, '
  'AL-3702 adds accounting.adjust_closed_periods to finance staff and '
  'tenant administrators and accounting.open_closed_periods to tenant '
  'administrators, AL-1063 adds accounting.release to finance staff and '
  'tenant administrators, and AL-1137 adds field_accounts.manage_people to '
  'finance staff and field_accounts.view_own to missionaries). AL-2983 adds contributions.run_refunds and '
  'contributions.approve_corrections to the starter Finance role. AL-1184 adds '
  'expenses.manage_program, expenses.activate_program, expenses.assign_reviewer, '
  'expenses.cancel_program and expenses.review to finance staff. AL-1161 adds '
  'field_accounts.manage_publication to finance staff.';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');

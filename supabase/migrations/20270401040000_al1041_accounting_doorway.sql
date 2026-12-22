-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions or restate existing exclusions on authz.assignment_capabilities(uuid), whose only caller, tenant_guard, is granted again in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-1041
-- AL-1041 (Phase 20, P20-01): the Accounting doorway.
--
-- 1. public.accounting_roots: one row per tenant, Legal Entity and
--    environment, written once when staff start accounting setup. It says only
--    that setup was started, by whom and when. It holds no gift, deposit,
--    bank, release or provider fact. The composite foreign key to
--    public.legal_entities(tenant_id, id) refuses another tenant's entity.
--    Row security is enabled and forced, with one policy, for tenant_guard;
--    no request role holds a grant. tenant_guard holds SELECT and INSERT, so
--    no role that serves a request can change or remove a root.
-- 2. private.accounting_environment(): 'production' on the database marked
--    production (platform.environment, read by
--    private.is_production_environment(), as is_disposable_environment()
--    reads it), otherwise 'sandbox'. The caller never names the environment.
-- 3. private.accounting_legal_entity(tenant, entity): resolves the one Legal
--    Entity a request is about. A named entity must be the tenant's own. With
--    no name it is the tenant's sole entity, or the sole entity whose
--    accounting is already started. It never guesses between two.
-- 4. tenant_guard.read_accounting_doorway (accounting.view) and
--    tenant_guard.start_accounting_setup (accounting.manage_setup), with their
--    public wrappers. An entity of another tenant and one that does not exist
--    answer alike. A second Legal Entity stays blocked until multi-entity
--    accounting is proved (ADR-0044).
-- 5. authz.assignment_capabilities(uuid), replaced whole with the two
--    capabilities added to staff_finance and tenant_administration, as
--    packages/auth/capabilities/bundles.ts reads.
-- 6. Field policies: five baseline rows for each column of accounting_roots
--    (docs/security/field-policies/manifest.json).
--
-- Expand only: nothing is backfilled and no existing row changes.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants and
-- public.legal_entities while the empty table is created. The field policies
-- take ROW EXCLUSIVE. lock_timeout = '5s' stops rather than queue behind
-- traffic.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('public.accounting_roots') IS NOT NULL;
-- Down: rollback_20270401040000_al1041_accounting_doorway.sql, which refuses
-- while any root exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.accounting_roots (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  environment TEXT NOT NULL
    CONSTRAINT accounting_roots_environment_check
      CHECK (environment IN ('sandbox', 'production')),
  revision BIGINT NOT NULL DEFAULT 1
    CONSTRAINT accounting_roots_revision_check CHECK (revision >= 1),
  start_command_id UUID NOT NULL,
  started_by UUID NOT NULL,
  started_by_assignment_id UUID NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (tenant_id, legal_entity_id, environment),
  CONSTRAINT accounting_roots_legal_entity_same_tenant_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE public.accounting_roots OWNER TO postgres;
ALTER TABLE public.accounting_roots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounting_roots FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.accounting_roots
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE public.accounting_roots TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON public.accounting_roots
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE public.accounting_roots IS
  'Accounting setup started for one tenant, Legal Entity and environment. It carries no financial fact (AL-1041).';

CREATE FUNCTION private.is_production_environment()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM platform.environment AS e
     WHERE e.kind = 'production'
  );
$$;

ALTER FUNCTION private.is_production_environment() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_production_environment()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.accounting_environment()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE WHEN private.is_production_environment()
              THEN 'production' ELSE 'sandbox' END;
$$;

ALTER FUNCTION private.accounting_environment() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_environment()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_environment() TO tenant_guard;

CREATE FUNCTION private.accounting_legal_entity(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  OUT legal_entity_id UUID,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_entities UUID[];
  v_started UUID[];
BEGIN
  SELECT COALESCE(pg_catalog.array_agg(le.id ORDER BY le.id), ARRAY[]::UUID[])
    INTO v_entities
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id;

  IF p_legal_entity_id IS NOT NULL THEN
    IF p_legal_entity_id = ANY (v_entities) THEN
      legal_entity_id := p_legal_entity_id;
    ELSE
      problem := 'not_found';
    END IF;
    RETURN;
  END IF;

  IF pg_catalog.cardinality(v_entities) = 0 THEN
    problem := 'legal_entity_missing';
    RETURN;
  END IF;

  IF pg_catalog.cardinality(v_entities) = 1 THEN
    legal_entity_id := v_entities[1];
    RETURN;
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(r.legal_entity_id), ARRAY[]::UUID[])
    INTO v_started
    FROM public.accounting_roots AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.environment = private.accounting_environment();

  IF pg_catalog.cardinality(v_started) = 1 THEN
    legal_entity_id := v_started[1];
  ELSE
    problem := 'multi_entity_not_ready';
  END IF;
END;
$$;

ALTER FUNCTION private.accounting_legal_entity(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_legal_entity(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_legal_entity(UUID, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_doorway(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'outcome', 'found',
           'tenant_id', le.tenant_id,
           'legal_entity_id', le.id,
           'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
           'environment', private.accounting_environment(),
           'revision', COALESCE(r.revision, 0),
           'started_at', r.started_at,
           'observed_at', pg_catalog.statement_timestamp()
         )
    INTO v_answer
    FROM public.legal_entities AS le
    LEFT JOIN public.accounting_roots AS r
      ON r.tenant_id = le.tenant_id
     AND r.legal_entity_id = le.id
     AND r.environment = private.accounting_environment()
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = v_entity;

  RETURN v_answer;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_doorway(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_doorway(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.start_accounting_setup(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_revision BIGINT,
  p_command_id UUID,
  p_correlation_id UUID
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
  v_entity UUID;
  v_problem TEXT;
  v_environment TEXT;
  v_root RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_expected_revision IS NULL
     OR p_expected_revision < 0
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_setup_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR ('accounting.manage_setup' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_setup:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  v_environment := private.accounting_environment();

  SELECT r.revision, r.start_command_id, r.started_at
    INTO v_root
    FROM public.accounting_roots AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.legal_entity_id = v_entity
     AND r.environment = v_environment;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE WHEN v_root.start_command_id = p_command_id
                      THEN 'exact_replay' ELSE 'stale' END,
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'environment', v_environment,
      'revision', v_root.revision,
      'started_at', v_root.started_at
    );
  END IF;

  IF p_expected_revision <> 0 THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'stale',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'environment', v_environment,
      'revision', 0,
      'started_at', NULL
    );
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.environment = v_environment
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'multi_entity_not_ready');
  END IF;

  INSERT INTO public.accounting_roots (
    tenant_id, legal_entity_id, environment, start_command_id, started_by, started_by_assignment_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, v_environment, p_command_id, v_ctx.actor_id, v_ctx.assignment_id
  )
  RETURNING revision, start_command_id, started_at INTO v_root;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'accounting_setup_started',
    'legal_entity',
    v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'environment', v_environment,
      'revision', v_root.revision,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'environment', v_environment,
    'revision', v_root.revision,
    'started_at', v_root.started_at
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.start_accounting_setup(UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_accounting_setup(UUID, UUID, BIGINT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_doorway(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_doorway(p_tenant_id, p_legal_entity_id);
$$;

ALTER FUNCTION public.read_accounting_doorway(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_doorway(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_doorway(UUID, UUID) TO authenticated;

CREATE FUNCTION public.start_accounting_setup(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_revision BIGINT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_accounting_setup(
    p_tenant_id, p_legal_entity_id, p_expected_revision, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.start_accounting_setup(UUID, UUID, BIGINT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_accounting_setup(UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_accounting_setup(UUID, UUID, BIGINT, UUID, UUID)
  TO authenticated;

INSERT INTO public.field_policies (
  record_type, field_key, surface, visible, editable, exportable, sensitivity_category
)
SELECT 'accounting_roots', f.field_key, s.surface,
       f.shown AND s.surface = 'mission_control', FALSE, FALSE,
       f.category::public.field_sensitivity_category
  FROM (VALUES
    ('tenant_id', TRUE, 'internal'),
    ('legal_entity_id', TRUE, 'financial'),
    ('environment', TRUE, 'internal'),
    ('revision', TRUE, 'internal'),
    ('start_command_id', FALSE, 'internal'),
    ('started_by', FALSE, 'internal'),
    ('started_by_assignment_id', FALSE, 'internal'),
    ('started_at', TRUE, 'internal')
  ) AS f (field_key, shown, category)
 CROSS JOIN (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export'))
   AS s (surface);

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
  -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners.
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
      ('member:missionary', 'missionary_partners')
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
      ('staff_finance', 'accounting.view'),
      ('staff_finance', 'accounting.manage_setup'),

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

      ('missionary_partners', 'partners.add')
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
  'accounting.manage_setup to finance staff and tenant administrators).';

ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');

-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions or restate existing exclusions on authz.assignment_capabilities(uuid), whose only caller, tenant_guard, is granted again in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-1136
-- AL-1136 (Phase 21, P21-04): finance staff create a Support Assignment and
-- its Field Account in the Legal Entity's confirmed currency.
--
-- 1. private.field_account_default_currencies: the currency finance confirmed
--    for a Legal Entity's new Field Accounts, one appended row per version
--    (D6, ADR-0095). The newest version counts. No row means that nobody
--    confirmed one: nothing is created then, and no currency is assumed.
-- 2. private.field_support_assignments: the organization's own subject of a
--    field purpose, in one Tenant and Legal Entity (D19, ADR-0108). It holds a
--    name for finance staff and administrators, who created it and when. It
--    names no person, login, household, worker or fund: participants (#1137),
--    the approved purpose and the link to a ministry assignment are records of
--    their own.
--    public.support_assignments is Support Hub's and has nothing to do with it.
-- 3. private.field_accounts: one per Tenant, Legal Entity, Support Assignment
--    and currency. The foreign keys keep it in its assignment's scope and in a
--    currency that was confirmed for that entity. It holds no amount. The
--    migration that admits another currency (#1158) widens the second key.
-- 4. tenant_guard.read_field_support_assignments
--    (field_accounts.view_assignments) and
--    tenant_guard.create_field_support_assignment
--    (field_accounts.manage_assignments), with their public wrappers. Both
--    answer only for the Legal Entities the caller's assignment holds
--    (AL-3581). A creation takes only the currency the entity records its
--    gifts in, because Core records them in no other. The audit log, which
--    every staff member can read, gets IDs and never the name.
-- 5. authz.assignment_capabilities(uuid), replaced whole from
--    20270313036000 with the two rights added to staff_finance and
--    tenant_administration, as packages/auth/capabilities/bundles.ts reads.
--
-- Nothing here starts Field Accounts: the Operational Cutover (D17) does, and
-- an account has to exist before its opening position.
--
-- Expand only: nothing is backfilled and no existing row changes. No row of
-- the new tables is ever changed or removed.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants,
-- public.legal_entities and public.currency_metadata while the empty tables
-- are created. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.field_accounts') IS NOT NULL;
-- Down: rollback_20270357270000_al1136_support_assignments.sql, which refuses
-- while any of the three tables holds a row.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_account_default_currencies (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  version BIGINT NOT NULL
    CONSTRAINT field_account_default_currencies_version_check CHECK (version >= 1),
  currency TEXT NOT NULL
    CONSTRAINT field_account_default_currencies_currency_fk
      REFERENCES public.currency_metadata (code) ON DELETE RESTRICT,
  effective_from TIMESTAMPTZ NOT NULL,
  confirmed_by UUID NOT NULL,
  confirmed_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, version),
  CONSTRAINT field_account_default_currencies_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT field_account_default_currencies_currency_key
    UNIQUE (tenant_id, legal_entity_id, version, currency),
  CONSTRAINT field_account_default_currencies_legal_entity_same_tenant_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.field_account_default_currencies OWNER TO postgres;
ALTER TABLE private.field_account_default_currencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_default_currencies FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_default_currencies
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_account_default_currencies TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.field_account_default_currencies
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER field_account_default_currencies_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_account_default_currencies
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_default_currencies
  ENABLE ALWAYS TRIGGER field_account_default_currencies_no_mutate;

CREATE TRIGGER field_account_default_currencies_no_truncate
  BEFORE TRUNCATE ON private.field_account_default_currencies
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_default_currencies
  ENABLE ALWAYS TRIGGER field_account_default_currencies_no_truncate;

COMMENT ON TABLE private.field_account_default_currencies IS
  'The currency finance confirmed for a Legal Entity''s new Field Accounts, one appended row per version. No row means none is confirmed (AL-1136).';

CREATE TABLE private.field_support_assignments (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  label TEXT NOT NULL
    CONSTRAINT field_support_assignments_label_check CHECK (
      pg_catalog.char_length(label) BETWEEN 1 AND 120
      AND label !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'
      AND label IS NFC NORMALIZED
    ),
  created_at TIMESTAMPTZ NOT NULL,
  created_by UUID NOT NULL,
  created_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  CONSTRAINT field_support_assignments_scope_key UNIQUE (tenant_id, legal_entity_id, id),
  CONSTRAINT field_support_assignments_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT field_support_assignments_legal_entity_same_tenant_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.field_support_assignments OWNER TO postgres;
ALTER TABLE private.field_support_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_support_assignments FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_support_assignments
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_support_assignments TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.field_support_assignments
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER field_support_assignments_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_support_assignments
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_support_assignments
  ENABLE ALWAYS TRIGGER field_support_assignments_no_mutate;

CREATE TRIGGER field_support_assignments_no_truncate
  BEFORE TRUNCATE ON private.field_support_assignments
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_support_assignments
  ENABLE ALWAYS TRIGGER field_support_assignments_no_truncate;

COMMENT ON TABLE private.field_support_assignments IS
  'The organization''s own subject of a field purpose, which its Field Accounts belong to. It names no person. The label is for finance staff and administrators only. Not Support Hub''s public.support_assignments (AL-1136).';

CREATE UNIQUE INDEX field_support_assignments_label_key
  ON private.field_support_assignments (tenant_id, legal_entity_id, pg_catalog.lower(label));
CREATE INDEX field_support_assignments_newest_idx
  ON private.field_support_assignments (tenant_id, created_at DESC, id DESC);

CREATE TABLE private.field_accounts (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  support_assignment_id UUID NOT NULL,
  currency TEXT NOT NULL
    CONSTRAINT field_accounts_currency_fk
      REFERENCES public.currency_metadata (code) ON DELETE RESTRICT,
  currency_version BIGINT NOT NULL,
  CONSTRAINT field_accounts_one_per_currency_key
    UNIQUE (tenant_id, legal_entity_id, support_assignment_id, currency),
  CONSTRAINT field_accounts_support_assignment_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, support_assignment_id)
    REFERENCES private.field_support_assignments (tenant_id, legal_entity_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT field_accounts_confirmed_currency_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency_version, currency)
    REFERENCES private.field_account_default_currencies (tenant_id, legal_entity_id, version, currency)
    ON DELETE RESTRICT
);

ALTER TABLE private.field_accounts OWNER TO postgres;
ALTER TABLE private.field_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_accounts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_accounts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_accounts TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.field_accounts
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER field_accounts_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_accounts
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_accounts
  ENABLE ALWAYS TRIGGER field_accounts_no_mutate;

CREATE TRIGGER field_accounts_no_truncate
  BEFORE TRUNCATE ON private.field_accounts
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_accounts
  ENABLE ALWAYS TRIGGER field_accounts_no_truncate;

COMMENT ON TABLE private.field_accounts IS
  'One Field Account of a Support Assignment, in one currency that never changes. It holds no amount (AL-1136).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_field_support_assignments(
  p_tenant_id UUID,
  p_before UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_allowed UUID[];
  v_before_at TIMESTAMPTZ;
  v_entities JSONB;
  v_assignments JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.view_assignments');

  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);

  IF COALESCE(pg_catalog.cardinality(v_allowed), 0) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF p_before IS NOT NULL THEN
    SELECT s.created_at
      INTO v_before_at
      FROM private.field_support_assignments AS s
     WHERE s.tenant_id = v_ctx.tenant_id
       AND s.legal_entity_id = ANY (v_allowed)
       AND s.id = p_before;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  END IF;

  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', le.id,
             'name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
             'currency', le.currency,
             'confirmed_currency', (
               SELECT pg_catalog.jsonb_build_object(
                        'version', d.version,
                        'currency', d.currency,
                        'confirmed_at', d.effective_from
                      )
                 FROM private.field_account_default_currencies AS d
                WHERE d.tenant_id = le.tenant_id
                  AND d.legal_entity_id = le.id
                ORDER BY d.version DESC
                LIMIT 1
             )
           )
           ORDER BY COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name), le.id
         )
    INTO v_entities
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = ANY (v_allowed);

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'support_assignment_id', page.id,
               'label', page.label,
               'legal_entity_id', le.id,
               'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
               'field_accounts', (
                 SELECT COALESCE(
                          pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object(
                              'field_account_id', a.id,
                              'currency', a.currency
                            )
                            ORDER BY a.currency COLLATE "C"
                          ),
                          '[]'::JSONB
                        )
                   FROM private.field_accounts AS a
                  WHERE a.tenant_id = page.tenant_id
                    AND a.legal_entity_id = page.legal_entity_id
                    AND a.support_assignment_id = page.id
               ),
               'created_at', page.created_at
             )
             ORDER BY page.created_at DESC, page.id DESC
           ),
           '[]'::JSONB
         )
    INTO v_assignments
    FROM (
      SELECT s.id, s.tenant_id, s.legal_entity_id, s.label, s.created_at
        FROM private.field_support_assignments AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.legal_entity_id = ANY (v_allowed)
         AND (p_before IS NULL OR (s.created_at, s.id) < (v_before_at, p_before))
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT 51
    ) AS page
    JOIN public.legal_entities AS le
      ON le.tenant_id = page.tenant_id
     AND le.id = page.legal_entity_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'legal_entities', v_entities,
    'support_assignments', CASE
      WHEN pg_catalog.jsonb_array_length(v_assignments) > 50 THEN v_assignments - 50
      ELSE v_assignments
    END,
    'has_more', pg_catalog.jsonb_array_length(v_assignments) > 50,
    'observed_at', pg_catalog.statement_timestamp()
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_field_support_assignments(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_support_assignments(UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.create_field_support_assignment(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_label TEXT,
  p_currency TEXT,
  p_currency_version BIGINT,
  p_confirm_currency BOOLEAN,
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
  v_label TEXT;
  v_entity_currency TEXT;
  v_confirmed private.field_account_default_currencies;
  v_version BIGINT;
  v_assignment private.field_support_assignments;
  v_account private.field_accounts;
  v_now TIMESTAMPTZ;
  v_details JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_assignments');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_label IS NULL
     OR p_currency IS NULL
     OR p_currency_version IS NULL
     OR p_currency_version < 0
     OR p_confirm_currency IS NULL
     OR (p_confirm_currency AND p_currency_version > 0)
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'field_support_assignment_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.manage_assignments');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'field_accounts:' || v_ctx.tenant_id::TEXT || ':' || COALESCE(p_legal_entity_id::TEXT, ''), 0)
  );

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  -- The rule for fund names: no control or text direction characters, and no
  -- blank or invisible ones at the ends.
  BEGIN
    v_label := pg_catalog.normalize(private.normalize_fund_text(p_label), 'NFC');
  EXCEPTION WHEN invalid_parameter_value THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid');
  END;

  IF pg_catalog.char_length(v_label) NOT BETWEEN 1 AND 120 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_assignment
    FROM private.field_support_assignments AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.command_id = p_command_id;

  IF FOUND THEN
    SELECT * INTO v_account
      FROM private.field_accounts AS a
     WHERE a.tenant_id = v_assignment.tenant_id
       AND a.legal_entity_id = v_assignment.legal_entity_id
       AND a.support_assignment_id = v_assignment.id
       AND a.currency = p_currency;

    IF NOT FOUND
       OR v_assignment.created_by <> v_ctx.actor_id
       OR v_assignment.legal_entity_id <> p_legal_entity_id
       OR v_assignment.label <> v_label
       OR p_confirm_currency <> EXISTS (
         SELECT 1
           FROM private.field_account_default_currencies AS d
          WHERE d.tenant_id = v_ctx.tenant_id
            AND d.command_id = p_command_id
       )
       OR p_currency_version <> (
         CASE WHEN p_confirm_currency THEN 0 ELSE v_account.currency_version END
       ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'legal_entity_id', v_assignment.legal_entity_id,
      'support_assignment_id', v_assignment.id,
      'field_account_id', v_account.id,
      'currency', v_account.currency,
      'currency_version', v_account.currency_version,
      'created_at', v_assignment.created_at
    );
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.field_support_assignments AS s
     WHERE s.tenant_id = v_ctx.tenant_id
       AND s.legal_entity_id = p_legal_entity_id
       AND pg_catalog.lower(s.label) = pg_catalog.lower(v_label)
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'label_taken');
  END IF;

  SELECT * INTO v_confirmed
    FROM private.field_account_default_currencies AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.legal_entity_id = p_legal_entity_id
   ORDER BY d.version DESC
   LIMIT 1;
  v_version := COALESCE(v_confirmed.version, 0);

  SELECT le.currency
    INTO v_entity_currency
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = p_legal_entity_id;

  IF p_currency_version <> v_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'currency_version', v_version);
  ELSIF v_version = 0 AND NOT p_confirm_currency THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'blocked', 'reason', 'currency_not_confirmed');
  ELSIF p_currency IS DISTINCT FROM v_entity_currency
        OR (v_version > 0 AND p_currency <> v_confirmed.currency) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'blocked', 'reason', 'currency_not_supported');
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.field_support_assignments (
    tenant_id, legal_entity_id, label, created_at, created_by, created_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, p_legal_entity_id, v_label, v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  )
  ON CONFLICT ON CONSTRAINT field_support_assignments_command_key DO NOTHING
  RETURNING * INTO v_assignment;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END IF;

  IF p_confirm_currency THEN
    v_version := 1;
  END IF;

  v_details := pg_catalog.jsonb_build_object(
    'assignment_id', v_ctx.assignment_id,
    'legal_entity_id', p_legal_entity_id,
    'currency', p_currency,
    'currency_version', v_version,
    'command_id', p_command_id,
    'correlation_id', p_correlation_id
  );

  IF p_confirm_currency THEN
    INSERT INTO private.field_account_default_currencies (
      tenant_id, legal_entity_id, version, currency, effective_from,
      confirmed_by, confirmed_by_assignment_id, command_id
    )
    VALUES (
      v_ctx.tenant_id, p_legal_entity_id, v_version, p_currency, v_now,
      v_ctx.actor_id, v_ctx.assignment_id, p_command_id
    );

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'field_account_currency_confirmed',
      'legal_entity', p_legal_entity_id::TEXT, v_details
    );
  END IF;

  INSERT INTO private.field_accounts (
    tenant_id, legal_entity_id, support_assignment_id, currency, currency_version
  )
  VALUES (
    v_ctx.tenant_id, p_legal_entity_id, v_assignment.id, p_currency, v_version
  )
  RETURNING * INTO v_account;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'field_support_assignment_created',
    'field_support_assignment', v_assignment.id::TEXT,
    v_details || pg_catalog.jsonb_build_object('field_account_id', v_account.id)
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'legal_entity_id', p_legal_entity_id,
    'support_assignment_id', v_assignment.id,
    'field_account_id', v_account.id,
    'currency', v_account.currency,
    'currency_version', v_account.currency_version,
    'created_at', v_assignment.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.create_field_support_assignment(UUID, UUID, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_field_support_assignment(UUID, UUID, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_field_support_assignments(
  p_tenant_id UUID,
  p_before UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_field_support_assignments(p_tenant_id, p_before);
$$;

ALTER FUNCTION public.read_field_support_assignments(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_support_assignments(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_support_assignments(UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.create_field_support_assignment(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_label TEXT,
  p_currency TEXT,
  p_currency_version BIGINT,
  p_confirm_currency BOOLEAN,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.create_field_support_assignment(
    p_tenant_id, p_legal_entity_id, p_label, p_currency, p_currency_version, p_confirm_currency,
    p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.create_field_support_assignment(UUID, UUID, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_field_support_assignment(UUID, UUID, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_field_support_assignment(UUID, UUID, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID)
  TO authenticated;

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
      ('staff_finance', 'accounting.confirm_policy'),
      ('staff_finance', 'field_accounts.view'),
      ('staff_finance', 'field_accounts.view_assignments'),
      ('staff_finance', 'field_accounts.manage_assignments'),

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
      ('tenant_administration', 'workspace_guide.manage'),
      ('tenant_administration', 'field_accounts.view'),
      ('tenant_administration', 'field_accounts.view_assignments'),
      ('tenant_administration', 'field_accounts.manage_assignments'),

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
  'accounting.manage_setup to finance staff and tenant administrators, and '
  'AL-1052 adds accounting.confirm_policy to the same two; AL-2147 '
  'adds workspace_guide.manage to tenant administrators, AL-1134 adds '
  'field_accounts.view to finance staff and tenant administrators, and AL-1136 '
  'adds field_accounts.view_assignments and field_accounts.manage_assignments '
  'to the same two).';

ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');

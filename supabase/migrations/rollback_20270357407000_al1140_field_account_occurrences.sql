-- Rollback of 20270357407000_al1140_field_account_occurrences.sql. Operator use
-- only; the migration runner never applies it. Run it only while that migration is
-- the newest applied. It refuses while an occurrence or a second version of an
-- assessment policy exists. Version 1 goes with its table: applying the migration
-- again derives it from the confirmed currencies.
--
-- Locks. Dropping the foreign keys takes ACCESS EXCLUSIVE on public.tenants,
-- public.legal_entities, public.posted_gifts and public.posted_gift_lines, so nothing
-- reads or writes them for its short run. lock_timeout = '5s' bounds each wait.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.field_account_default_currencies IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE private.field_account_assessment_policies, private.field_accounts,
  private.field_account_occurrences, private.field_account_entries,
  private.field_account_coverage IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_account_occurrences)
     OR EXISTS (SELECT 1 FROM private.field_account_assessment_policies WHERE version > 1) THEN
    RAISE EXCEPTION 'Field Account occurrences or assessment policies hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.accounting_earlier_activity(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_dated_before DATE
)
RETURNS TEXT[]
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_earlier_activity: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN ARRAY(
    SELECT k.kind
      FROM (VALUES
        (1, 'gifts', private.accounting_gifts_held(
           p_tenant_id, p_legal_entity_id, NULL, p_dated_before)),
        (2, 'releases', EXISTS (
           SELECT 1 FROM private.accounting_releases AS r
            WHERE r.tenant_id = p_tenant_id AND r.legal_entity_id = p_legal_entity_id
         )),
        (3, 'books', EXISTS (
           SELECT 1 FROM private.accounting_destinations AS b
            WHERE b.tenant_id = p_tenant_id AND b.legal_entity_id = p_legal_entity_id
         ))
      ) AS k(place, kind, held)
     WHERE k.held
     ORDER BY k.place
  );
END;
$$;

COMMENT ON FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE) IS
  'Which kinds of activity Core already holds for a Legal Entity of the entered organization, never a row. With a date, only gifts dated before it count (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.create_field_support_assignment(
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.append_field_account_occurrence(
  UUID, UUID, TEXT, TEXT, UUID, DATE, JSONB, JSONB
);
DROP FUNCTION private.field_accounts_started_at(UUID, UUID, TEXT);
DROP TABLE private.field_account_coverage;
DROP TABLE private.field_account_entries;
DROP TABLE private.field_account_occurrences;
DROP FUNCTION private.field_account_occurrence_complete();
DROP FUNCTION private.check_field_account_occurrence(UUID, UUID);
DROP FUNCTION private.field_account_occurrence_closed();
ALTER TABLE private.field_accounts DROP CONSTRAINT field_accounts_scope_key;
DROP TABLE private.field_account_assessment_policies;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');

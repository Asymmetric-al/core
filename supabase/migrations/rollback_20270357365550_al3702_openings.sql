-- Rollback of 20270357365550_al3702_openings.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied and
-- after the application that prepares an opening package is rolled back. It refuses
-- while an opening package, an evidence file (kept or being uploaded) or an entry
-- exists. It restores the bodies that 20270357110000, 20270357312000, 20270357352660,
-- 20270357352670 and 20270357359000 gave the functions this migration replaced.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_native_preparations, private.accounting_native_decisions,
  private.accounting_opening_files, private.accounting_entries IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
       SELECT 1 FROM private.accounting_native_preparations AS p
        WHERE pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package'))
     OR EXISTS (SELECT 1 FROM private.stored_files AS f WHERE f.kind = 'opening_evidence')
     OR EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'an opening package, its evidence or an entry exists; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.read_opening_package(UUID, UUID, BIGINT);
DROP FUNCTION public.keep_opening_file(UUID, UUID, UUID, TEXT, TEXT, UUID);
DROP FUNCTION public.start_opening_file(TEXT, TEXT, BIGINT);
DROP FUNCTION public.pending_opening_file(UUID);
DROP FUNCTION public.open_opening_file(UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_opening_package(UUID, UUID, BIGINT);
DROP FUNCTION tenant_guard.keep_opening_file(UUID, UUID, UUID, TEXT, TEXT, UUID);
DROP FUNCTION tenant_guard.start_opening_file(UUID, TEXT, TEXT, BIGINT);
DROP FUNCTION tenant_guard.pending_opening_file(UUID, UUID);
DROP FUNCTION tenant_guard.open_opening_file(UUID, UUID);
RESET ROLE;

DROP TRIGGER accounting_entries_opening ON private.accounting_entries;
DROP TRIGGER accounting_native_decisions_opening ON private.accounting_native_decisions;
DROP FUNCTION private.accounting_opening_complete();
DROP INDEX private.accounting_entries_one_opening_idx;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_books(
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
  v_books RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'state', v_books.state,
    'kind', v_books.kind,
    'effective_from', v_books.effective_from,
    'today', (
      SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
        FROM public.legal_entities AS le
       WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
    ),
    'earlier_activity', private.accounting_earlier_activity(
      v_ctx.tenant_id, v_entity, (
        SELECT p.opening_date FROM private.accounting_native_preparations AS p
         WHERE p.tenant_id = v_ctx.tenant_id
           AND p.legal_entity_id = v_entity
           AND p.preparation = v_books.native_preparation
      )),
    'refusal', private.native_books_refusal(v_ctx.tenant_id, v_entity),
    'can_start', private.native_books_can_start(v_ctx.tenant_id, v_entity),
    'attestation', pg_catalog.jsonb_build_object(
      'text', private.native_books_attestation(),
      'sha256', pg_catalog.encode(pg_catalog.sha256(
        pg_catalog.convert_to(private.native_books_attestation(), 'UTF8')), 'hex')
    ),
    'preparations', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'preparation', p.preparation,
                 'content', p.content::JSONB,
                 'content_sha256', p.content_sha256,
                 'attested_at', p.attested_at,
                 'attested_by_name', NULLIF(
                   private.profile_display_name(p.attested_by), p.attested_by::TEXT),
                 'waiting_for', CASE WHEN d.outcome IS NULL
                   THEN private.native_books_waiting_for(
                     v_ctx.tenant_id, v_entity, p.preparation, v_ctx.actor_id)
                   ELSE ARRAY[]::TEXT[] END,
                 'decision', CASE WHEN d.outcome IS NOT NULL
                   THEN pg_catalog.jsonb_build_object(
                     'outcome', d.outcome,
                     'reason', d.reason,
                     'decided_at', d.decided_at,
                     'decided_by_name', NULLIF(
                       private.profile_display_name(d.decided_by), d.decided_by::TEXT)
                   ) END
               ) ORDER BY p.preparation DESC
             ), '[]'::JSONB)
        FROM private.accounting_native_preparations AS p
        LEFT JOIN private.accounting_native_decisions AS d
          ON d.tenant_id = p.tenant_id
         AND d.legal_entity_id = p.legal_entity_id
         AND d.preparation = p.preparation
       WHERE p.tenant_id = v_ctx.tenant_id
         AND p.legal_entity_id = v_entity
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_accounting_books(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_books(UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.prepare_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_preparation BIGINT,
  p_answers JSONB,
  p_attested BOOLEAN,
  p_attestation_sha256 TEXT,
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
  v_entity UUID;
  v_problem TEXT;
  v_last private.accounting_native_preparations;
  v_opening RECORD;
  v_digest TEXT;
  v_today DATE;
  v_year_start DATE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_expected_preparation IS NULL
     OR p_attestation_sha256 IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'native_books_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_last
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.command_id = p_command_id;

  IF FOUND THEN
    IF (v_last.attested_by = v_ctx.actor_id
        AND v_last.legal_entity_id = v_entity
        AND v_last.preparation = p_expected_preparation + 1
        AND v_last.content::JSONB -> 'answers' = p_answers
        AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
              v_last.content::JSONB ->> 'attestation', 'UTF8')), 'hex') = p_attestation_sha256
        AND p_attested) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'preparation', v_last.preparation
    );
  END IF;

  SELECT * INTO v_last
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
   ORDER BY p.preparation DESC
   LIMIT 1;

  IF p_expected_preparation <> COALESCE(v_last.preparation, 0)
     OR p_attestation_sha256 <> pg_catalog.encode(pg_catalog.sha256(
          pg_catalog.convert_to(private.native_books_attestation(), 'UTF8')), 'hex') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_problem := private.native_books_refusal(v_ctx.tenant_id, v_entity);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  ELSIF v_last.preparation IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM private.accounting_native_decisions AS d
     WHERE d.tenant_id = v_ctx.tenant_id
       AND d.legal_entity_id = v_entity
       AND d.preparation = v_last.preparation
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'preparation_open');
  END IF;

  SELECT * INTO v_opening
    FROM private.native_books_opening(v_entity, p_answers);

  IF v_opening.problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_opening.problem);
  END IF;

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity;

  v_year_start := pg_catalog.make_date(
    EXTRACT(YEAR FROM v_today)::INTEGER,
    (p_answers ->> 'fiscal_year_first_month')::INTEGER, 1);

  IF v_year_start > v_today THEN
    v_year_start := (v_year_start - INTERVAL '1 year')::DATE;
  END IF;

  IF v_opening.opening_date NOT IN (
    v_year_start, (v_year_start + INTERVAL '1 year')::DATE
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused', 'reason', 'opening_date_not_offered');
  ELSIF p_attested IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'attestation_missing');
  END IF;

  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_opening.content, 'UTF8')), 'hex');

  INSERT INTO private.accounting_native_preparations (
    tenant_id, legal_entity_id, preparation, fiscal_year_first_month, opening_date,
    content, content_sha256, attested_at, attested_by, attested_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_expected_preparation + 1,
    (p_answers ->> 'fiscal_year_first_month')::INTEGER, v_opening.opening_date,
    v_opening.content, v_digest, pg_catalog.clock_timestamp(), v_ctx.actor_id,
    v_ctx.assignment_id, p_command_id
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'native_books_prepared', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'preparation', p_expected_preparation + 1,
      'content_sha256', v_digest,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preparation', p_expected_preparation + 1
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.prepare_native_books(UUID, UUID, BIGINT, JSONB, BOOLEAN, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.prepare_native_books(UUID, UUID, BIGINT, JSONB, BOOLEAN, TEXT, UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.approve_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_content_sha256 TEXT,
  p_accepted BOOLEAN,
  p_reason TEXT,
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
  v_entity UUID;
  v_problem TEXT;
  v_reason TEXT;
  v_open private.accounting_native_preparations;
  v_decision private.accounting_native_decisions;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_preparation IS NULL
     OR p_content_sha256 IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'native_books_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_decision
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.command_id = p_command_id;

  IF FOUND THEN
    IF (v_decision.decided_by = v_ctx.actor_id
        AND v_decision.legal_entity_id = v_entity
        AND v_decision.preparation = p_preparation
        AND v_decision.outcome = 'approved'
        AND v_decision.reason = v_reason
        AND v_decision.content_sha256 = p_content_sha256
        AND p_accepted) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'preparation', v_decision.preparation
    );
  END IF;

  SELECT * INTO v_open
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = p_preparation
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_native_decisions AS d
        WHERE d.tenant_id = p.tenant_id
          AND d.legal_entity_id = p.legal_entity_id
          AND d.preparation = p.preparation
     );

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  IF v_open.content_sha256 <> p_content_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF p_accepted IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'acceptance_missing');
  ELSIF v_reason IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_missing');
  ELSIF pg_catalog.char_length(v_reason) > 500 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_too_long');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(v_ctx.tenant_id::TEXT, 2896)
  );

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || v_ctx.tenant_id::TEXT, 0)
  );

  v_problem := (private.native_books_waiting_for(
    v_ctx.tenant_id, v_entity, p_preparation, v_ctx.actor_id))[1];

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.accounting_native_decisions (
    tenant_id, legal_entity_id, preparation, outcome, content_sha256, reason,
    decided_at, decided_by, decided_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_preparation, 'approved', v_open.content_sha256, v_reason,
    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );

  INSERT INTO private.accounting_destinations (
    tenant_id, legal_entity_id, sequence, kind, effective_from,
    native_preparation, native_outcome
  )
  VALUES (
    v_ctx.tenant_id, v_entity, 1, 'core_ledger', v_now, p_preparation, 'approved'
  );

  INSERT INTO private.accounting_accounts (
    tenant_id, legal_entity_id, native_preparation, account_id, account_role,
    number, name, revision, changed_at, changed_by
  )
  SELECT v_ctx.tenant_id, v_entity, p_preparation, pg_catalog.gen_random_uuid(),
         c.account ->> 'account_role', c.account ->> 'number', c.account ->> 'name',
         1, v_now, v_ctx.actor_id
    FROM pg_catalog.jsonb_array_elements(v_open.content::JSONB #> '{answers,chart}') AS c(account);

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'native_books_approved', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'preparation', p_preparation,
      'content_sha256', v_open.content_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preparation', p_preparation
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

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
DECLARE
  v_before DATE := COALESCE(p_dated_before, 'infinity'::DATE);
  v_zone TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_earlier_activity: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');

  RETURN ARRAY(
    SELECT k.kind
      FROM (VALUES
        (1, 'gifts', EXISTS (
           SELECT 1 FROM public.posted_gifts AS g
            WHERE g.tenant_id = p_tenant_id
              AND g.legal_entity_id = p_legal_entity_id
              AND g.gift_date < v_before
         ) OR EXISTS (
           SELECT 1 FROM public.staged_gifts AS s
            WHERE s.tenant_id = p_tenant_id
              AND COALESCE(s.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND s.status <> 'failed'
              AND COALESCE(s.gift_date,
                    (COALESCE(s.paid_at, s.created_at) AT TIME ZONE v_zone)::DATE) < v_before
         ) OR EXISTS (
           SELECT 1 FROM public.donations AS d
            WHERE d.tenant_id = p_tenant_id
              AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND COALESCE(d.status, '') NOT IN ('pending', 'failed', 'abandoned')
              AND d.gift_date < v_before
         ) OR EXISTS (
           -- A case found by the comparison with the provider reports money
           -- received, except the one that says the provider has no payment.
           SELECT 1
             FROM public.payment_event_cases AS c
             LEFT JOIN public.stripe_connect_events AS e
               ON e.tenant_id = c.tenant_id AND e.id = c.event_id
            WHERE c.tenant_id = p_tenant_id
              AND COALESCE(c.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND CASE c.provenance
                    WHEN 'event' THEN e.event_type = 'payment_intent.succeeded'
                    ELSE c.kind <> 'effect_missing_at_provider'
                  END
              AND (COALESCE(
                    e.event_created_at,
                    CASE
                      WHEN pg_catalog.jsonb_typeof(c.provider_object -> 'paid_at') = 'number'
                       AND (c.provider_object ->> 'paid_at') ~ '^[1-9][0-9]{0,10}$'
                      THEN pg_catalog.to_timestamp((c.provider_object ->> 'paid_at')::DOUBLE PRECISION)
                    END,
                    c.created_at) AT TIME ZONE v_zone)::DATE < v_before
         ) OR EXISTS (
           SELECT 1
             FROM public.recurring_invoice_cases AS c
             JOIN public.recurring_invoices AS i
               ON i.tenant_id = c.tenant_id AND i.id = c.inv_row_id
             JOIN public.recurring_groups AS r
               ON r.tenant_id = i.tenant_id AND r.id = i.group_id
             JOIN public.stripe_connect_events AS e
               ON e.tenant_id = c.tenant_id AND e.id = c.event_id
            WHERE c.tenant_id = p_tenant_id
              AND c.paid_cents > 0
              AND r.legal_entity_id = p_legal_entity_id
              AND (private.staged_gift_paid_at(e.tenant_id, NULL, e.stripe_event_id, NULL)
                    AT TIME ZONE v_zone)::DATE < v_before
         ) OR EXISTS (
           SELECT 1
             FROM public.stripe_connect_events AS e
             LEFT JOIN public.donations AS d
               ON d.tenant_id = e.tenant_id
              AND d.id = CASE
                    WHEN pg_catalog.pg_input_is_valid(e.processing_outcome ->> 'donation_id', 'uuid')
                    THEN (e.processing_outcome ->> 'donation_id')::UUID
                  END
            WHERE e.tenant_id = p_tenant_id
              AND e.event_type = 'payment_intent.succeeded'
              AND e.processing_status = 'processed'
              AND e.processing_outcome ->> 'effect' = 'succeeded'
              AND e.processing_outcome ->> 'outcome' IS DISTINCT FROM 'applied'
              AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND (e.event_created_at AT TIME ZONE v_zone)::DATE < v_before
         )),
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

ALTER FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_books_opening(
  p_legal_entity_id UUID,
  p_answers JSONB,
  OUT content TEXT,
  OUT opening_date DATE,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_month INTEGER;
BEGIN
  IF (pg_catalog.jsonb_typeof(p_answers) = 'object') IS NOT TRUE
     OR (SELECT pg_catalog.array_agg(k.name ORDER BY k.name COLLATE "C")
           FROM pg_catalog.jsonb_object_keys(p_answers) AS k(name)
        ) IS DISTINCT FROM ARRAY[
          'basis', 'chart', 'currency', 'field_offices', 'fiscal_year_first_month',
          'foreign_items', 'opening_date', 'outside_books'
        ]
     OR (p_answers -> 'outside_books' IN ('"none"', '"exist"')
         AND p_answers -> 'basis' IN ('"accrual"', '"other"')
         AND p_answers -> 'currency' IN ('"usd"', '"other"')
         AND p_answers -> 'foreign_items' IN ('"none"', '"exist"')
         AND p_answers -> 'field_offices' IN ('"none"', '"all_usd"', '"not_confirmed"')
         AND p_answers ->> 'fiscal_year_first_month' ~ '^([1-9]|1[0-2])$'
         AND pg_catalog.jsonb_typeof(p_answers -> 'fiscal_year_first_month') = 'number'
         AND pg_catalog.jsonb_typeof(p_answers -> 'opening_date') = 'string'
         AND p_answers ->> 'opening_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         AND pg_catalog.pg_input_is_valid(p_answers ->> 'opening_date', 'date')) IS NOT TRUE
  THEN
    problem := 'answers_malformed';
    RETURN;
  END IF;

  problem := CASE
    WHEN p_answers ->> 'outside_books' = 'exist' THEN 'existing_books'
    WHEN p_answers ->> 'basis' = 'other' THEN 'basis_not_accrual'
    WHEN p_answers ->> 'currency' = 'other' THEN 'currency_not_usd'
    WHEN p_answers ->> 'foreign_items' = 'exist' THEN 'foreign_items'
    WHEN p_answers ->> 'field_offices' = 'not_confirmed' THEN 'field_office_not_confirmed'
  END;

  IF problem IS NOT NULL THEN
    RETURN;
  END IF;

  problem := private.accounting_chart_problem(p_answers -> 'chart');

  IF problem IS NOT NULL THEN
    RETURN;
  END IF;

  v_month := (p_answers ->> 'fiscal_year_first_month')::INTEGER;
  opening_date := (p_answers ->> 'opening_date')::DATE;

  IF EXTRACT(DAY FROM opening_date) <> 1 OR EXTRACT(MONTH FROM opening_date) <> v_month THEN
    problem := 'opening_date_not_fiscal_year_start';
    RETURN;
  END IF;

  content := pg_catalog.jsonb_build_object(
    'rules_version', 1,
    'legal_entity_id', p_legal_entity_id,
    'path', 'from_nothing',
    'opening', 'zero',
    'answers', p_answers,
    'earlier_activity', pg_catalog.jsonb_build_object(
      'gifts', 'none', 'deposits', 'none', 'field_accounts', 'none',
      'releases', 'none', 'books', 'none'
    ),
    'limits', pg_catalog.jsonb_build_array(
      'no_move_from_native_books_yet', 'no_year_close_with_offline_gifts_yet'
    ),
    'attestation', private.native_books_attestation(),
    'acceptance', 'I have the authority to approve this for our organization. I confirm that '
      'the statement above is true, and I approve that these books open at zero on that date.'
  )::TEXT;
END;
$$;

ALTER FUNCTION private.native_books_opening(UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_opening(UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_opening(UUID, JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_books_waiting_for(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_approver UUID
)
RETURNS TEXT[]
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.array_remove(ARRAY[
           private.native_books_refusal(p_tenant_id, p_legal_entity_id),
           CASE WHEN p.content IS DISTINCT FROM (
             SELECT o.content
               FROM private.native_books_opening(
                 p_legal_entity_id, p.content::JSONB -> 'answers') AS o
           ) THEN 'preparation_out_of_date' END,
           CASE WHEN p.opening_date > (
             SELECT (pg_catalog.clock_timestamp()
                     AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
               FROM public.legal_entities AS le
              WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
           ) THEN 'opening_date_not_reached' END,
           CASE WHEN p.attested_by = p_approver AND EXISTS (
             SELECT 1 FROM public.contribution_approval_policies AS c
              WHERE c.tenant_id = p_tenant_id
                AND c.ownership_mode = 'separation_of_duties'
           ) THEN 'second_person_needed' END,
           (SELECT CASE
                     WHEN pg_catalog.jsonb_exists(
                       v.content::JSONB -> 'choices', 'native_books') IS NOT TRUE
                       THEN 'policy_not_confirmed'
                     WHEN (v.content::JSONB #>> '{choices,native_books,operations_in_usd}'
                           = 'confirmed') IS NOT TRUE
                       THEN 'policy_usd_not_confirmed'
                   END
              FROM (SELECT 1) AS asked
              LEFT JOIN private.accounting_policy_in_force(
                p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v ON TRUE),
           CASE WHEN private.native_books_can_start(p_tenant_id, p_legal_entity_id) IS NOT TRUE
             THEN 'books_not_usable_yet' END
         ], NULL)
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_preparation;
$$;

ALTER FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_role_problem(p_account_role TEXT, p_origin TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN p_account_role IN ('net_assets_without_donor_restrictions',
                                   'net_assets_with_donor_restrictions') THEN
             CASE WHEN p_origin <> 'opening' THEN 'net_assets_account' END
           WHEN p_origin <> 'by_hand' THEN NULL
           WHEN p_account_role IN ('bank', 'other_asset', 'property_and_equipment',
                                   'accumulated_depreciation', 'accrued_expense',
                                   'other_liability', 'other_income', 'expense') THEN NULL
           WHEN p_account_role IN ('payable', 'organization_card') THEN 'control_account'
           WHEN p_account_role IN ('contribution_income', 'refund', 'dispute',
                                   'gift_in_kind_income', 'promise_receivable',
                                   'conditional_gift_liability', 'agent_gift_liability')
             THEN 'gift_account'
           WHEN p_account_role IN ('due_from_other_funds', 'due_to_other_funds')
             THEN 'fund_loan_account'
           WHEN p_account_role = 'release_from_restriction' THEN 'restriction_release_account'
           ELSE 'processor_account'
         END;
$$;

ALTER FUNCTION private.native_entry_role_problem(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_role_problem(TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_role_problem(TEXT, TEXT) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_request(p_entry JSONB)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  c_uuid CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_cents CONSTANT TEXT := '^[1-9][0-9]{0,12}$';
  v_valid BOOLEAN;
BEGIN
  v_valid := pg_catalog.jsonb_typeof(p_entry) = 'object';

  IF v_valid THEN
    v_valid := p_entry - ARRAY['entry_date', 'entry_kind', 'reason', 'reference',
                               'correction', 'corrects_entry_id', 'posting_intent_id',
                               'lines'] = '{}'::JSONB
      AND p_entry ->> 'entry_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND p_entry ->> 'entry_kind' IN ('ordinary', 'adjusting', 'reconciling', 'release')
      AND (p_entry ->> 'posting_intent_id' ~ c_uuid) IS NOT FALSE
      AND COALESCE(pg_catalog.jsonb_typeof(p_entry -> 'reason'), 'null') IN ('string', 'null')
      AND COALESCE(pg_catalog.jsonb_typeof(p_entry -> 'reference'), 'null') IN ('string', 'null')
      AND CASE p_entry ->> 'correction'
            WHEN 'reversal' THEN p_entry ->> 'corrects_entry_id' ~ c_uuid
              AND p_entry ->> 'lines' IS NULL
            WHEN 'adjustment' THEN p_entry ->> 'corrects_entry_id' ~ c_uuid
              AND pg_catalog.jsonb_typeof(p_entry -> 'lines') = 'array'
            ELSE p_entry ->> 'correction' IS NULL
              AND p_entry ->> 'corrects_entry_id' IS NULL
              AND pg_catalog.jsonb_typeof(p_entry -> 'lines') = 'array'
          END;
  END IF;

  IF v_valid AND p_entry ->> 'correction' IS DISTINCT FROM 'reversal' THEN
    v_valid := pg_catalog.jsonb_array_length(p_entry -> 'lines') <= 200
      AND NOT EXISTS (
        SELECT 1
          FROM pg_catalog.jsonb_array_elements(p_entry -> 'lines') AS l(line)
         WHERE (CASE WHEN pg_catalog.jsonb_typeof(l.line) = 'object' THEN
                  l.line - ARRAY['account_id', 'account_role', 'debit_amount', 'credit_amount',
                                 'fund_id', 'donor_restriction', 'expense_function',
                                 'activity_region'] = '{}'::JSONB
                  AND (l.line ->> 'account_id' ~ c_uuid) IS NOT FALSE
                  AND COALESCE(l.line ->> 'account_id', l.line ->> 'account_role') IS NOT NULL
                  AND l.line ->> 'fund_id' ~ c_uuid
                  AND (l.line ->> 'debit_amount' ~ c_cents) IS NOT FALSE
                  AND (l.line ->> 'credit_amount' ~ c_cents) IS NOT FALSE
                  AND pg_catalog.num_nonnulls(
                        l.line ->> 'debit_amount', l.line ->> 'credit_amount') = 1
                  AND (l.line ->> 'donor_restriction' IN (
                        'with_donor_restrictions', 'without_donor_restrictions',
                        'not_applicable')) IS NOT FALSE
                  AND (pg_catalog.num_nonnulls(
                         l.line ->> 'expense_function', l.line ->> 'activity_region') = 0
                       OR private.native_expense_problems(
                         'expense',
                         COALESCE(l.line ->> 'expense_function', 'program'),
                         COALESCE(l.line ->> 'activity_region', 'united_states')) = '{}')
                END) IS NOT TRUE
      );
  END IF;

  IF v_valid IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'entry_date', (p_entry ->> 'entry_date')::DATE,
    'entry_kind', p_entry ->> 'entry_kind',
    'reason', CASE WHEN p_entry ->> 'reason' ~ '[^[:space:]]'
      THEN pg_catalog.btrim(p_entry ->> 'reason', E' \t\r\n') END,
    'reference', CASE WHEN p_entry ->> 'reference' ~ '[^[:space:]]'
      THEN pg_catalog.btrim(p_entry ->> 'reference', E' \t\r\n') END,
    'correction', p_entry ->> 'correction',
    'corrects_entry_id', p_entry ->> 'corrects_entry_id',
    'posting_intent_id', p_entry ->> 'posting_intent_id',
    'lines', CASE WHEN p_entry ->> 'correction' IS DISTINCT FROM 'reversal' THEN (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'ordinal', l.ordinal,
                 'account_id', l.line ->> 'account_id',
                 'account_role', l.line ->> 'account_role',
                 'debit_amount', (l.line ->> 'debit_amount')::BIGINT,
                 'credit_amount', (l.line ->> 'credit_amount')::BIGINT,
                 'fund_id', l.line ->> 'fund_id',
                 'donor_restriction', l.line ->> 'donor_restriction',
                 'expense_function', l.line ->> 'expense_function',
                 'activity_region', l.line ->> 'activity_region')
               ORDER BY l.ordinal), '[]'::JSONB)
        FROM pg_catalog.jsonb_array_elements(p_entry -> 'lines')
          WITH ORDINALITY AS l(line, ordinal)
    ) END
  );
END;
$$;

ALTER FUNCTION private.native_entry_request(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_request(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_request(JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_check(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_origin TEXT,
  p_person tenant_guard.command_context,
  p_request JSONB,
  OUT refusals JSONB,
  OUT entry private.accounting_entries,
  OUT lines JSONB,
  OUT basis_sha256 TEXT
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_gate RECORD;
  v_taken RECORD;
  v_line RECORD;
  v_original private.accounting_entries;
  v_next UUID;
  v_found JSONB[] := ARRAY[]::JSONB[];
  v_problem TEXT;
  v_role TEXT;
  v_account UUID;
  v_asked JSONB;
  v_retired BOOLEAN;
  v_settles BOOLEAN;
  v_restrictions TEXT[];
  v_restriction TEXT;
  v_key TEXT;
  v_rule JSONB;
  v_rules JSONB := '{}'::JSONB;
BEGIN
  refusals := '[]'::JSONB;
  lines := '[]'::JSONB;

  IF (p_origin = 'by_hand' AND p_request ->> 'entry_kind' = 'release')
     OR (p_origin <> 'source_fact' AND p_request ->> 'posting_intent_id' IS NOT NULL) THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );
  IF p_origin = 'by_hand' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended(p_tenant_id::TEXT, 2896)
    );
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_gate
    FROM private.native_period_admission(
      p_tenant_id, p_legal_entity_id, (p_request ->> 'entry_date')::DATE,
      p_request ->> 'entry_kind', p_person, p_request ->> 'reason');

  IF v_gate.status = 'books_not_native' THEN
    refusals := '[{"reason": "books_not_started"}]'::JSONB;
    RETURN;
  END IF;

  entry.tenant_id := p_tenant_id;
  entry.legal_entity_id := p_legal_entity_id;
  entry.native_preparation := v_gate.native_preparation;
  entry.origin := p_origin;
  entry.entry_kind := p_request ->> 'entry_kind';
  entry.entry_date := (p_request ->> 'entry_date')::DATE;
  entry.currency := 'usd';
  entry.reason := p_request ->> 'reason';
  entry.reference := p_request ->> 'reference';
  entry.correction := p_request ->> 'correction';
  entry.corrects_entry_id := (p_request ->> 'corrects_entry_id')::UUID;
  entry.posting_intent_id := (p_request ->> 'posting_intent_id')::UUID;
  entry.request_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(p_request::TEXT, 'UTF8')), 'hex');

  v_problem := CASE
    WHEN entry.reason IS NULL
      AND (p_origin <> 'source_fact' OR (p_person).actor_id IS NOT NULL) THEN 'reason_missing'
    WHEN pg_catalog.char_length(entry.reason) > 500 THEN 'reason_too_long'
    WHEN entry.reason ~ '[[:cntrl:]]' THEN 'reason_malformed'
  END;
  v_found := pg_catalog.array_append(
    v_found, pg_catalog.jsonb_build_object('reason', v_problem));

  v_problem := CASE
    WHEN pg_catalog.char_length(entry.reference) > 100 THEN 'reference_too_long'
    WHEN entry.reference ~ '[[:cntrl:]]' THEN 'reference_malformed'
  END;
  v_found := pg_catalog.array_append(
    v_found, pg_catalog.jsonb_build_object('reason', v_problem));

  v_problem := CASE
    WHEN p_origin = 'by_hand' AND entry.entry_date > (
      SELECT (pg_catalog.clock_timestamp()
              AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
        FROM public.legal_entities AS le
       WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
    ) THEN 'date_in_future'
    WHEN v_gate.status <> 'admitted' THEN v_gate.status
  END;
  v_found := pg_catalog.array_append(
    v_found, pg_catalog.jsonb_build_object('reason', v_problem));

  IF entry.corrects_entry_id IS NOT NULL THEN
    SELECT * INTO v_original
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = v_gate.native_preparation
       AND e.id = entry.corrects_entry_id;

    SELECT e.id INTO v_next
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.corrects_entry_id = v_original.id;

    v_found := pg_catalog.array_append(v_found, CASE
      WHEN v_original.id IS NULL THEN '{"reason": "entry_unknown"}'::JSONB
      WHEN p_origin = 'by_hand' AND v_original.origin = 'source_fact'
        THEN '{"reason": "entry_from_source"}'::JSONB
      WHEN v_next IS NOT NULL THEN pg_catalog.jsonb_build_object(
        'reason', 'entry_already_corrected', 'entry_id', v_next)
      WHEN entry.correction = 'reversal' AND entry.entry_date < v_original.entry_date
        THEN '{"reason": "reversal_before_original"}'::JSONB
    END);
  END IF;

  v_asked := CASE WHEN entry.correction = 'reversal'
    THEN private.native_entry_reversed_lines(p_tenant_id, v_original.id)
    ELSE p_request -> 'lines' END;

  FOR v_line IN
    SELECT l.*
      FROM pg_catalog.jsonb_to_recordset(v_asked) AS l(ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
             credit_amount BIGINT, fund_id UUID, donor_restriction TEXT,
             expense_function TEXT, activity_region TEXT)
     ORDER BY l.ordinal
  LOOP
    v_role := v_line.account_role;
    v_account := v_line.account_id;
    v_restriction := v_line.donor_restriction;
    v_settles := FALSE;

    IF v_account IS NOT NULL THEN
      SELECT a.account_role, a.retired_at IS NOT NULL INTO v_role, v_retired
        FROM private.accounting_accounts AS a
       WHERE a.tenant_id = p_tenant_id
         AND a.legal_entity_id = p_legal_entity_id
         AND a.native_preparation = v_gate.native_preparation
         AND a.account_id = v_account
         AND a.account_role = COALESCE(v_line.account_role, a.account_role);

      IF v_retired THEN
        SELECT entry.correction IS NOT DISTINCT FROM 'reversal'
               OR COALESCE((
                 SELECT (pg_catalog.sum(m.net) <= 0
                         AND pg_catalog.bool_and(m.settles) FILTER (WHERE m.net < 0))
                        OR (pg_catalog.sum(m.net) >= 0
                            AND pg_catalog.bool_and(m.settles) FILTER (WHERE m.net > 0))
                   FROM (
                     SELECT asked.net,
                            COALESCE(asked.net * held.net < 0
                              AND pg_catalog.abs(asked.net) <= pg_catalog.abs(held.net),
                              FALSE) AS settles
                       FROM (
                         SELECT l.expense_function,
                                pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) AS net
                           FROM pg_catalog.jsonb_to_recordset(v_asked) AS l(
                             account_id UUID, debit_amount BIGINT, credit_amount BIGINT,
                             fund_id UUID, expense_function TEXT, activity_region TEXT)
                          WHERE l.account_id = v_account
                            AND l.fund_id = v_line.fund_id
                            AND l.activity_region IS NOT DISTINCT FROM v_line.activity_region
                          GROUP BY l.expense_function
                       ) AS asked
                       CROSS JOIN LATERAL (
                         SELECT pg_catalog.sum(COALESCE(o.debit_amount, -o.credit_amount)) AS net
                           FROM private.accounting_entry_lines AS o
                          WHERE o.tenant_id = p_tenant_id
                            AND o.account_id = v_account
                            AND o.fund_id = v_line.fund_id
                            AND o.activity_region IS NOT DISTINCT FROM v_line.activity_region
                            AND o.expense_function IS NOT DISTINCT FROM asked.expense_function
                       ) AS held
                   ) AS m
               ), FALSE)
          INTO v_settles;
      END IF;
    END IF;

    v_key := pg_catalog.jsonb_build_array(
      v_role, v_account, v_settles, v_line.expense_function, v_line.activity_region)::TEXT;
    v_rule := v_rules -> v_key;

    IF v_rule IS NULL THEN
      v_problem := CASE WHEN v_role IS NULL THEN 'account_unknown'
        ELSE private.native_entry_role_problem(v_role, p_origin) END;
      v_rule := pg_catalog.jsonb_build_object(
        'restrictions', (
          SELECT pg_catalog.to_jsonb(r.donor_restrictions)
            FROM private.accounting_account_roles() AS r
           WHERE r.account_role = v_role
        ),
        'expense_problems', CASE WHEN v_problem IS NULL
          THEN pg_catalog.to_jsonb(private.native_expense_problems(
            v_role, v_line.expense_function, v_line.activity_region))
          ELSE '[]'::JSONB END);

      IF v_problem IS NULL THEN
        SELECT * INTO v_taken
          FROM private.native_posting_admission(
            p_tenant_id, p_legal_entity_id, v_role, v_account, v_settles,
            CASE WHEN v_line.activity_region <> 'united_states'
                      AND entry.correction IS DISTINCT FROM 'reversal'
              THEN ARRAY['foreign_activity_location'] ELSE ARRAY[]::TEXT[] END);

        IF v_taken.status = 'admitted' THEN
          v_account := v_taken.account_id;
          entry.policy_version := v_taken.policy_version;
          entry.policy_sha256 := v_taken.content_sha256;
        ELSE
          v_problem := CASE
            WHEN v_taken.waits_for = ARRAY['foreign_activity_location']
              THEN 'activity_rule_not_decided'
            ELSE v_taken.status
          END;
        END IF;
      END IF;

      v_rule := v_rule || pg_catalog.jsonb_build_object(
        'problem', v_problem, 'account_id', v_account);
      v_rules := v_rules || pg_catalog.jsonb_build_object(v_key, v_rule);
    END IF;

    v_problem := v_rule ->> 'problem';
    v_account := (v_rule ->> 'account_id')::UUID;

    v_found := pg_catalog.array_append(v_found, CASE
      WHEN v_problem IN ('policy_not_confirmed', 'policy_choice_not_decided')
        THEN pg_catalog.jsonb_build_object('reason', v_problem)
      ELSE pg_catalog.jsonb_build_object('reason', v_problem, 'line', v_line.ordinal)
    END);

    v_restrictions := CASE WHEN v_rule ->> 'restrictions' IS NOT NULL THEN ARRAY(
      SELECT pg_catalog.jsonb_array_elements_text(v_rule -> 'restrictions')) END;

    IF v_restriction IS NULL AND pg_catalog.cardinality(v_restrictions) = 1 THEN
      v_restriction := v_restrictions[1];
    ELSIF (v_restriction = ANY (v_restrictions)) IS NOT TRUE AND v_restrictions IS NOT NULL THEN
      v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
        'reason', 'restriction_needed', 'line', v_line.ordinal));
    END IF;

    v_found := v_found || ARRAY(
      SELECT pg_catalog.jsonb_build_object('reason', e.reason, 'line', v_line.ordinal)
        FROM pg_catalog.jsonb_array_elements_text(v_rule -> 'expense_problems')
          WITH ORDINALITY AS e(reason, place)
       ORDER BY e.place
    );

    IF NOT EXISTS (
      SELECT 1 FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.legal_entity_id = p_legal_entity_id
         AND f.id = v_line.fund_id
         AND f.fund_kind <> 'missionary'
         AND (p_origin <> 'by_hand' OR f.fund_kind <> 'system')
    ) THEN
      v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
        'reason', 'fund_unknown', 'line', v_line.ordinal));
    END IF;

    lines := lines || pg_catalog.jsonb_build_object(
      'ordinal', v_line.ordinal,
      'account_id', v_account,
      'account_role', v_role,
      'debit_amount', v_line.debit_amount,
      'credit_amount', v_line.credit_amount,
      'fund_id', v_line.fund_id,
      'donor_restriction', v_restriction,
      'expense_function', v_line.expense_function,
      'activity_region', v_line.activity_region);
  END LOOP;

  IF lines = '[]'::JSONB AND entry.correction IS DISTINCT FROM 'reversal' THEN
    v_found := pg_catalog.array_append(v_found, '{"reason": "lines_missing"}'::JSONB);
  END IF;

  v_found := v_found || ARRAY(
    SELECT pg_catalog.jsonb_build_object('reason', 'fund_unbalanced', 'fund_id', l.fund_id)
      FROM pg_catalog.jsonb_to_recordset(lines)
        AS l(ordinal INTEGER, debit_amount BIGINT, credit_amount BIGINT, fund_id UUID)
     GROUP BY l.fund_id
    HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0
     ORDER BY pg_catalog.min(l.ordinal)
  );

  SELECT GREATEST(pg_catalog.sum(l.debit_amount), pg_catalog.sum(l.credit_amount))
    INTO entry.amount
    FROM pg_catalog.jsonb_to_recordset(lines) AS l(debit_amount BIGINT, credit_amount BIGINT);

  IF p_origin = 'by_hand' AND EXISTS (
    SELECT 1 FROM public.contribution_approval_policies AS a
     WHERE a.tenant_id = p_tenant_id
       AND (a.ownership_mode = 'separation_of_duties'
            OR entry.amount > a.second_approver_amount_cents)
  ) THEN
    v_found := pg_catalog.array_append(v_found, '{"reason": "second_person_needed"}'::JSONB);
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(d.refusal ORDER BY d.place), '[]'::JSONB)
    INTO refusals
    FROM (
      SELECT f.refusal, pg_catalog.min(f.place) AS place
        FROM pg_catalog.unnest(v_found) WITH ORDINALITY AS f(refusal, place)
       WHERE f.refusal ->> 'reason' IS NOT NULL
       GROUP BY f.refusal
    ) AS d;

  IF p_origin = 'source_fact' THEN
    RETURN;
  END IF;

  basis_sha256 := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'content', private.native_entry_content(entry, lines),
      'period_state', v_gate.period_state,
      'period_change', (
        SELECT pg_catalog.max(c.sequence)
          FROM private.accounting_period_changes AS c
         WHERE c.tenant_id = p_tenant_id
           AND c.legal_entity_id = p_legal_entity_id
           AND c.native_preparation = v_gate.native_preparation
           AND c.period_start = v_gate.period_start
      ),
      'accounts', (
        SELECT pg_catalog.jsonb_object_agg(a.account_id, a.revision)
          FROM private.accounting_accounts AS a
         WHERE a.tenant_id = p_tenant_id
           AND a.legal_entity_id = p_legal_entity_id
           AND a.account_id IN (
             SELECT l.account_id
               FROM pg_catalog.jsonb_to_recordset(lines) AS l(account_id UUID))
      ),
      'funds', (
        SELECT pg_catalog.jsonb_object_agg(f.id, pg_catalog.jsonb_build_array(
                 f.name, f.restriction_class, f.is_active))
          FROM public.funds AS f
         WHERE f.tenant_id = p_tenant_id
           AND f.legal_entity_id = p_legal_entity_id
           AND f.id IN (
             SELECT l.fund_id
               FROM pg_catalog.jsonb_to_recordset(lines) AS l(fund_id UUID))
      )
    )::TEXT, 'UTF8')), 'hex');
END;
$$;

ALTER FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.post_native_entry(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_origin TEXT,
  p_person tenant_guard.command_context,
  p_entry JSONB,
  p_basis_sha256 TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_request JSONB := private.native_entry_request(p_entry);
  v_check RECORD;
  v_entry private.accounting_entries;
BEGIN
  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_origin IN ('by_hand', 'opening', 'source_fact')) IS NOT TRUE
     OR (p_origin <> 'source_fact' AND (p_person).actor_id IS NULL)
     OR (p_origin = 'by_hand' AND p_basis_sha256 IS NULL)
     OR (p_origin = 'source_fact' AND p_basis_sha256 IS NOT NULL) THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_entry
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.command_id = p_command_id;

  IF FOUND THEN
    IF v_entry.legal_entity_id <> p_legal_entity_id
       OR v_entry.origin <> p_origin
       OR v_entry.posted_by IS DISTINCT FROM (p_person).actor_id
       OR v_entry.request_sha256 <> pg_catalog.encode(
            pg_catalog.sha256(pg_catalog.convert_to(v_request::TEXT, 'UTF8')), 'hex') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', p_tenant_id,
      'legal_entity_id', p_legal_entity_id,
      'entry_id', v_entry.id
    );
  END IF;

  SELECT * INTO v_entry
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.posting_intent_id = (v_request ->> 'posting_intent_id')::UUID;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_posted', 'entry_id', v_entry.id);
  END IF;

  SELECT * INTO v_check
    FROM private.native_entry_check(
      p_tenant_id, p_legal_entity_id, p_origin, p_person, v_request);

  IF v_check.refusals <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'reason', v_check.refusals #>> '{0,reason}',
      'refusals', v_check.refusals
    );
  ELSIF v_check.basis_sha256 <> p_basis_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_entry := v_check.entry;
  v_entry.id := pg_catalog.gen_random_uuid();
  v_entry.command_id := p_command_id;
  v_entry.posted_at := pg_catalog.clock_timestamp();
  v_entry.posted_by := (p_person).actor_id;
  v_entry.posted_by_assignment_id := (p_person).assignment_id;
  v_entry.content := private.native_entry_content(v_entry, v_check.lines);
  v_entry.content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_entry.content, 'UTF8')), 'hex');

  INSERT INTO private.accounting_entries SELECT v_entry.*;

  INSERT INTO private.accounting_entry_lines (
    tenant_id, entry_id, ordinal, account_id, account_role, debit_amount,
    credit_amount, fund_id, donor_restriction, expense_function, activity_region
  )
  SELECT p_tenant_id, v_entry.id, l.ordinal, l.account_id, l.account_role, l.debit_amount,
         l.credit_amount, l.fund_id, l.donor_restriction, l.expense_function,
         l.activity_region
    FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(
      ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
      credit_amount BIGINT, fund_id UUID, donor_restriction TEXT, expense_function TEXT,
      activity_region TEXT);

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    p_tenant_id, v_entry.posted_by, 'accounting_entry_posted', 'accounting_entry',
    v_entry.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_entry.posted_by_assignment_id,
      'legal_entity_id', p_legal_entity_id,
      'native_preparation', v_entry.native_preparation,
      'origin', v_entry.origin,
      'entry_kind', v_entry.entry_kind,
      'entry_date', v_entry.entry_date,
      'amount', v_entry.amount,
      'correction', v_entry.correction,
      'corrects_entry_id', v_entry.corrects_entry_id,
      'posting_intent_id', v_entry.posting_intent_id,
      'content_sha256', v_entry.content_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'entry_id', v_entry.id
  );
END;
$$;

ALTER FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID) TO tenant_guard;

DROP FUNCTION private.native_package_findings(UUID, UUID, JSONB);
DROP FUNCTION private.native_package_disputes(UUID, UUID, JSONB);
DROP FUNCTION private.native_opening_lines(JSONB);
DROP FUNCTION private.native_package_lines(JSONB);
DROP FUNCTION private.native_package_problem(JSONB);
DROP FUNCTION private.native_package_attestation(TEXT);
DROP FUNCTION private.native_books_path_refusal(UUID, UUID, BOOLEAN);
DROP FUNCTION private.native_entry_request_within(JSONB, INTEGER);
DROP FUNCTION private.accounting_staged_gifts_left(UUID, UUID, DATE, UUID[]);
DROP FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[]);
DROP FUNCTION private.accounting_gift_changes_unfinished(UUID, UUID, DATE, UUID[]);
DROP FUNCTION private.accounting_gift_changes_since(UUID, UUID, DATE);
DROP FUNCTION private.gift_change_happened_at(public.posted_gift_entries);
DROP FUNCTION private.gift_refund_failed_at(private.gift_refunds);
DROP FUNCTION private.gift_refund_made_at(private.gift_refunds);
DROP FUNCTION private.gift_refund_answers(private.gift_refunds);
DROP FUNCTION private.accounting_gift_disputes(UUID, UUID, DATE);
DROP FUNCTION private.gift_dispute_days(public.gift_disputes);
DROP FUNCTION private.provider_dispute_days(UUID, TEXT, BOOLEAN, TEXT);
DROP FUNCTION private.provider_time(JSONB);
DROP FUNCTION private.accounting_gifts_held(UUID, UUID, DATE, DATE);

DROP TABLE private.accounting_opening_files;
DELETE FROM private.file_kinds WHERE kind = 'opening_evidence';

ALTER TABLE private.accounting_native_decisions
  DROP CONSTRAINT accounting_native_decisions_outcome_check,
  ADD CONSTRAINT accounting_native_decisions_outcome_check
    CHECK (outcome IN ('approved', 'abandoned')),
  DROP CONSTRAINT accounting_native_decisions_reason_check,
  ADD CONSTRAINT accounting_native_decisions_reason_check
    CHECK (reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500),
  ALTER COLUMN reason SET NOT NULL;
COMMENT ON TABLE private.accounting_native_decisions IS 
  'How each preparation of Native books ended: approved or abandoned, once (AL-3702).';
ALTER TABLE private.accounting_native_preparations DROP COLUMN attested;
COMMENT ON TABLE private.accounting_native_preparations IS 
  'What a person attested to open a Legal Entity''s Native books from nothing, one appended row per preparation. It opens nothing (AL-3702).';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');

-- Rollback of 20270357366804_al1091_refunds.sql. Operator use only; the migration runner
-- never applies it. Run it only while that migration is the newest applied and after the
-- application that releases refunds is rolled back. It refuses while an admitted gift, a
-- refund or an entry exists: the entries of refunds could not stay without their intents.
-- It restores the bodies that the migrations before it gave the functions it replaced.
-- An approved opening without an entry loses the tax time zone it kept; a later run of the
-- migration gives it the zone of that moment.
-- Rules that an organization confirmed as version 4 stay stored; the restored code answers
-- rules_unsupported for them until the organization confirms again, and the application
-- from before this change can't read them (POLICY_RULES_VERSIONS in
-- packages/api/src/admin/accounting/answer.ts).

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents, private.accounting_entries
  IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('private.database_identity()') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366840 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents)
     OR EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'the books hold gifts, refunds or entries; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid, jsonb);
DROP FUNCTION public.read_accounting_refund_review(uuid, uuid, date, uuid, jsonb);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  v_text TEXT := pg_catalog.pg_get_functiondef(
    'tenant_guard.approve_native_books(uuid,uuid,bigint,text,boolean,text,uuid,uuid)'::REGPROCEDURE);
  v_change RECORD;
BEGIN
  FOR v_change IN SELECT c.old_text, c.new_text FROM (VALUES
    ($old$  v_posted JSONB;
  v_zone TEXT;
BEGIN
$old$,
     $new$  v_posted JSONB;
BEGIN
$new$),
    ($old$  -- The opening goes by the zone that these checks read, so nobody changes it before the end.
  SELECT COALESCE(le.tax_time_zone, 'UTC') INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
     FOR SHARE;

  -- The approval takes its time before it looks. What Giving records from here on is later, so
  -- the review asks about it.
  v_now := pg_catalog.clock_timestamp();

  -- A refund that Giving is recording right now can have an earlier time, and nobody sees it
  -- before Giving is done. Giving holds its message until then. A message that nobody works on
  -- stops nothing here. The inner block ends with an error on purpose: that lets go of the
  -- messages at once, so Giving never waits for an approval.
  IF pg_catalog.jsonb_exists(v_open.content::JSONB -> 'answers', 'package') THEN
    BEGIN
      PERFORM 1
         FROM public.stripe_connect_events AS e
        WHERE e.tenant_id = v_ctx.tenant_id
          AND e.processing_status = 'deferred'
          AND e.processing_outcome ->> 'outcome' = 'refund_claimed'
          AND COALESCE((
            SELECT d.legal_entity_id FROM public.donations AS d
             WHERE d.tenant_id = e.tenant_id
               AND d.provider_account_ref = e.provider_account_id
               AND d.livemode = e.livemode
               AND d.stripe_payment_intent_id = e.raw_payload #>> '{data,object,payment_intent}'
            ), v_entity) = v_entity
          FOR SHARE OF e NOWAIT;
      RAISE EXCEPTION USING ERRCODE = 'P7001';
    EXCEPTION
      WHEN lock_not_available THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'refused', 'reason', 'gift_changes_unfinished');
      WHEN SQLSTATE 'P7001' THEN
        NULL;
    END;
  END IF;

  v_problem := (private.native_books_waiting_for(
$old$,
     $new$  v_problem := (private.native_books_waiting_for(
$new$),
    ($old$  INSERT INTO private.accounting_native_decisions (
$old$,
     $new$  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.accounting_native_decisions (
$new$),
    ($old$    decided_at, decided_by, decided_by_assignment_id, command_id, tax_time_zone
  )
$old$,
     $new$    decided_at, decided_by, decided_by_assignment_id, command_id
  )
$new$),
    ($old$    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id, v_zone
  );
$old$,
     $new$    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );
$new$)
  ) AS c(old_text, new_text)
  LOOP
    IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_change.old_text, ''))
       <> pg_catalog.length(v_change.old_text) THEN
      RAISE EXCEPTION 'Unexpected tenant_guard.approve_native_books text';
    END IF;

    v_text := pg_catalog.replace(v_text, v_change.old_text, v_change.new_text);
  END LOOP;

  EXECUTE v_text;
END;
$patch$;

DROP FUNCTION tenant_guard.create_accounting_release(uuid, uuid, uuid[], text, text, uuid, uuid, jsonb);
DROP FUNCTION tenant_guard.read_accounting_refund_review(uuid, uuid, date, uuid, jsonb);

CREATE FUNCTION tenant_guard.create_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_ids UUID[],
  p_review_sha256 TEXT,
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
  v_ids UUID[];
  v_release private.accounting_releases;
  v_release_id UUID;
  v_periods DATE[];
  v_candidate RECORD;
  v_gift RECORD;
  v_admitted JSONB;
  v_intents UUID[];
  v_mapped RECORD;
  v_evidence TEXT;
  v_posting RECORD;
  v_posted JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.release');

  v_release_id := pg_catalog.gen_random_uuid();
  v_intents := ARRAY[]::UUID[];

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT u.id ORDER BY u.id) INTO v_ids
    FROM pg_catalog.unnest(p_posted_gift_ids) AS u(id);

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_review_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE
     OR v_ids IS NULL
     OR pg_catalog.array_position(v_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(v_ids) <> pg_catalog.cardinality(p_posted_gift_ids) THEN
    RAISE EXCEPTION 'accounting_release_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(pg_catalog.regexp_replace(
      p_reason, '[[:space:][:cntrl:]]+', ' ', 'g')) END;
  v_problem := CASE
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    WHEN (SELECT p.stopped_by FROM private.accounting_release_part(v_ctx.tenant_id, v_ids) AS p)
         IS NOT NULL THEN 'too_many_gifts'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', v_problem);
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.release');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_intent:' || v_ctx.tenant_id::TEXT, 0)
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

  SELECT * INTO v_release
    FROM private.accounting_releases AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.command_id = p_command_id;

  IF FOUND THEN
    IF (v_release.released_by = v_ctx.actor_id
        AND v_release.legal_entity_id = v_entity
        AND v_release.review_sha256 = p_review_sha256
        AND v_release.reason = v_reason
        AND v_ids = (
          SELECT pg_catalog.array_agg(g.posted_gift_id ORDER BY g.posted_gift_id)
            FROM private.accounting_release_gifts AS g
           WHERE g.tenant_id = v_ctx.tenant_id
             AND g.release_id = v_release.id)) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'release_id', v_release.id,
      'sequence', v_release.sequence
    );
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT
           pg_catalog.date_trunc('month', g.gift_date::TIMESTAMP)::DATE)
    INTO v_periods
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.legal_entity_id = v_entity
     AND g.id = ANY (v_ids);

  IF v_periods IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF pg_catalog.cardinality(v_periods) > 1 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', 'several_months');
  END IF;

  PERFORM private.accounting_source_admission(
    v_ctx.tenant_id, v_entity, 'posted_contributions', 1, 'posted_contribution');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT * INTO v_candidate
    FROM private.accounting_release_candidate(
      v_ctx.tenant_id, v_entity, v_ctx, v_periods[1], v_ids);

  IF v_candidate.blocks <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'blocked', 'reason', v_candidate.blocks -> 0 -> 'reason');
  ELSIF v_candidate.content_sha256 IS DISTINCT FROM p_review_sha256
        OR pg_catalog.jsonb_array_length(v_candidate.gifts) <> pg_catalog.cardinality(v_ids)
        OR EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_array_elements(v_candidate.gifts) AS g(gift)
           WHERE g.gift ->> 'state' <> 'in') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  BEGIN
    FOR v_gift IN
      SELECT (g.gift ->> 'posted_gift_id')::UUID AS posted_gift_id,
             (g.gift ->> 'revision')::INTEGER AS revision,
             g.gift ->> 'intent_sha256' AS intent_sha256,
             g.gift ->> 'effect_sha256' AS effect_sha256
        FROM pg_catalog.jsonb_array_elements(v_candidate.content::JSONB -> 'gifts')
             WITH ORDINALITY AS g(gift, place)
       ORDER BY g.place
    LOOP
      v_admitted := tenant_guard.admit_posted_gift_to_accounting(
        v_ctx.tenant_id, v_entity, v_gift.posted_gift_id, v_gift.revision,
        pg_catalog.md5(p_command_id::TEXT || ':' || v_gift.posted_gift_id::TEXT)::UUID);

      IF (v_admitted ->> 'outcome' = 'applied'
          AND v_admitted ->> 'intent_sha256' = v_gift.intent_sha256
          AND v_admitted ->> 'effect_sha256' = v_gift.effect_sha256) IS NOT TRUE THEN
        RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
      END IF;

      v_intents := v_intents || (v_admitted ->> 'posting_intent_id')::UUID;
    END LOOP;

    SELECT * INTO v_mapped
      FROM private.accounting_mapping_coverage(
        v_ctx.tenant_id, v_entity, 'core_ledger', 'posted_contributions',
        v_candidate.mapping_version, v_intents);

    IF v_mapped.outcome IS DISTINCT FROM 'covered' THEN
      RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
    END IF;

    INSERT INTO private.accounting_releases (
      id, tenant_id, legal_entity_id, sequence, destination, native_preparation, source_family,
      period_start, currency, gift_count, amount, policy_version, mapping_version,
      review_content, review_sha256, mapping_coverage_content, mapping_coverage_sha256,
      reason, released_by, released_by_assignment_id, command_id
    )
    SELECT v_release_id, v_ctx.tenant_id, v_entity,
           COALESCE((SELECT pg_catalog.max(r.sequence) FROM private.accounting_releases AS r
                      WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity), 0) + 1,
           'core_ledger', v_candidate.native_preparation, 'posted_contributions', v_periods[1],
           c.content ->> 'currency', (c.content #>> '{totals,gifts}')::INTEGER,
           (c.content #>> '{totals,amount}')::BIGINT,
           v_candidate.policy_version, v_candidate.mapping_version,
           v_candidate.content, v_candidate.content_sha256, v_mapped.content, v_mapped.content_sha256,
           v_reason, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
      FROM (SELECT v_candidate.content::JSONB AS content) AS c
    RETURNING * INTO v_release;

    INSERT INTO private.accounting_release_gifts (
      tenant_id, release_id, legal_entity_id, currency, ordinal, posting_intent_id, posted_gift_id
    )
    SELECT v_ctx.tenant_id, v_release_id, v_entity, v_release.currency, u.place,
           i.id, i.posted_gift_id
      FROM pg_catalog.unnest(v_intents) WITH ORDINALITY AS u(id, place)
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = v_ctx.tenant_id AND i.id = u.id;

    -- Each gift is an entry of its own. All Funds of the release first, in one order, or two
    -- gifts could take theirs the other way round than Giving when it closes a Fund.
    PERFORM 1
       FROM public.funds AS f
      WHERE f.tenant_id = v_ctx.tenant_id
        AND f.id IN (
          SELECT l.fund_id FROM private.accounting_effect_lines AS l
           WHERE l.tenant_id = v_ctx.tenant_id AND l.posting_intent_id = ANY (v_intents))
      ORDER BY f.id
        FOR KEY SHARE;

    FOR v_posting IN
      SELECT i.id, i.posted_gift_id, i.accounting_date, (
               SELECT pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'account_role', l.account_role,
                          'debit_amount', l.debit_amount,
                          'credit_amount', l.credit_amount,
                          'fund_id', l.fund_id,
                          'missionary_id', l.missionary_id,
                          'donor_restriction', l.donor_restriction)
                        ORDER BY l.ordinal)
                 FROM private.accounting_effect_lines AS l
                WHERE l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id) AS lines
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
       WHERE g.tenant_id = v_ctx.tenant_id AND g.release_id = v_release_id
       ORDER BY g.ordinal
    LOOP
      v_posted := private.post_native_entry(
        v_ctx.tenant_id, v_entity, 'source_fact', v_ctx,
        pg_catalog.jsonb_build_object(
          'entry_date', v_posting.accounting_date,
          'entry_kind', 'release',
          'reason', v_reason,
          'posting_intent_id', v_posting.id,
          'lines', v_posting.lines),
        NULL,
        pg_catalog.md5(
          p_command_id::TEXT || ':entry:' || v_posting.posted_gift_id::TEXT)::UUID,
        p_correlation_id);

      IF v_posted ->> 'outcome' <> 'applied' THEN
        RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
      END IF;
    END LOOP;

    v_evidence := private.accounting_release_evidence(v_ctx.tenant_id, v_release_id);

    INSERT INTO private.accounting_evidence_artifacts (
      tenant_id, release_id, content, content_sha256
    )
    VALUES (
      v_ctx.tenant_id, v_release_id, v_evidence,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_evidence, 'UTF8')), 'hex')
    );
  EXCEPTION
    WHEN SQLSTATE 'P1063' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_release_created', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'release_id', v_release.id,
      'sequence', v_release.sequence,
      'period_start', v_release.period_start,
      'gift_count', v_release.gift_count,
      'review_sha256', v_release.review_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'release_id', v_release.id,
    'sequence', v_release.sequence
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_releases(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_before_sequence BIGINT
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
  v_releases JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', r.id,
             'sequence', r.sequence,
             'period_start', r.period_start,
             'currency', r.currency,
             'gift_count', r.gift_count,
             'amount', r.amount,
             'reason', r.reason,
             'released_at', r.released_at,
             'review_sha256', r.review_sha256,
             'released_by_name', NULLIF(
               private.profile_display_name(r.released_by), r.released_by::TEXT))
           ORDER BY r.sequence DESC), '[]'::JSONB)
    INTO v_releases
    FROM (
      SELECT * FROM private.accounting_releases AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.legal_entity_id = v_entity
         AND (p_before_sequence IS NULL OR a.sequence < p_before_sequence)
       ORDER BY a.sequence DESC
       LIMIT 20
    ) AS r;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'releases', v_releases,
    'next_before', CASE
      WHEN (v_releases -> -1 ->> 'sequence')::BIGINT > 1 THEN v_releases -> -1 -> 'sequence'
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_releases(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_releases(UUID, UUID, BIGINT)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_release_review(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE,
  p_after_posted_gift_id UUID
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
  v_opening DATE;
  v_months JSONB;
  v_period DATE;
  v_ids UUID[];
  v_after DATE;
  v_part RECORD;
  v_candidate RECORD;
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

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'books_not_started');
  END IF;

  SELECT p.opening_date INTO v_opening
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = v_books.native_preparation;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'period_start', m.period_start,
             'state', private.native_period_state(
               v_ctx.tenant_id, v_entity, v_books.native_preparation, m.period_start),
             'posted', m.posted,
             'released', m.released)
           ORDER BY m.period_start), '[]'::JSONB)
    INTO v_months
    FROM (
      SELECT p.period_start, p.posted,
             COALESCE((
               SELECT pg_catalog.sum(r.gift_count)
                 FROM private.accounting_releases AS r
                WHERE r.tenant_id = v_ctx.tenant_id
                  AND r.legal_entity_id = v_entity
                  AND r.period_start = p.period_start), 0) AS released
        FROM (
          SELECT pg_catalog.date_trunc('month', g.gift_date::TIMESTAMP)::DATE AS period_start,
                 pg_catalog.count(*) AS posted
            FROM public.posted_gifts AS g
           WHERE g.tenant_id = v_ctx.tenant_id
             AND g.legal_entity_id = v_entity
             AND g.gift_date >= v_opening
           GROUP BY 1
        ) AS p
    ) AS m;

  SELECT (m.month ->> 'period_start')::DATE
    INTO v_period
    FROM pg_catalog.jsonb_array_elements(v_months) AS m(month)
   ORDER BY (m.month ->> 'period_start')::DATE = p_period_start DESC NULLS LAST,
            m.month -> 'posted' = m.month -> 'released',
            m.month ->> 'state' <> 'open',
            m.month ->> 'period_start'
   LIMIT 1;

  IF v_period IS NULL
     OR (p_period_start IS NOT NULL AND v_period <> p_period_start) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE WHEN v_period IS NULL THEN 'nothing_posted' ELSE 'month_not_found' END,
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'opening_date', v_opening
    );
  END IF;

  SELECT g.gift_date INTO v_after
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.legal_entity_id = v_entity
     AND g.id = p_after_posted_gift_id;

  IF p_after_posted_gift_id IS NOT NULL AND v_after IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(n.id ORDER BY n.gift_date, n.id), ARRAY[]::UUID[])
    INTO v_ids
    FROM (
      SELECT g.id, g.gift_date
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.legal_entity_id = v_entity
         AND g.gift_date >= v_period
         AND g.gift_date < (v_period + INTERVAL '1 month')::DATE
         AND (v_after IS NULL OR (g.gift_date, g.id) > (v_after, p_after_posted_gift_id))
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_posting_intents AS i
            WHERE i.tenant_id = g.tenant_id
              AND i.posted_gift_id = g.id
              AND i.source_event = 'gift_posted')
       ORDER BY g.gift_date, g.id
       LIMIT private.accounting_release_limit() + 1
    ) AS n;

  SELECT * INTO v_part
    FROM private.accounting_release_part(v_ctx.tenant_id, v_ids);

  v_ids := v_ids[1:v_part.gift_count];

  SELECT * INTO v_candidate
    FROM private.accounting_release_candidate(
      v_ctx.tenant_id, v_entity, v_ctx, v_period, v_ids);

  IF ('accounting.view' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller does not hold the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'opening_date', v_opening,
    'limit', v_part.gift_limit,
    'line_limit', v_part.line_limit,
    'stopped_by', v_part.stopped_by,
    'may_release', COALESCE(
      'accounting.release' = ANY (authz.assignment_capabilities(v_ctx.assignment_id)), FALSE),
    'months', v_months,
    'before_opening', (
      SELECT pg_catalog.count(*)
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.legal_entity_id = v_entity
         AND g.gift_date < v_opening
         AND NOT g.recorded_outside_asym
    ),
    'period_start', v_period,
    'period_state', private.native_period_state(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, v_period),
    'source', (
      SELECT pg_catalog.jsonb_build_object(
               'status', s.status,
               'proved_at', h.proved_at,
               'valid_until', h.valid_until)
        FROM private.accounting_source_readiness(v_ctx.tenant_id, v_entity) AS s
        LEFT JOIN private.accounting_source_readiness_changes AS h
          ON h.tenant_id = v_ctx.tenant_id
         AND h.legal_entity_id = v_entity
         AND h.source_family = s.source_family
         AND h.revision = (
           SELECT e.revision FROM private.accounting_source_evidence(
             v_ctx.tenant_id, v_entity, s.source_family) AS e)
       WHERE s.source_family = 'posted_contributions'
    ),
    'policy_version', v_candidate.policy_version,
    'mapping_version', v_candidate.mapping_version,
    'mapping_policy_version', (
      SELECT v.policy_version
        FROM private.accounting_mapping_in_force(
          v_ctx.tenant_id, v_entity, 'core_ledger', 'posted_contributions') AS v
    ),
    'totals', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'currency', t.currency,
                 'posted', pg_catalog.jsonb_build_object('gifts', t.posted, 'amount', t.posted_amount),
                 'released', pg_catalog.jsonb_build_object('gifts', t.released, 'amount', t.released_amount),
                 'included', pg_catalog.jsonb_build_object('gifts', t.included, 'amount', t.included_amount),
                 'left_out', pg_catalog.jsonb_build_object('gifts', t.left_out, 'amount', t.left_out_amount),
                 'elsewhere', pg_catalog.jsonb_build_object(
                   'gifts', t.posted - t.released - t.included - t.left_out,
                   'amount', t.posted_amount - t.released_amount - t.included_amount - t.left_out_amount))
               ORDER BY t.currency COLLATE "C")
        FROM (
          SELECT g.currency,
                 pg_catalog.count(*) AS posted,
                 pg_catalog.sum(g.amount) AS posted_amount,
                 pg_catalog.max(COALESCE(r.gifts, 0)) AS released,
                 pg_catalog.max(COALESCE(r.amount, 0)) AS released_amount,
                 pg_catalog.count(*) FILTER (WHERE c.gift ->> 'state' = 'in') AS included,
                 COALESCE(pg_catalog.sum(g.amount) FILTER (WHERE c.gift ->> 'state' = 'in'), 0) AS included_amount,
                 pg_catalog.count(*) FILTER (WHERE c.gift ->> 'state' NOT IN ('in', 'released')) AS left_out,
                 COALESCE(pg_catalog.sum(g.amount) FILTER (WHERE c.gift ->> 'state' NOT IN ('in', 'released')), 0) AS left_out_amount
            FROM public.posted_gifts AS g
            LEFT JOIN (
              SELECT a.currency, pg_catalog.sum(a.gift_count) AS gifts,
                     pg_catalog.sum(a.amount) AS amount
                FROM private.accounting_releases AS a
               WHERE a.tenant_id = v_ctx.tenant_id
                 AND a.legal_entity_id = v_entity
                 AND a.period_start = v_period
               GROUP BY a.currency
            ) AS r
              ON r.currency = g.currency
            LEFT JOIN pg_catalog.jsonb_array_elements(v_candidate.gifts) AS c(gift)
              ON c.gift ->> 'posted_gift_id' = g.id::TEXT
           WHERE g.tenant_id = v_ctx.tenant_id
             AND g.legal_entity_id = v_entity
             AND g.gift_date >= v_period
             AND g.gift_date < (v_period + INTERVAL '1 month')::DATE
           GROUP BY g.currency
        ) AS t
    ),
    'blocks', v_candidate.blocks,
    'gifts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_id', c.gift -> 'posted_gift_id',
                 'contribution_id', g.donation_id,
                 'state', c.gift -> 'state',
                 'reason', c.gift -> 'reason',
                 'date', c.gift -> 'date',
                 'amount', c.gift -> 'amount',
                 'currency', c.gift -> 'currency',
                 'returned', c.gift -> 'returned',
                 'revision', c.gift -> 'revision')
               ORDER BY c.place), '[]'::JSONB)
        FROM pg_catalog.jsonb_array_elements(v_candidate.gifts)
               WITH ORDINALITY AS c(gift, place)
        LEFT JOIN public.posted_gifts AS g
          ON g.tenant_id = v_ctx.tenant_id
         AND g.id = (c.gift ->> 'posted_gift_id')::UUID
    ),
    'recorded', v_candidate.recorded,
    'review_sha256', v_candidate.content_sha256,
    'next_after', CASE WHEN v_part.stopped_by IS NOT NULL THEN v_ids[pg_catalog.cardinality(v_ids)] END
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_release_review(UUID, UUID, DATE, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_release_review(UUID, UUID, DATE, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_release_id UUID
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
  v_release private.accounting_releases;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT * INTO v_release
    FROM private.accounting_releases AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.legal_entity_id = v_entity
     AND r.id = p_release_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'id', v_release.id,
    'sequence', v_release.sequence,
    'period_start', v_release.period_start,
    'currency', v_release.currency,
    'gift_count', v_release.gift_count,
    'amount', v_release.amount,
    'reason', v_release.reason,
    'released_at', v_release.released_at,
    'released_by_name', NULLIF(
      private.profile_display_name(v_release.released_by), v_release.released_by::TEXT),
    'policy_version', v_release.policy_version,
    'mapping_version', v_release.mapping_version,
    'review_sha256', v_release.review_sha256,
    'evidence_sha256', (
      SELECT a.content_sha256 FROM private.accounting_evidence_artifacts AS a
       WHERE a.tenant_id = v_ctx.tenant_id AND a.release_id = v_release.id
    ),
    'gifts', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_id', g.posted_gift_id,
                 'contribution_id', p.donation_id,
                 'entry_id', (
                   SELECT e.id FROM private.accounting_entries AS e
                    WHERE e.tenant_id = g.tenant_id
                      AND e.posting_intent_id = g.posting_intent_id),
                 'date', i.accounting_date,
                 'amount', i.amount,
                 'returned', COALESCE((
                   SELECT (b.back ->> 'amount')::BIGINT
                     FROM pg_catalog.jsonb_array_elements(
                            v_release.review_content::JSONB -> 'returned') AS b(back)
                    WHERE b.back ->> 'posted_gift_id' = g.posted_gift_id::TEXT), 0))
               ORDER BY g.ordinal)
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
        JOIN public.posted_gifts AS p
          ON p.tenant_id = g.tenant_id AND p.id = g.posted_gift_id
       WHERE g.tenant_id = v_ctx.tenant_id AND g.release_id = v_release.id
    ),
    'recorded', (
      SELECT pg_catalog.jsonb_agg(
               s.line OPERATOR(pg_catalog.||) pg_catalog.jsonb_build_object(
                 'account', (
                   SELECT a.account OPERATOR(pg_catalog.-) 'role'
                     FROM pg_catalog.jsonb_array_elements(
                            v_release.review_content::JSONB -> 'accounts') AS a(account)
                    WHERE a.account ->> 'role' = s.line ->> 'role'),
                 'fund_name', (
                   SELECT f.name FROM public.funds AS f
                    WHERE f.tenant_id = v_ctx.tenant_id
                      AND f.id = (s.line ->> 'fund_id')::UUID
                      AND f.missionary_id IS NULL
                      AND f.fund_kind <> 'missionary'))
               ORDER BY s.place)
        FROM pg_catalog.jsonb_array_elements(
               private.accounting_release_lines(v_ctx.tenant_id, v_release.id))
               WITH ORDINALITY AS s(line, place)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_release(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_release(UUID, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.create_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_ids UUID[],
  p_review_sha256 TEXT,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.create_accounting_release(
    p_tenant_id, p_legal_entity_id, p_posted_gift_ids, p_review_sha256, p_reason, p_command_id, p_correlation_id
  );
$$;

REVOKE ALL ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID)
  TO authenticated;

COMMENT ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID) IS
  '';

CREATE OR REPLACE FUNCTION private.accounting_policy_content(
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_choices JSONB,
  OUT content TEXT,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_contract INTEGER;
  v_refund_role TEXT;
  v_dispute_role TEXT;
  v_native BOOLEAN := pg_catalog.jsonb_exists(p_choices, 'native_books');
BEGIN
  SELECT c.contract_version
    INTO v_contract
    FROM (
      SELECT s.source_family, s.contract_version FROM private.accounting_source_contracts() AS s
      UNION ALL
      SELECT 'corrections', 1
    ) AS c
   WHERE c.source_family = p_source_family;

  IF NOT FOUND THEN
    problem := 'source_family_unknown';
    RETURN;
  ELSIF NOT EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
  ) THEN
    problem := 'source_family_not_covered';
    RETURN;
  ELSIF p_contract_version IS DISTINCT FROM v_contract THEN
    problem := 'contract_unsupported';
    RETURN;
  ELSIF (pg_catalog.jsonb_typeof(p_choices) = 'object') IS NOT TRUE THEN
    problem := 'choices_malformed';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_object_keys(p_choices) AS given(choice)
     WHERE (given.choice <> 'native_books' OR p_source_family = 'corrections') AND NOT EXISTS (
       SELECT 1 FROM private.accounting_policy_choices() AS k
        WHERE k.source_family = p_source_family AND k.choice = given.choice
     )
  ) THEN
    problem := 'choice_unknown';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
       AND NOT pg_catalog.jsonb_exists(p_choices, k.choice)
  ) THEN
    problem := 'choice_missing';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
       AND (pg_catalog.jsonb_typeof(p_choices -> k.choice) = 'string'
            AND (p_choices ->> k.choice) = ANY (k.answers)) IS NOT TRUE
  ) THEN
    problem := 'choice_answer_unknown';
    RETURN;
  END IF;

  IF p_source_family = 'corrections' THEN
    content := pg_catalog.jsonb_build_object(
      'rules_version', 1,
      'source_family', p_source_family,
      'contract_version', v_contract,
      'books', 'core_ledger',
      'choices', p_choices,
      'causes', (
        SELECT pg_catalog.jsonb_object_agg(k.cause, k.settled_by)
          FROM private.correction_causes() AS k
      ),
      'also_for', pg_catalog.jsonb_build_array('late_first_booking'),
      'months', pg_catalog.jsonb_build_object(
        'open', pg_catalog.jsonb_build_object(
          'treatments', pg_catalog.jsonb_build_array('own_date'),
          'recommended', 'own_date'
        ),
        'soft_closed', pg_catalog.jsonb_build_object(
          'treatments', pg_catalog.jsonb_build_array('own_date'),
          'waits_for', 'accounting.adjust_closed_periods',
          'needs_a_reason', pg_catalog.jsonb_build_array(
            'accounting_policy_or_mapping_correction')
        ),
        'hard_closed', CASE p_choices ->> 'hard_closed_month'
          WHEN 'first_open_month' THEN pg_catalog.jsonb_build_object(
            'treatments', pg_catalog.jsonb_build_array('first_open_month'),
            'recommended', 'first_open_month')
          WHEN 'reopen_own_month' THEN pg_catalog.jsonb_build_object(
            'treatments', pg_catalog.jsonb_build_array('reopen_own_month'),
            'recommended', 'reopen_own_month')
          WHEN 'either_first_open_month_suggested' THEN pg_catalog.jsonb_build_object(
            'treatments', pg_catalog.jsonb_build_array('first_open_month', 'reopen_own_month'),
            'recommended', 'first_open_month')
          ELSE pg_catalog.jsonb_build_object('treatments', '[]'::JSONB)
        END,
        'before_opening', CASE p_choices ->> 'before_opening'
          WHEN 'first_open_month' THEN pg_catalog.jsonb_build_object(
            'treatments', pg_catalog.jsonb_build_array('first_open_month'),
            'recommended', 'first_open_month')
          ELSE pg_catalog.jsonb_build_object('treatments', '[]'::JSONB)
        END
      ),
      'no_treatment', 'accountant_decides',
      'first_open_month', 'first_after_the_last_closed_month',
      'date_in_first_open_month', 'first_day',
      'into_a_later_fiscal_year', 'person_decides_each_time_with_a_reason',
      'not_the_suggested_way', 'person_gives_a_reason',
      'dates_kept', pg_catalog.jsonb_build_array(
        'source_effective', 'discovery', 'accounting_effective', 'provider_posting'),
      'provider_posting_date', 'none_these_books_have_no_provider',
      'never', pg_catalog.jsonb_build_array(
        'judges_whether_an_error_is_material', 'opens_or_closes_a_month',
        'changes_what_is_released'),
      'acceptance', 'Our organization and its accountant decide how late events and corrections '
        'reach our books in Asym. We confirm these rules. Asym applies them, does not certify '
        'them, and never decides whether an error is material.'
    )::TEXT;
    RETURN;
  END IF;

  IF pg_catalog.jsonb_exists(p_choices, 'native_books') THEN
    problem := private.accounting_native_choices_problem(p_choices -> 'native_books');

    IF problem IS NOT NULL THEN
      RETURN;
    END IF;
  END IF;

  v_refund_role := CASE p_choices ->> 'refunds'
    WHEN 'separate_reduction_line' THEN 'refund' ELSE 'contribution_income' END;
  v_dispute_role := CASE p_choices ->> 'lost_disputes'
    WHEN 'separate_reduction_line' THEN 'dispute' ELSE 'contribution_income' END;

  content := (pg_catalog.jsonb_build_object(
    'rules_version', CASE WHEN v_native THEN 3 ELSE 2 END,
    'source_family', p_source_family,
    'contract_version', v_contract,
    'choices', p_choices,
    'account_roles', pg_catalog.jsonb_build_object(
      'processor_clearing', 'asset',
      'contribution_income', 'revenue',
      'conditional_gift_liability', 'liability',
      'agent_gift_liability', 'liability',
      'refund', 'reduction_of_contributions',
      'dispute', 'reduction_of_contributions'
    ),
    'events', pg_catalog.jsonb_build_object(
      'gift_posted', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'contribution_income'
      ),
      'conditional_gift', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'conditional_gift_liability'
      ),
      'gift_held_as_agent', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'agent_gift_liability'
      ),
      'refund', pg_catalog.jsonb_build_object(
        'recorded_as', 'refund_reversal',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'debit', v_refund_role,
        'credit', 'processor_clearing'
      ),
      'refund_returned', pg_catalog.jsonb_build_object(
        'recorded_as', 'refund_reinstatement',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'undoes', 'refund'
      ),
      'dispute_lost', pg_catalog.jsonb_build_object(
        'recorded_as', 'dispute_reversal',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'debit', v_dispute_role,
        'credit', 'not_covered_yet'
      ),
      'dispute_won_after_loss', pg_catalog.jsonb_build_object(
        'recorded_as', 'dispute_reinstatement',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'undoes', 'dispute_lost'
      )
    ),
    'fee_cover', 'contribution_income_on_its_own_line_without_donor_restrictions',
    'reductions', pg_catalog.jsonb_build_object(
      'order', pg_catalog.jsonb_build_array('liability', 'revenue', 'promise_receivable'),
      'covered', pg_catalog.jsonb_build_array('revenue')
    ),
    'currency', 'legal_entity_currency_only',
    'kept_apart', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_array('contribution', 'exchange'),
      pg_catalog.jsonb_build_array('conditional', 'unconditional'),
      pg_catalog.jsonb_build_array('donor_restriction', 'internal_designation'),
      pg_catalog.jsonb_build_array('natural_expense', 'functional_expense')
    ),
    'donor_restriction_comes_from', 'terms_the_donor_accepted',
    'gift_with_undecided_terms', 'waits',
    'excluded', pg_catalog.jsonb_build_array('gift_recorded_outside_asym'),
    'not_covered_yet', pg_catalog.jsonb_build_array(
      'open_dispute', 'gift_correction', 'gift_void', 'gift_write_off',
      'gift_toward_missionary', 'gift_in_kind', 'gift_outside_online_processor', 'gift_in_other_currency',
      'gift_dated_before_the_books', 'gift_dated_in_a_closed_period',
      'exchange_payment', 'processor_fee', 'dispute_fee', 'payout'
    ) OPERATOR(pg_catalog.-) CASE WHEN v_native THEN 'gift_toward_missionary' ELSE '' END,
    'acceptance', CASE WHEN v_native
      THEN 'Our organization and its accountant decide how our books are kept. '
        'We confirm these rules for our gifts and for our books in Asym. '
        'Asym applies the rules and does not certify them.'
      ELSE 'Our organization and its accountant decide how our books are kept. '
        'We confirm these rules for our gifts. Asym applies the rules and does not certify them.'
      END
  ) || CASE WHEN v_native
         THEN pg_catalog.jsonb_build_object(
           'gift_toward_missionary', pg_catalog.jsonb_build_object(
             'fund', 'program_fund_of_the_mapping_version',
             'line_names', 'support_assignment',
             'donor_preference_alone', 'restricts_nothing'))
         ELSE '{}'::JSONB END)::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_gift_content(
  p_facts JSONB,
  p_lines JSONB,
  OUT intent TEXT,
  OUT effect TEXT,
  OUT coverage TEXT
)
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_facts_known BOOLEAN;
  v_lines_known BOOLEAN;
  v_adds_up BOOLEAN;
  v_rules_agree BOOLEAN;
  v_native BOOLEAN := pg_catalog.jsonb_exists(p_facts, 'destination');
  v_first_credit INTEGER := 1;
  v_source JSONB;
  v_answers JSONB;
  v_debits JSONB;
  v_credits JSONB;
  v_units JSONB;
BEGIN
  SELECT pg_catalog.array_agg(f.name ORDER BY f.name COLLATE "C") = ARRAY[
           'accounting_date', 'accounting_date_basis', 'accounting_period', 'amount', 'amount_scale',
           'contract_version', 'credit_roles', 'currency', 'dating_fact_id', 'dating_fact_revision',
           'dating_fact_sha256', 'debit_role', 'delivery_basis', 'economic_event_date', 'event',
           'legal_entity_id', 'occurrence_type', 'owned_from', 'owned_until', 'policy_sha256',
           'policy_version', 'posted_gift_id', 'posting_owner', 'readiness_revision',
           'readiness_sha256', 'receipt_facts_version', 'rules_version', 'source_date_basis',
           'source_family', 'source_revision', 'tenant_id'
         ]
         AND pg_catalog.bool_and(
           f.value <> 'null'::JSONB OR f.name IN ('owned_until', 'receipt_facts_version'))
    INTO v_facts_known
    FROM pg_catalog.jsonb_each(p_facts OPERATOR(pg_catalog.-) 'destination') AS f(name, value);

  IF (v_facts_known
      AND (NOT v_native OR p_facts ->> 'destination' = 'core_ledger')
      AND p_facts ->> 'source_family' = 'posted_contributions'
      AND p_facts ->> 'occurrence_type' = 'posted_contribution'
      AND p_facts ->> 'event' = 'gift_posted'
      AND p_facts ->> 'debit_role' = 'processor_clearing'
      AND pg_catalog.jsonb_typeof(p_facts -> 'credit_roles') = 'object'
      AND pg_catalog.jsonb_typeof(p_facts -> 'amount') = 'number'
      AND pg_catalog.jsonb_typeof(p_lines) = 'array') IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.bool_and((
           (SELECT pg_catalog.array_agg(k.name ORDER BY k.name COLLATE "C")
              FROM pg_catalog.jsonb_object_keys(l.line) AS k(name)) = ARRAY[
             'amount', 'deductibility_policy', 'deductibility_source', 'donor_restriction', 'fund_id',
             'held_as', 'is_fee_cover', 'line_number', 'missionary_id', 'posted_gift_line_id',
             'support_condition', 'terms_key', 'terms_version']
           AND l.line ->> 'posted_gift_line_id' IS NOT NULL
           AND l.line ->> 'fund_id' IS NOT NULL
           AND pg_catalog.jsonb_typeof(l.line -> 'line_number') = 'number'
           AND CASE l.line -> 'is_fee_cover'
                 WHEN 'true'::JSONB THEN
                   l.line ->> 'donor_restriction' = 'not_applicable'
                   AND l.line ->> 'support_condition' IS NULL
                   AND l.line ->> 'held_as' IS NULL
                   AND l.line ->> 'deductibility_policy' = 'not_applicable'
                   AND l.line ->> 'deductibility_source' = 'fee_cover'
                   AND l.line ->> 'terms_key' IS NULL
                   AND l.line ->> 'terms_version' IS NULL
                   AND l.line ->> 'missionary_id' IS NULL
                 WHEN 'false'::JSONB THEN
                   l.line ->> 'donor_restriction' IN ('with_donor_restrictions', 'without_donor_restrictions')
                   AND l.line ->> 'support_condition' IN ('conditional', 'unconditional')
                   AND l.line ->> 'held_as' IN ('own', 'agent')
                   AND l.line ->> 'deductibility_policy' = 'fully_deductible'
                   AND l.line ->> 'deductibility_source' IN ('line', 'fund', 'legal_entity', 'tenant')
                   AND l.line ->> 'terms_key' ~ '^(missionary:)?(no_words_saved|[0-9a-f]{64})$'
                   AND l.line ->> 'terms_version' ~ '^[1-9][0-9]*$'
                   AND (v_native OR l.line ->> 'missionary_id' IS NULL)
               END
           AND CASE WHEN pg_catalog.jsonb_typeof(l.line -> 'amount') = 'number'
                    THEN (l.line ->> 'amount')::NUMERIC > 0
                         AND (l.line ->> 'amount')::NUMERIC % 1 = 0
               END
         ) IS TRUE)
    INTO v_lines_known
    FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line);

  IF v_lines_known IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.sum((l.line ->> 'amount')::NUMERIC) = (p_facts ->> 'amount')::NUMERIC
         AND pg_catalog.count(DISTINCT l.line ->> 'posted_gift_line_id') = pg_catalog.count(*)
         AND pg_catalog.count(DISTINCT (l.line ->> 'line_number')::NUMERIC) = pg_catalog.count(*)
    INTO v_adds_up
    FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line);

  IF v_adds_up IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

  v_debits := pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'ordinal', 1,
      'line_key', 'debit:' || (p_facts ->> 'posted_gift_id'),
      'side', 'debit',
      'amount', p_facts -> 'amount',
      'account_role', 'processor_clearing',
      'activity', NULL,
      'purpose', NULL,
      'fund_id', NULL,
      'donor_restriction', NULL,
      'support_condition', NULL)
  );

  IF v_native THEN
    SELECT pg_catalog.count(*),
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'ordinal', f.ordinal,
               'line_key', 'debit:' || (p_facts ->> 'posted_gift_id') || ':' || f.fund_id,
               'side', 'debit',
               'amount', f.amount,
               'account_role', 'processor_clearing',
               'activity', NULL,
               'purpose', NULL,
               'fund_id', f.fund_id,
               'missionary_id', NULL,
               'donor_restriction', NULL,
               'support_condition', NULL)
             ORDER BY f.ordinal)
      INTO v_first_credit, v_debits
      FROM (
        SELECT l.line ->> 'fund_id' AS fund_id,
               pg_catalog.sum((l.line ->> 'amount')::BIGINT) AS amount,
               pg_catalog.row_number() OVER (
                 ORDER BY pg_catalog.min((l.line ->> 'line_number')::NUMERIC)) AS ordinal
          FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line)
         GROUP BY 1
      ) AS f;
  END IF;

  SELECT pg_catalog.jsonb_agg(o.line ORDER BY o.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', o.line -> 'posted_gift_line_id',
             'deductibility_policy', o.line -> 'deductibility_policy',
             'deductibility_source', o.line -> 'deductibility_source',
             'terms_key', o.line -> 'terms_key',
             'terms_version', o.line -> 'terms_version')
           ORDER BY o.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'ordinal', o.ordinal,
             'line_key', 'credit:' || (o.line ->> 'posted_gift_line_id'),
             'side', 'credit',
             'amount', o.line -> 'amount',
             'account_role', o.account_role,
             'activity', o.activity,
             'purpose', CASE WHEN o.is_fee THEN 'fee_cover' ELSE 'gift' END,
             'fund_id', o.line -> 'fund_id',
             'donor_restriction', o.donor_restriction,
             'support_condition', o.support_condition)
           || CASE WHEN v_native
                THEN pg_catalog.jsonb_build_object('missionary_id', o.line -> 'missionary_id')
                ELSE '{}'::JSONB END
           ORDER BY o.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', o.line -> 'posted_gift_line_id',
             'amount', o.line -> 'amount',
             'disposition', 'included',
             'exclusion_reason', NULL,
             'covered_by_ordinal', o.ordinal)
           ORDER BY o.ordinal),
         pg_catalog.bool_and((p_facts -> 'credit_roles' ->> o.event = o.account_role) IS TRUE)
    INTO v_source, v_answers, v_credits, v_units, v_rules_agree
    FROM (
      SELECT l.line,
             (l.line ->> 'is_fee_cover')::BOOLEAN AS is_fee,
             c.event, c.account_role, c.activity, c.donor_restriction, c.support_condition,
             v_first_credit + pg_catalog.row_number() OVER (ORDER BY (l.line ->> 'line_number')::NUMERIC) AS ordinal
        FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line),
             LATERAL private.accounting_gift_line_credit(
               (l.line ->> 'is_fee_cover')::BOOLEAN, l.line ->> 'donor_restriction',
               l.line ->> 'support_condition', l.line ->> 'held_as') AS c
    ) AS o;

  IF v_rules_agree IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

  intent := pg_catalog.jsonb_build_object(
    'intent_version', 2,
    'tenant_id', p_facts -> 'tenant_id',
    'legal_entity_id', p_facts -> 'legal_entity_id',
    'source', pg_catalog.jsonb_build_object(
      'family', p_facts -> 'source_family',
      'contract_version', p_facts -> 'contract_version',
      'occurrence_type', p_facts -> 'occurrence_type',
      'event', p_facts -> 'event',
      'posted_gift_id', p_facts -> 'posted_gift_id',
      'revision', p_facts -> 'source_revision',
      'lines_sha256', pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(v_source::TEXT, 'UTF8')), 'hex'),
      'input_order', 'gift_line_number'
    ),
    'eligibility', pg_catalog.jsonb_build_object(
      'source', pg_catalog.jsonb_build_object(
        'status', 'ready',
        'readiness_revision', p_facts -> 'readiness_revision',
        'evidence_sha256', p_facts -> 'readiness_sha256'
      ),
      'dating_fact', pg_catalog.jsonb_build_object(
        'id', p_facts -> 'dating_fact_id',
        'revision', p_facts -> 'dating_fact_revision',
        'sha256', p_facts -> 'dating_fact_sha256'
      ),
      'receipt_facts_version', p_facts -> 'receipt_facts_version',
      'lines', v_answers
    ),
    'economic_purpose', 'contribution',
    'currency', p_facts -> 'currency',
    'amount_scale', p_facts -> 'amount_scale',
    'amount', p_facts -> 'amount',
    'dates', pg_catalog.jsonb_build_object(
      'source_basis', p_facts -> 'source_date_basis',
      'delivery_basis', p_facts -> 'delivery_basis',
      'economic_event_date', p_facts -> 'economic_event_date',
      'accounting_basis', p_facts -> 'accounting_date_basis',
      'accounting_date', p_facts -> 'accounting_date',
      'accounting_period', p_facts -> 'accounting_period'
    ),
    'policy', pg_catalog.jsonb_build_object(
      'version', p_facts -> 'policy_version',
      'sha256', p_facts -> 'policy_sha256',
      'rules_version', p_facts -> 'rules_version'
    ),
    'posting_owner', pg_catalog.jsonb_build_object(
      'owner', p_facts -> 'posting_owner',
      'from', p_facts -> 'owned_from',
      'until', p_facts -> 'owned_until'
    ),
    'corrects', NULL
  )::TEXT;

  effect := (pg_catalog.jsonb_build_object(
    'builder_version', CASE WHEN v_native THEN 2 ELSE 1 END,
    'intent_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex'),
    'currency', p_facts -> 'currency',
    'amount_scale', p_facts -> 'amount_scale',
    'lines', v_debits || v_credits
  ) || CASE WHEN v_native
         THEN pg_catalog.jsonb_build_object('destination', p_facts -> 'destination')
         ELSE '{}'::JSONB END)::TEXT;

  coverage := pg_catalog.jsonb_build_object(
    'builder_version', 1,
    'intent_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex'),
    'effect_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(effect, 'UTF8')), 'hex'),
    'currency', p_facts -> 'currency',
    'amount', p_facts -> 'amount',
    'units', v_units
  )::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_gift_content(JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_content(JSONB, JSONB)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_gift_admission(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_id UUID,
  OUT outcome TEXT,
  OUT reason TEXT,
  OUT policy_status TEXT,
  OUT kind TEXT,
  OUT revision INTEGER,
  OUT facts JSONB,
  OUT lines JSONB,
  OUT policy_version BIGINT,
  OUT policy_sha256 TEXT,
  OUT intent TEXT,
  OUT effect TEXT,
  OUT coverage TEXT
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_source_status TEXT;
  v_policy RECORD;
  v_evidence RECORD;
  v_rule JSONB;
  v_books_state TEXT;
  v_not_covered TEXT;
  v_agent BOOLEAN;
  v_toward_missionary BOOLEAN;
BEGIN
  v_source_status := private.accounting_source_admission(
    p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'posted_contribution');

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || p_tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_mapping:' || p_tenant_id::TEXT, 0)
  );

  SELECT k.kind, k.revision, k.facts, k.lines
    INTO kind, revision, facts, lines
    FROM private.accounting_gift_kind(p_tenant_id, p_posted_gift_id) AS k;

  IF kind IS NULL OR facts ->> 'legal_entity_id' <> p_legal_entity_id::TEXT THEN
    outcome := 'not_found';
    kind := NULL;
    revision := NULL;
    facts := NULL;
    lines := NULL;
    RETURN;
  END IF;

  SELECT a.status, a.policy_version, a.content_sha256, a.content
    INTO v_policy
    FROM private.accounting_policy_admission(
      p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, kind) AS a;

  policy_status := v_policy.status;

  IF v_source_status <> 'ready' THEN
    outcome := 'source_not_ready';
    reason := v_source_status;
    RETURN;
  ELSIF v_policy.status = 'event_excluded' THEN
    outcome := 'excluded';
    reason := kind;
    RETURN;
  ELSIF kind <> 'gift_posted' THEN
    outcome := 'waits';
    reason := kind;
    RETURN;
  ELSIF v_policy.status <> 'confirmed' THEN
    outcome := 'policy_not_ready';
    reason := v_policy.status;
    RETURN;
  END IF;

  v_rule := v_policy.content -> 'events' -> 'gift_posted';

  IF ((v_policy.content ->> 'rules_version') IN ('1', '2', '3')
      AND v_rule ->> 'source_date' = 'gift_date_as_giving_decides'
      AND v_rule ->> 'accounting_date' = 'source_date') IS NOT TRUE THEN
    outcome := 'policy_not_ready';
    reason := 'rules_unsupported';
    RETURN;
  END IF;

  SELECT b.state INTO v_books_state
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b;

  SELECT pg_catalog.min(c.event) FILTER (
           WHERE NOT pg_catalog.jsonb_exists(v_policy.content -> 'events', c.event)),
         pg_catalog.bool_or(c.event = 'gift_held_as_agent'),
         pg_catalog.bool_or(l.line ->> 'missionary_id' IS NOT NULL)
    INTO v_not_covered, v_agent, v_toward_missionary
    FROM pg_catalog.jsonb_array_elements(lines) AS l(line),
         LATERAL private.accounting_gift_line_credit(
           (l.line ->> 'is_fee_cover')::BOOLEAN, l.line ->> 'donor_restriction',
           l.line ->> 'support_condition', l.line ->> 'held_as') AS c;

  IF v_not_covered IS NOT NULL THEN
    policy_status := 'event_not_covered';
  ELSIF v_agent AND v_books_state = 'native'
     AND 'gifts_held_as_agent' = ANY (private.native_policy_undecided(v_policy.content)) THEN
    v_not_covered := 'agent_choice_not_decided';
  ELSIF v_toward_missionary
     AND 'donor_preference' = ANY (private.native_policy_undecided(v_policy.content)) THEN
    v_not_covered := 'preference_choice_not_decided';
  END IF;

  IF v_not_covered IS NOT NULL THEN
    outcome := 'waits';
    reason := v_not_covered;
    RETURN;
  END IF;

  SELECT e.revision, e.evidence_sha256
    INTO v_evidence
    FROM private.accounting_source_evidence(
      p_tenant_id, p_legal_entity_id, 'posted_contributions') AS e;

  SELECT c.intent, c.effect, c.coverage
    INTO intent, effect, coverage
    FROM private.accounting_gift_content(
      facts || pg_catalog.jsonb_build_object(
        'source_family', 'posted_contributions',
        'contract_version', 1,
        'occurrence_type', 'posted_contribution',
        'event', 'gift_posted',
        'source_date_basis', v_rule -> 'source_date',
        'accounting_date_basis', v_rule -> 'accounting_date',
        'policy_version', v_policy.policy_version,
        'policy_sha256', v_policy.content_sha256,
        'rules_version', v_policy.content -> 'rules_version',
        'debit_role', v_rule -> 'debit',
        'credit_roles', (
          SELECT pg_catalog.jsonb_object_agg(r.event, r.rule -> 'credit')
            FROM pg_catalog.jsonb_each(v_policy.content -> 'events') AS r(event, rule)
           WHERE r.event IN ('gift_posted', 'conditional_gift', 'gift_held_as_agent')),
        'readiness_revision', v_evidence.revision,
        'readiness_sha256', v_evidence.evidence_sha256
      ) || CASE WHEN v_books_state = 'native'
             THEN pg_catalog.jsonb_build_object('destination', 'core_ledger')
             ELSE '{}'::JSONB END,
      lines) AS c;

  outcome := 'ready';
  policy_version := v_policy.policy_version;
  policy_sha256 := v_policy.content_sha256;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_gift_admission(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_admission(UUID, UUID, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_posting_intent_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_balanced BOOLEAN;
  v_lines JSONB;
  v_units JSONB;
  v_intent JSONB := NEW.intent_content::JSONB;
  v_effect JSONB := NEW.effect_content::JSONB;
  v_coverage JSONB := NEW.coverage_content::JSONB;
BEGIN
  SELECT pg_catalog.sum(l.debit_amount) = NEW.amount
         AND pg_catalog.sum(l.credit_amount) = NEW.amount
         AND pg_catalog.max(l.ordinal) = pg_catalog.count(*),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'ordinal', l.ordinal,
             'line_key', l.line_key,
             'side', CASE WHEN l.debit_amount IS NOT NULL THEN 'debit' ELSE 'credit' END,
             'amount', COALESCE(l.debit_amount, l.credit_amount),
             'account_role', l.account_role,
             'activity', l.activity,
             'purpose', l.purpose,
             'fund_id', l.fund_id,
             'donor_restriction', l.donor_restriction,
             'support_condition', l.support_condition)
           || CASE WHEN pg_catalog.jsonb_exists(v_effect, 'destination')
                THEN pg_catalog.jsonb_build_object('missionary_id', l.missionary_id)
                ELSE '{}'::JSONB END
           ORDER BY l.ordinal)
    INTO v_balanced, v_lines
    FROM private.accounting_effect_lines AS l
   WHERE l.tenant_id = NEW.tenant_id
     AND l.posting_intent_id = NEW.id;

  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', g.id,
             'amount', u.amount,
             'disposition', u.disposition,
             'exclusion_reason', u.exclusion_reason,
             'covered_by_ordinal', u.covered_by_ordinal)
           ORDER BY g.line_number)
    INTO v_units
    FROM public.posted_gift_lines AS g
    LEFT JOIN private.accounting_coverage_units AS u
      ON u.tenant_id = g.tenant_id
     AND u.posting_intent_id = NEW.id
     AND u.posted_gift_line_id = g.id
   WHERE g.tenant_id = NEW.tenant_id
     AND g.posted_gift_id = NEW.posted_gift_id;

  IF (v_balanced
      AND NEW.amount = (
        SELECT g.amount
          FROM public.posted_gifts AS g
         WHERE g.tenant_id = NEW.tenant_id
           AND g.id = NEW.posted_gift_id)
      AND v_lines = v_effect -> 'lines'
      AND v_units = v_coverage -> 'units'
      AND v_effect ->> 'intent_sha256' = NEW.intent_sha256
      AND CASE
            WHEN pg_catalog.jsonb_exists(v_effect, 'destination') THEN
              v_effect ->> 'destination' = 'core_ledger'
              AND v_effect -> 'builder_version' = '2'::JSONB
              AND (SELECT pg_catalog.bool_and(f.fund_id IS NOT NULL AND f.debited = f.credited)
                     FROM (
                       SELECT l.fund_id, pg_catalog.sum(l.debit_amount) AS debited,
                              pg_catalog.sum(l.credit_amount) AS credited
                         FROM private.accounting_effect_lines AS l
                        WHERE l.tenant_id = NEW.tenant_id
                          AND l.posting_intent_id = NEW.id
                        GROUP BY l.fund_id
                     ) AS f)
            ELSE
              v_effect -> 'builder_version' = '1'::JSONB
              AND NOT EXISTS (
                SELECT 1 FROM private.accounting_effect_lines AS l
                 WHERE l.tenant_id = NEW.tenant_id
                   AND l.posting_intent_id = NEW.id
                   AND (l.debit_amount IS NOT NULL AND l.fund_id IS NOT NULL
                        OR l.missionary_id IS NOT NULL))
          END
      AND v_intent -> 'intent_version' = '2'::JSONB
      AND pg_catalog.jsonb_array_length(v_intent #> '{eligibility,lines}')
        = pg_catalog.jsonb_array_length(v_units)
      AND NOT EXISTS (
        SELECT 1
          FROM public.posted_gift_lines AS g
          LEFT JOIN pg_catalog.jsonb_array_elements(v_intent #> '{eligibility,lines}') AS a(answer)
            ON a.answer ->> 'posted_gift_line_id' = g.id::TEXT
         WHERE g.tenant_id = NEW.tenant_id
           AND g.posted_gift_id = NEW.posted_gift_id
           AND (a.answer IS NOT NULL
                AND CASE WHEN g.is_fee_cover
                      THEN a.answer ->> 'terms_key' IS NULL
                        AND a.answer ->> 'terms_version' IS NULL
                      ELSE a.answer ->> 'terms_key' ~ '^(missionary:)?(no_words_saved|[0-9a-f]{64})$'
                        AND a.answer ->> 'terms_version' ~ '^[1-9][0-9]*$'
                    END) IS NOT TRUE
      )
      AND v_effect ->> 'currency' = NEW.currency
      AND v_coverage ->> 'intent_sha256' = NEW.intent_sha256
      AND v_coverage ->> 'effect_sha256' = NEW.effect_sha256
      AND v_coverage ->> 'currency' = NEW.currency
      AND v_coverage -> 'amount' = pg_catalog.to_jsonb(NEW.amount)
      AND v_intent @> pg_catalog.jsonb_build_object(
        'tenant_id', NEW.tenant_id,
        'legal_entity_id', NEW.legal_entity_id,
        'currency', NEW.currency,
        'amount', NEW.amount,
        'source', pg_catalog.jsonb_build_object(
          'family', NEW.source_family,
          'contract_version', NEW.contract_version,
          'event', NEW.source_event,
          'posted_gift_id', NEW.posted_gift_id,
          'revision', NEW.source_revision),
        'dates', pg_catalog.jsonb_build_object('accounting_date', NEW.accounting_date),
        'policy', pg_catalog.jsonb_build_object(
          'version', NEW.policy_version, 'sha256', NEW.policy_sha256))
      AND NOT EXISTS (
        SELECT 1
          FROM private.accounting_effect_lines AS l
          LEFT JOIN private.accounting_coverage_units AS u
            ON u.tenant_id = l.tenant_id
           AND u.posting_intent_id = l.posting_intent_id
           AND u.covered_by_ordinal = l.ordinal
          LEFT JOIN public.posted_gift_lines AS g
            ON g.tenant_id = u.tenant_id
           AND g.id = u.posted_gift_line_id
         WHERE l.tenant_id = NEW.tenant_id
           AND l.posting_intent_id = NEW.id
           AND l.credit_amount IS NOT NULL
           AND (l.credit_amount = g.amount
                AND private.accounting_fund_is_for(
                  l.fund_id, l.missionary_id, g.tenant_id, g.fund_id, g.missionary_id)
                AND (l.purpose = 'fee_cover') = g.is_fee_cover) IS NOT TRUE
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.posted_gift_lines AS g
          LEFT JOIN private.accounting_coverage_units AS u
            ON u.tenant_id = g.tenant_id
           AND u.posting_intent_id = NEW.id
           AND u.posted_gift_line_id = g.id
          LEFT JOIN private.accounting_effect_lines AS l
            ON l.tenant_id = u.tenant_id
           AND l.posting_intent_id = u.posting_intent_id
           AND l.ordinal = u.covered_by_ordinal
         WHERE g.tenant_id = NEW.tenant_id
           AND g.posted_gift_id = NEW.posted_gift_id
           AND (u.disposition = 'included'
                AND u.amount = g.amount
                AND l.credit_amount = g.amount
                AND private.accounting_fund_is_for(
                  l.fund_id, l.missionary_id, g.tenant_id, g.fund_id, g.missionary_id)
                AND (l.purpose = 'fee_cover') = g.is_fee_cover) IS NOT TRUE
      )) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_effect_incomplete'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_posting_intent_complete()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_posting_intent_complete()
  TO postgres;

CREATE OR REPLACE FUNCTION private.accounting_release_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_review JSONB := NEW.review_content::JSONB;
  v_mapping JSONB := NEW.mapping_coverage_content::JSONB;
  v_gifts_agree BOOLEAN;
  v_gifts JSONB;
  v_sources JSONB;
  v_funds_agree BOOLEAN;
  v_terms_in_force BOOLEAN;
  v_terms JSONB;
  v_lines JSONB := private.accounting_release_lines(NEW.tenant_id, NEW.id);
  v_accounts JSONB;
  v_posted BIGINT;
BEGIN
  SELECT pg_catalog.count(*) = NEW.gift_count
         AND pg_catalog.max(g.ordinal) = NEW.gift_count
         AND pg_catalog.sum(i.amount) = NEW.amount
         AND pg_catalog.bool_and(
           (i.legal_entity_id, i.currency, i.posted_gift_id)
             = (NEW.legal_entity_id, NEW.currency, g.posted_gift_id)
           AND i.admitted_at = NEW.released_at
           AND i.source_family = NEW.source_family
           AND i.policy_version = NEW.policy_version
           AND pg_catalog.date_trunc('month', i.accounting_date::TIMESTAMP)::DATE = NEW.period_start
           AND (i.effect_content::JSONB ->> 'destination' = NEW.destination) IS TRUE),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_id', i.posted_gift_id,
             'revision', i.source_revision,
             'amount', i.amount,
             'intent_sha256', i.intent_sha256,
             'effect_sha256', i.effect_sha256)
           ORDER BY g.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posting_intent_id', i.id,
             'currency', i.currency,
             'source_coverage', i.amount,
             'canonical_effect', i.amount,
             'effect_sha256', i.effect_sha256,
             'coverage_sha256', i.coverage_sha256)
           ORDER BY i.id)
    INTO v_gifts_agree, v_gifts, v_sources
    FROM private.accounting_release_gifts AS g
    JOIN private.accounting_posting_intents AS i
      ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
   WHERE g.tenant_id = NEW.tenant_id
     AND g.release_id = NEW.id;

  SELECT pg_catalog.count(*) = pg_catalog.jsonb_array_length(v_mapping -> 'units')
         AND pg_catalog.bool_and(
           (m.fund_id = l.fund_id AND m.amount = c.amount
            AND (l.missionary_id IS NULL OR EXISTS (
              SELECT 1 FROM private.accounting_mapping_assignments AS a
               WHERE a.tenant_id = NEW.tenant_id
                 AND a.legal_entity_id = NEW.legal_entity_id
                 AND a.destination = NEW.destination
                 AND a.source_family = NEW.source_family
                 AND a.version = NEW.mapping_version
                 AND a.missionary_id = l.missionary_id
                 AND a.fund_id = l.fund_id))) IS TRUE)
    INTO v_funds_agree
    FROM private.accounting_release_gifts AS g
    JOIN private.accounting_coverage_units AS c
      ON c.tenant_id = g.tenant_id AND c.posting_intent_id = g.posting_intent_id
    JOIN private.accounting_effect_lines AS l
      ON l.tenant_id = c.tenant_id
     AND l.posting_intent_id = c.posting_intent_id
     AND l.ordinal = c.covered_by_ordinal
    LEFT JOIN pg_catalog.jsonb_to_recordset(v_mapping -> 'units') AS m(
           posting_intent_id UUID, posted_gift_line_id UUID, fund_id UUID, amount BIGINT)
      ON m.posting_intent_id = c.posting_intent_id
     AND m.posted_gift_line_id = c.posted_gift_line_id
   WHERE g.tenant_id = NEW.tenant_id
     AND g.release_id = NEW.id;

  WITH agreed AS MATERIALIZED (
    SELECT g.posting_intent_id, t.*
      FROM private.accounting_release_gifts AS g
     CROSS JOIN LATERAL private.accounting_gift_line_terms(g.tenant_id, g.posted_gift_id) AS t
     WHERE g.tenant_id = NEW.tenant_id
       AND g.release_id = NEW.id
  )
  SELECT pg_catalog.bool_and(
           (l.credit_amount IS NOT NULL
            AND (l.account_role, l.activity, l.donor_restriction, l.support_condition)
              = (x.account_role, x.activity, x.donor_restriction, x.support_condition)
            AND a.answer ->> 'terms_key' IS NOT DISTINCT FROM t.terms_key
            AND a.answer ->> 'terms_version' IS NOT DISTINCT FROM t.terms_version::TEXT) IS TRUE),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', a.answer -> 'posted_gift_line_id',
             'terms_key', a.answer -> 'terms_key',
             'terms_version', a.answer -> 'terms_version')
           ORDER BY g.ordinal, a.place)
    INTO v_terms_in_force, v_terms
    FROM private.accounting_release_gifts AS g
    JOIN private.accounting_posting_intents AS i
      ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
   CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
           i.intent_content::JSONB #> '{eligibility,lines}') WITH ORDINALITY AS a(answer, place)
    LEFT JOIN private.accounting_coverage_units AS c
      ON c.tenant_id = i.tenant_id
     AND c.posting_intent_id = i.id
     AND c.posted_gift_line_id = (a.answer ->> 'posted_gift_line_id')::UUID
    LEFT JOIN private.accounting_effect_lines AS l
      ON l.tenant_id = c.tenant_id
     AND l.posting_intent_id = c.posting_intent_id
     AND l.ordinal = c.covered_by_ordinal
    LEFT JOIN agreed AS t
      ON t.posting_intent_id = c.posting_intent_id
     AND t.posted_gift_line_id = c.posted_gift_line_id
    LEFT JOIN LATERAL private.accounting_gift_line_credit(
           l.purpose = 'fee_cover', t.donor_restriction, t.support_condition, t.held_as) AS x
      ON true
   WHERE g.tenant_id = NEW.tenant_id
     AND g.release_id = NEW.id;

  IF (v_gifts_agree
      AND v_terms_in_force
      AND v_terms = v_review -> 'terms'
      AND v_gifts = v_review -> 'gifts'
      AND v_review -> 'lines' = (
        SELECT pg_catalog.jsonb_agg(s.line OPERATOR(pg_catalog.-) 'gifts' ORDER BY s.place)
          FROM pg_catalog.jsonb_array_elements(v_lines) WITH ORDINALITY AS s(line, place))
      AND v_review -> 'accounts' = (
        SELECT pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'role', a.account_role, 'account_id', a.account_id,
                   'number', a.number, 'name', a.name)
                 ORDER BY a.account_role COLLATE "C" DESC)
          FROM private.accounting_accounts AS a
         WHERE a.tenant_id = NEW.tenant_id
           AND a.legal_entity_id = NEW.legal_entity_id
           AND a.native_preparation = NEW.native_preparation
           AND a.retired_at IS NULL
           AND v_lines @> pg_catalog.jsonb_build_array(
             pg_catalog.jsonb_build_object('role', a.account_role)))
      AND v_review @> pg_catalog.jsonb_build_object(
        'tenant_id', NEW.tenant_id,
        'legal_entity_id', NEW.legal_entity_id,
        'destination', pg_catalog.jsonb_build_object(
          'kind', NEW.destination, 'native_preparation', NEW.native_preparation),
        'policy', pg_catalog.jsonb_build_object('version', NEW.policy_version),
        'mapping', pg_catalog.jsonb_build_object('version', NEW.mapping_version),
        'period', pg_catalog.jsonb_build_object('start', NEW.period_start),
        'currency', NEW.currency,
        'totals', pg_catalog.jsonb_build_object(
          'gifts', NEW.gift_count, 'amount', NEW.amount))
      AND v_mapping ->> 'outcome' = 'covered'
      AND v_mapping ->> 'destination' = NEW.destination
      AND v_mapping #> '{mapping,version}' = pg_catalog.to_jsonb(NEW.mapping_version)
      AND v_mapping #> '{mapping,sha256}' = v_review #> '{mapping,sha256}'
      AND v_mapping -> 'sources' = v_sources
      AND v_funds_agree
      AND (SELECT a.content FROM private.accounting_evidence_artifacts AS a
            WHERE a.tenant_id = NEW.tenant_id AND a.release_id = NEW.id)
          = private.accounting_release_evidence(NEW.tenant_id, NEW.id)) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_release_incomplete'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.jsonb_object_agg(a.account ->> 'role', a.account ->> 'account_id')
    INTO v_accounts
    FROM pg_catalog.jsonb_array_elements(v_review -> 'accounts') AS a(account);

  SELECT pg_catalog.count(*) INTO v_posted
    FROM private.accounting_release_gifts AS g
    JOIN private.accounting_posting_intents AS i
      ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
    JOIN private.accounting_entries AS e
      ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
   WHERE g.tenant_id = NEW.tenant_id
     AND g.release_id = NEW.id
     AND (e.legal_entity_id, e.native_preparation, e.origin, e.entry_kind, e.entry_date,
          e.currency, e.amount, e.reason, e.policy_version, e.policy_sha256,
          e.posted_by, e.posted_by_assignment_id)
       = (NEW.legal_entity_id, NEW.native_preparation, 'source_fact', 'release', i.accounting_date,
          i.currency, i.amount, NEW.reason, i.policy_version, i.policy_sha256,
          NEW.released_by, NEW.released_by_assignment_id)
     AND pg_catalog.num_nonnulls(e.reference, e.correction, e.corrects_entry_id) = 0
     AND NOT EXISTS (
       SELECT 1
         FROM (
           SELECT l.ordinal, v_accounts ->> l.account_role AS account_id, l.account_role,
                  l.debit_amount, l.credit_amount, l.fund_id, l.missionary_id,
                  COALESCE(l.donor_restriction, 'not_applicable') AS donor_restriction
             FROM private.accounting_effect_lines AS l
            WHERE l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id
         ) AS asked
         FULL JOIN (
           SELECT n.ordinal, n.account_id::TEXT AS account_id, n.account_role,
                  n.debit_amount, n.credit_amount, n.fund_id, n.missionary_id,
                  n.donor_restriction
             FROM private.accounting_entry_lines AS n
            WHERE n.tenant_id = e.tenant_id AND n.entry_id = e.id
         ) AS booked
           ON booked.ordinal = asked.ordinal
        WHERE (asked.*) IS DISTINCT FROM (booked.*)
     );

  IF v_posted <> NEW.gift_count THEN
    RAISE EXCEPTION 'accounting_release_not_posted'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_release_complete()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_complete()
  TO postgres;

CREATE OR REPLACE FUNCTION private.accounting_release_lines(p_tenant_id UUID, p_release_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'side', s.side,
             'role', s.account_role,
             'fund_id', s.fund_id,
             'donor_restriction', s.donor_restriction,
             'purpose', s.purpose,
             'amount', s.amount,
             'gifts', s.gifts)
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id,
                    s.purpose COLLATE "C" DESC, s.donor_restriction COLLATE "C")
    FROM (
      SELECT CASE WHEN l.debit_amount IS NULL THEN 'credit' ELSE 'debit' END AS side,
             l.account_role, l.fund_id, l.donor_restriction, l.purpose,
             pg_catalog.sum(COALESCE(l.debit_amount, l.credit_amount))::BIGINT AS amount,
             pg_catalog.jsonb_agg(DISTINCT g.posted_gift_id) AS gifts
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_effect_lines AS l
          ON l.tenant_id = g.tenant_id AND l.posting_intent_id = g.posting_intent_id
       WHERE g.tenant_id = p_tenant_id
         AND g.release_id = p_release_id
       GROUP BY 1, 2, 3, 4, 5
    ) AS s;
$$;

REVOKE ALL ON FUNCTION private.accounting_release_lines(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_lines(UUID, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_release_evidence(p_tenant_id UUID, p_release_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'manifest_version', 1,
    'release_id', r.id,
    'tenant_id', r.tenant_id,
    'legal_entity_id', r.legal_entity_id,
    'sequence', r.sequence,
    'destination', pg_catalog.jsonb_build_object(
      'kind', r.destination, 'native_preparation', r.native_preparation),
    'source_family', r.source_family,
    'period_start', r.period_start,
    'policy_version', r.policy_version,
    'mapping_version', r.mapping_version,
    'review_sha256', r.review_sha256,
    'mapping_coverage_sha256', r.mapping_coverage_sha256,
    'released_at', pg_catalog.to_char(
      r.released_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'released_by', r.released_by,
    'released_by_assignment_id', r.released_by_assignment_id,
    'command_id', r.command_id,
    'gifts', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posting_intent_id', i.id,
                 'posted_gift_id', i.posted_gift_id,
                 'revision', i.source_revision,
                 'amount', i.amount,
                 'intent_sha256', i.intent_sha256,
                 'effect_sha256', i.effect_sha256,
                 'coverage_sha256', i.coverage_sha256)
               ORDER BY g.ordinal)
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
       WHERE g.tenant_id = r.tenant_id AND g.release_id = r.id),
    'control_totals', pg_catalog.jsonb_build_object(
      'currency', r.currency,
      'gifts', r.gift_count,
      'amount', r.amount,
      'funds', (
        SELECT pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'fund_id', f.fund_id, 'debits', f.debits, 'credits', f.credits)
                 ORDER BY f.fund_id)
          FROM (
            SELECT l.fund_id,
                   pg_catalog.sum(l.debit_amount) AS debits,
                   pg_catalog.sum(l.credit_amount) AS credits
              FROM private.accounting_release_gifts AS g
              JOIN private.accounting_effect_lines AS l
                ON l.tenant_id = g.tenant_id AND l.posting_intent_id = g.posting_intent_id
             WHERE g.tenant_id = r.tenant_id AND g.release_id = r.id
             GROUP BY l.fund_id
          ) AS f))
  )::TEXT
    FROM private.accounting_releases AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.id = p_release_id;
$$;

REVOKE ALL ON FUNCTION private.accounting_release_evidence(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_evidence(UUID, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_source(p_tenant_id UUID, p_posting_intent_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'contribution_id', p.donation_id,
           'release_id', r.id,
           'release_sequence', r.sequence)
    FROM private.accounting_release_gifts AS g
    JOIN private.accounting_releases AS r
      ON r.tenant_id = g.tenant_id AND r.id = g.release_id
    JOIN public.posted_gifts AS p
      ON p.tenant_id = g.tenant_id AND p.id = g.posted_gift_id
   WHERE g.tenant_id = p_tenant_id
     AND g.posting_intent_id = p_posting_intent_id;
$$;

REVOKE ALL ON FUNCTION private.native_entry_source(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_source(UUID, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_posted_gifts_changed(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_before DATE
)
RETURNS BIGINT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN (
    SELECT pg_catalog.count(*)
      FROM private.accounting_entries AS e
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date < p_before
       AND i.posted_gift_id IN (
         SELECT l.posted_gift_id
           FROM public.posted_gift_entries AS l
          WHERE l.tenant_id = p_tenant_id
          GROUP BY l.posted_gift_id
         HAVING pg_catalog.sum(l.amount_delta_cents) FILTER (
                  WHERE l.entry_kind IN ('refund_reversal', 'refund_reinstatement',
                                         'dispute_reversal', 'dispute_reinstatement')) < 0
             OR pg_catalog.bool_or(l.entry_kind IN ('void', 'write_off', 'correction_delta'))
          UNION ALL
         SELECT s.posted_gift_id
           FROM public.posted_gift_successors AS s
          WHERE s.tenant_id = p_tenant_id
            AND s.action <> 'anonymity_correction'
          UNION ALL
         SELECT f.posted_gift_id
           FROM public.contribution_dating_facts AS f
          WHERE f.tenant_id = p_tenant_id
            AND f.revision > 1)
  );
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_posted_gifts_changed(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_posted_gifts_changed(UUID, UUID, BIGINT, DATE)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_mapping_waiting(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_from DATE,
  p_missionary_ids UUID[]
)
RETURNS TABLE (
  missionary_id UUID,
  currency TEXT,
  gifts BIGINT,
  amount BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT l.missionary_id,
         g.currency,
         pg_catalog.count(DISTINCT l.posted_gift_id),
         pg_catalog.sum(l.amount + c.corrected)::BIGINT
    FROM private.posted_gift_line_targets AS l
    JOIN public.posted_gifts AS g
      ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
   CROSS JOIN LATERAL (
     SELECT COALESCE(pg_catalog.sum(e.amount_delta_cents), 0) AS corrected
       FROM public.posted_gift_entries AS e
      WHERE e.tenant_id = l.tenant_id
        AND e.posted_gift_id = l.posted_gift_id
        AND e.posted_gift_line_id = l.id
        AND e.entry_kind = 'correction_delta'
   ) AS c
    LEFT JOIN public.payment_account_bindings AS b
      ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
   WHERE l.tenant_id = p_tenant_id
     AND g.legal_entity_id = p_legal_entity_id
     AND l.missionary_id = ANY (p_missionary_ids)
     AND l.amount + c.corrected > 0
     AND g.gift_date >= p_from
     AND NOT g.recorded_outside_asym
     AND (b.livemode IS NOT FALSE
          OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE)
     AND NOT EXISTS (
       SELECT 1 FROM public.posted_gift_entries AS e
        WHERE e.tenant_id = g.tenant_id
          AND e.posted_gift_id = g.id
          AND e.entry_kind IN ('void', 'write_off'))
     AND NOT EXISTS (
       SELECT 1 FROM public.posted_gift_successors AS s
        WHERE s.tenant_id = g.tenant_id
          AND s.posted_gift_id = g.id
          AND s.action = 'imported_void')
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS i
        WHERE i.tenant_id = g.tenant_id
          AND i.posted_gift_id = g.id)
   GROUP BY 1, 2;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_mapping_waiting(UUID, UUID, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_mapping_waiting(UUID, UUID, DATE, UUID[])
  TO tenant_guard;

DO $patch$
DECLARE
  v_text TEXT := pg_catalog.pg_get_functiondef(
    'private.accounting_gifts_left(uuid,uuid,date,uuid[])'::REGPROCEDURE);
  v_old CONSTANT TEXT := $old$  v_zone := private.accounting_opening_zone(p_tenant_id, p_legal_entity_id, p_before);
$old$;
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_old, ''))
     <> pg_catalog.length(v_old) THEN
    RAISE EXCEPTION 'Unexpected private.accounting_gifts_left text';
  END IF;

  EXECUTE pg_catalog.replace(v_text, v_old, $new$  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');
$new$);
END;
$patch$;

CREATE OR REPLACE FUNCTION private.accounting_terms_sets(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_from DATE
)
RETURNS TABLE (
  fund_id UUID,
  terms_key TEXT,
  words TEXT,
  waiting JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_mapping BIGINT;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT v.version INTO v_mapping
    FROM private.accounting_mapping_in_force(
      p_tenant_id, p_legal_entity_id, 'core_ledger', 'posted_contributions') AS v;

  RETURN QUERY
  WITH waiting AS MATERIALIZED (
    SELECT g.id, g.currency
      FROM public.posted_gifts AS g
      LEFT JOIN public.payment_account_bindings AS b
        ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
     WHERE g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
       AND g.posting_kind = 'online_intake'
       AND NOT g.recorded_outside_asym
       AND (p_from IS NULL OR g.gift_date >= p_from)
       AND (b.livemode IS NOT FALSE
            OR ((SELECT private.accounting_environment()) IN ('disposable', 'shared')) IS TRUE)
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS i
          WHERE i.tenant_id = g.tenant_id
            AND i.posted_gift_id = g.id)
       AND NOT EXISTS (
         SELECT 1 FROM public.posted_gift_entries AS e
          WHERE e.tenant_id = g.tenant_id
            AND e.posted_gift_id = g.id
            AND e.entry_kind IN ('void', 'write_off'))
       AND NOT EXISTS (
         SELECT 1 FROM public.posted_gift_successors AS s
          WHERE s.tenant_id = g.tenant_id
            AND s.posted_gift_id = g.id
            AND s.action = 'imported_void')
  ), held AS (
    SELECT s.fund_id, CASE WHEN s.fund_id IS NOT NULL THEN t.terms_key END AS terms_key,
           CASE WHEN s.fund_id IS NOT NULL THEN t.words END AS words,
           l.posted_gift_id, g.currency, l.amount + c.corrected AS amount
      FROM waiting AS g
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant_id AND l.posted_gift_id = g.id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
     CROSS JOIN LATERAL private.accounting_line_terms(l.purpose_snapshot) AS t
      LEFT JOIN private.accounting_mapping_assignments AS a
        ON a.tenant_id = l.tenant_id
       AND a.legal_entity_id = l.legal_entity_id
       AND a.destination = 'core_ledger'
       AND a.source_family = 'posted_contributions'
       AND a.version = v_mapping
       AND a.missionary_id = COALESCE(l.missionary_id, f.missionary_id)
     CROSS JOIN LATERAL (
       SELECT CASE WHEN t.terms_key IS NULL THEN NULL
                   WHEN pg_catalog.starts_with(t.terms_key, 'missionary:') THEN a.fund_id
                   WHEN f.missionary_id IS NULL THEN l.fund_id END AS fund_id
     ) AS s
     CROSS JOIN LATERAL (
       SELECT COALESCE(pg_catalog.sum(e.amount_delta_cents), 0) AS corrected
         FROM public.posted_gift_entries AS e
        WHERE e.tenant_id = l.tenant_id
          AND e.posted_gift_id = l.posted_gift_id
          AND e.posted_gift_line_id = l.id
          AND e.entry_kind = 'correction_delta'
     ) AS c
     WHERE NOT l.is_fee_cover
       AND CASE WHEN COALESCE(l.missionary_id, f.missionary_id) IS NULL THEN true
                WHEN a.fund_id IS NULL THEN false
                WHEN pg_catalog.starts_with(COALESCE(t.terms_key, 'missionary:'), 'missionary:') THEN true
                ELSE NOT EXISTS (
                  SELECT 1 FROM private.accounting_terms_decisions AS d
                   WHERE d.tenant_id = l.tenant_id
                     AND d.legal_entity_id = l.legal_entity_id
                     AND d.fund_id = l.fund_id
                     AND d.terms_key = t.terms_key) END
       AND l.amount + c.corrected > 0
       AND NOT EXISTS (
         SELECT 1 FROM public.posted_gift_successors AS s
           JOIN private.posted_gift_line_targets AS n
             ON n.tenant_id = s.tenant_id AND n.id = s.posted_gift_line_id
          WHERE s.tenant_id = l.tenant_id
            AND s.posted_gift_id = l.posted_gift_id
            AND s.posted_gift_line_id = l.id
            AND s.action = 'fund_correction'
            AND (n.missionary_id IS NOT NULL OR a.fund_id IS NOT NULL))
  ), summed AS (
    SELECT h.fund_id, h.terms_key, h.currency,
           pg_catalog.count(DISTINCT h.posted_gift_id) AS gifts,
           pg_catalog.sum(h.amount)::BIGINT AS amount,
           CASE WHEN pg_catalog.bool_and(h.words IS NOT NULL) THEN pg_catalog.max(h.words COLLATE "C") END AS words
      FROM held AS h
     GROUP BY h.fund_id, h.terms_key, h.currency
  ), awaited AS (
    SELECT s.fund_id, s.terms_key,
           CASE WHEN pg_catalog.bool_and(s.words IS NOT NULL) THEN pg_catalog.max(s.words COLLATE "C") END AS words,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'currency', s.currency, 'gifts', s.gifts, 'amount', s.amount)
             ORDER BY s.currency COLLATE "C") AS money
      FROM summed AS s
     GROUP BY s.fund_id, s.terms_key
  ), decided AS (
    SELECT DISTINCT ON (d.fund_id, d.terms_key)
           d.fund_id, d.terms_key,
           CASE WHEN f.missionary_id IS NULL THEN t.words END AS words
      FROM private.accounting_terms_decisions AS d
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = d.tenant_id AND l.id = d.read_from_line_id
      JOIN public.funds AS f
        ON f.tenant_id = d.tenant_id AND f.id = d.fund_id
     CROSS JOIN LATERAL private.accounting_line_terms(l.purpose_snapshot) AS t
     WHERE d.tenant_id = p_tenant_id
       AND d.legal_entity_id = p_legal_entity_id
     ORDER BY d.fund_id, d.terms_key, d.version DESC
  )
  SELECT COALESCE(a.fund_id, d.fund_id),
         COALESCE(a.terms_key, d.terms_key),
         CASE WHEN a.terms_key IS NULL THEN d.words ELSE a.words END,
         COALESCE(a.money, '[]'::JSONB)
    FROM awaited AS a
    FULL JOIN decided AS d
      ON d.fund_id = a.fund_id AND d.terms_key = a.terms_key;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_terms_sets(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_terms_sets(UUID, UUID, DATE)
  TO tenant_guard;

DROP FUNCTION private.accounting_refund_release_complete(private.accounting_releases);
DROP FUNCTION private.accounting_refund_complete(private.accounting_posting_intents);
DROP FUNCTION private.accounting_effect_parts(uuid, uuid);
DROP FUNCTION private.accounting_funds_named(uuid, jsonb);
DROP FUNCTION private.accounting_gift_standing(uuid, uuid, jsonb);
DROP FUNCTION private.accounting_opening_zone(uuid, uuid, date);
DROP FUNCTION private.accounting_opening_covers_gift(uuid, uuid, date, timestamp with time zone);
DROP FUNCTION private.accounting_reduction_fund(jsonb, jsonb);
DROP FUNCTION private.accounting_refund_candidate(uuid, uuid, tenant_guard.command_context, date, uuid, jsonb, boolean, text);
DROP FUNCTION private.accounting_refund_choices_valid(jsonb);
DROP FUNCTION private.accounting_refund_fact_id(uuid, text, text);
DROP FUNCTION private.accounting_refund_facts(uuid, uuid, date, timestamp with time zone, uuid[], uuid, uuid);
DROP FUNCTION private.accounting_refund_facts_stored(uuid, uuid, date, timestamp with time zone, uuid[], uuid, uuid);
DROP FUNCTION private.accounting_refund_parts(uuid, uuid, jsonb, text, jsonb, jsonb);
DROP FUNCTION private.accounting_refund_totals(jsonb);
DROP FUNCTION private.accounting_refund_turns(uuid, uuid, date, timestamp with time zone, uuid, text, jsonb, boolean);
DROP FUNCTION private.accounting_restricted_balances(uuid, uuid, bigint, uuid[]);
DROP FUNCTION private.accounting_store_refund(uuid, uuid, bigint, text, jsonb, uuid);

ALTER TABLE private.accounting_native_decisions
  DROP CONSTRAINT accounting_native_decisions_zone_check,
  DROP COLUMN tax_time_zone;

ALTER TABLE private.accounting_releases
  DROP CONSTRAINT accounting_releases_holds_check,
  DROP COLUMN holds,
  ALTER COLUMN mapping_coverage_content SET NOT NULL,
  ALTER COLUMN mapping_coverage_sha256 SET NOT NULL;

DROP INDEX private.accounting_coverage_units_gift_idx;
ALTER TABLE private.accounting_coverage_units
  DROP CONSTRAINT accounting_coverage_units_line_key,
  ADD CONSTRAINT accounting_coverage_units_pkey
    PRIMARY KEY (tenant_id, posting_intent_id, posted_gift_line_id);

ALTER TABLE private.accounting_entry_lines
  DROP CONSTRAINT accounting_entry_lines_missionary_check,
  ADD CONSTRAINT accounting_entry_lines_missionary_check
    CHECK (((missionary_id IS NULL) OR (account_role = ANY (ARRAY['contribution_income'::text, 'conditional_gift_liability'::text, 'agent_gift_liability'::text]))));

ALTER TABLE private.accounting_effect_lines
  DROP CONSTRAINT accounting_effect_lines_missionary_check,
  ADD CONSTRAINT accounting_effect_lines_missionary_check
    CHECK (((missionary_id IS NULL) OR (((purpose = 'gift'::text) AND (credit_amount IS NOT NULL)) IS TRUE))),
  DROP CONSTRAINT accounting_effect_lines_shape_check,
  ADD CONSTRAINT accounting_effect_lines_shape_check
    CHECK ((
CASE account_role
    WHEN 'processor_clearing'::text THEN ((debit_amount > 0) AND (credit_amount IS NULL) AND (num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0))
    WHEN 'contribution_income'::text THEN ((credit_amount > 0) AND (debit_amount IS NULL) AND (activity = 'contribution'::text) AND (fund_id IS NOT NULL) AND
    CASE purpose
        WHEN 'gift'::text THEN ((donor_restriction = ANY (ARRAY['with_donor_restrictions'::text, 'without_donor_restrictions'::text])) AND (support_condition = 'unconditional'::text))
        WHEN 'fee_cover'::text THEN ((donor_restriction = 'without_donor_restrictions'::text) AND (support_condition = 'not_applicable'::text))
        ELSE NULL::boolean
    END)
    WHEN 'conditional_gift_liability'::text THEN ((credit_amount > 0) AND (debit_amount IS NULL) AND (activity = 'contribution'::text) AND (purpose = 'gift'::text) AND (fund_id IS NOT NULL) AND (donor_restriction = 'not_applicable'::text) AND (support_condition = 'conditional'::text))
    WHEN 'agent_gift_liability'::text THEN ((credit_amount > 0) AND (debit_amount IS NULL) AND (activity = 'held_for_others'::text) AND (purpose = 'gift'::text) AND (fund_id IS NOT NULL) AND (donor_restriction = 'not_applicable'::text) AND (support_condition = 'not_applicable'::text))
    ELSE NULL::boolean
END IS TRUE));

ALTER TABLE private.accounting_posting_intents
  DROP CONSTRAINT accounting_posting_intents_returns_fk,
  DROP CONSTRAINT accounting_posting_intents_gift_intent_fk,
  DROP CONSTRAINT accounting_posting_intents_returns_key,
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  DROP CONSTRAINT accounting_posting_intents_source_key,
  ADD CONSTRAINT accounting_posting_intents_source_key
    UNIQUE (tenant_id, posted_gift_id, source_event),
  DROP CONSTRAINT accounting_posting_intents_event_check,
  ADD CONSTRAINT accounting_posting_intents_event_check
    CHECK ((source_event = 'gift_posted'::text)),
  DROP COLUMN returns_intent_id,
  DROP COLUMN gift_intent_id,
  DROP COLUMN source_fact_id;

NOTIFY pgrst, 'reload schema';

COMMIT;

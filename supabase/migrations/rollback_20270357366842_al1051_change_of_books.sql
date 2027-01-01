-- Rollback of 20270357366842_al1051_change_of_books.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied and after
-- the application that calls these functions is rolled back. It refuses while a Legal Entity
-- has more than one set of books, also when the second is still to come, and while a sign-in
-- for a change exists. From the functions that the migration changed in named places it takes
-- only what the migration added, and stops when it doesn't find it. It restores
-- private.outside_books_refusal with two arguments and the commands that begin and confirm a
-- connection with the arguments they had. The kept days of refunds and disputes go with their
-- table: without a second set of books nothing asks for them. If the migration runs again,
-- entries written before that go by the day Core wrote them.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_destinations, private.accounting_connection_attempts
  IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('private.accounting_cost_fact_id(uuid,text,integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366843 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT 1 FROM private.accounting_destinations WHERE sequence > 1)
     OR EXISTS (
       SELECT 1 FROM private.accounting_connection_attempts
        WHERE replaces_sequence IS NOT NULL) THEN
    RAISE EXCEPTION 'an organization has changed its books or signed in to do so; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.read_accounting_book_changes(UUID, UUID);
DROP FUNCTION public.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID, BIGINT);
DROP FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, DATE, TEXT);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_accounting_book_changes(UUID, UUID);
RESET ROLE;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts
      FROM (VALUES
      ('private.gift_refund_answers(private.gift_refunds)', 1,
       $new$AND (e.processing_status = 'processed'
              OR (e.processing_status = 'deferred'
                  AND e.processing_outcome ->> 'outcome' = 'refund_claimed'
                  AND e.id = p_refund.last_event_id
                  AND e.id IN (p_refund.total_success_event_id, p_refund.earliest_failure_event_id))
              OR (e.processing_status = 'ignored'$new$,
       $old$AND (e.processing_status = 'processed'
              OR (e.processing_status = 'ignored'$old$),
      ('private.native_books_path_refusal(uuid,uuid,boolean)', 1,
       $new$             ) THEN NULL
           WHEN r.refusal = 'external_books_current' AND p_package THEN NULL
           ELSE r.refusal$new$,
       $old$             ) THEN NULL
           ELSE r.refusal$old$),
      ('private.native_books_waiting_for(uuid,uuid,bigint,uuid)', 1,
       $new$             pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package')),
           private.native_books_change_refusal(
             p_tenant_id, p_legal_entity_id,
             p.content::JSONB #>> '{answers,outside_books}', p.opening_date),
           CASE WHEN p.content IS DISTINCT FROM ($new$,
       $old$             pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package')),
           CASE WHEN p.content IS DISTINCT FROM ($old$),
      ('tenant_guard.prepare_native_books(uuid,uuid,bigint,jsonb,boolean,text,uuid,uuid)', 1,
       $new$  v_problem := private.native_books_change_refusal(
    v_ctx.tenant_id, v_entity, p_answers ->> 'outside_books', v_opening.opening_date);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  ELSIF v_opening.opening_date NOT IN (
    v_year_start,$new$,
       $old$  IF v_opening.opening_date NOT IN (
    v_year_start,$old$),
      ('tenant_guard.approve_native_books(uuid,uuid,bigint,text,boolean,text,uuid,uuid)', 1,
       $new$    tenant_id, legal_entity_id, sequence, kind, effective_from,
    replaces_sequence, replaces_effective_from, native_preparation, native_outcome
  )
  SELECT v_ctx.tenant_id, v_entity, COALESCE(b.sequence, 0) + 1, 'core_ledger', v_now,
         b.sequence, b.effective_from, p_preparation, 'approved'
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity) AS b;
$new$,
       $old$    tenant_id, legal_entity_id, sequence, kind, effective_from,
    native_preparation, native_outcome
  )
  VALUES (
    v_ctx.tenant_id, v_entity, 1, 'core_ledger', v_now, p_preparation, 'approved'
  );
$old$),
      ('tenant_guard.read_accounting_connection(uuid,uuid)', 1,
       $new$               'environment', t.environment,
               'expires_at', t.expires_at,
               'replaces_sequence', t.replaces_sequence,
               'companies', ($new$,
       $old$               'environment', t.environment,
               'expires_at', t.expires_at,
               'companies', ($old$),
      ('tenant_guard.read_accounting_connection(uuid,uuid)', 2,
       $new$               'currency', t.external_currency,
               'expires_at', t.expires_at,
               'replaces_sequence', t.replaces_sequence
$new$,
       $old$               'currency', t.external_currency,
               'expires_at', t.expires_at
$old$),
      ('tenant_guard.read_accounting_connection(uuid,uuid)', 3,
       $new$         AND c.ended_at IS NULL
         AND c.destination_sequence = (
           SELECT b.sequence
             FROM private.outside_books_current(v_ctx.tenant_id, v_entity) AS b)
$new$,
       $old$         AND c.ended_at IS NULL
       ORDER BY c.destination_sequence DESC
       LIMIT 1
$old$),
      ('tenant_guard.consume_accounting_connection(uuid,text,text,text,uuid)', 1,
       $new$v_refusal := private.outside_books_refusal(
    v_ctx.tenant_id, v_entity, v_attempt.replaces_sequence);$new$,
       $old$v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);$old$),
      ('tenant_guard.place_accounting_login(uuid,uuid,text,timestamptz,uuid)', 1,
       $new$v_refusal := private.outside_books_refusal(
    v_ctx.tenant_id, v_entity, v_attempt.replaces_sequence);$new$,
       $old$v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);$old$),
      ('tenant_guard.stage_accounting_connection(uuid,uuid,jsonb,text[],text,text,timestamptz,timestamptz,timestamptz,uuid)', 1,
       $new$             external_id TEXT, name TEXT, country TEXT, currency TEXT, connection_id TEXT)
     WHERE private.outside_books_company_refusal(
             v_ctx.tenant_id, v_entity, v_attempt.provider, v_attempt.environment,
             ARRAY[c.external_id]) IS NULL;
$new$,
       $old$             external_id TEXT, name TEXT, country TEXT, currency TEXT, connection_id TEXT);
$old$),
      ('tenant_guard.stage_accounting_connection(uuid,uuid,jsonb,text[],text,text,timestamptz,timestamptz,timestamptz,uuid)', 2,
       $new$v_refusal := COALESCE(
    private.outside_books_refusal(v_ctx.tenant_id, v_entity, v_attempt.replaces_sequence),
    private.outside_books_company_refusal(
      v_ctx.tenant_id, v_entity, v_attempt.provider, v_attempt.environment, ARRAY(
        SELECT c.external_id
          FROM pg_catalog.jsonb_to_recordset(p_companies) AS c(external_id TEXT))));$new$,
       $old$v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);$old$),
      ('tenant_guard.begin_accounting_connection(uuid,uuid,text,text,text[],text,uuid,bigint)', 1,
       $new$    pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'attempt_id', v_attempt,
      'provider', p_provider,
      'environment', p_environment,
      'replaces_sequence', p_replaces_sequence,
      'correlation_id', p_correlation_id
    ))
$new$,
       $old$    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'attempt_id', v_attempt,
      'provider', p_provider,
      'environment', p_environment,
      'correlation_id', p_correlation_id
    )
$old$),
      ('tenant_guard.begin_accounting_connection(uuid,uuid,text,text,text[],text,uuid,bigint)', 2,
       $new$'started', v_now + INTERVAL '10 minutes',
    p_replaces_sequence
  );$new$,
       $old$'started', v_now + INTERVAL '10 minutes'
  );$old$),
      ('tenant_guard.begin_accounting_connection(uuid,uuid,text,text,text[],text,uuid,bigint)', 3,
       $new$    session_id, status, expires_at, replaces_sequence
  )$new$,
       $old$    session_id, status, expires_at
  )$old$),
      ('tenant_guard.begin_accounting_connection(uuid,uuid,text,text,text[],text,uuid,bigint)', 4,
       $new$v_problem := private.outside_books_refusal(v_ctx.tenant_id, v_entity, p_replaces_sequence);$new$,
       $old$v_problem := private.outside_books_refusal(v_ctx.tenant_id, v_entity);$old$),
      ('tenant_guard.begin_accounting_connection(uuid,uuid,text,text,text[],text,uuid,bigint)', 5,
       $new$p_correlation_id uuid, p_replaces_sequence bigint DEFAULT NULL::bigint)
 RETURNS jsonb$new$,
       $old$p_correlation_id uuid)
 RETURNS jsonb$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 1,
       $new$      'reason', v_problem,
      'replaces_sequence', v_attempt.replaces_sequence,
      'first_day', p_first_day,
      'command_id', p_command_id,
$new$,
       $old$      'reason', v_problem,
      'command_id', p_command_id,
$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 2,
       $new$  IF v_problem IS NULL OR v_refusal IN (
    'books_exist', 'books_changed', 'change_scheduled', 'native_books_current') THEN
$new$,
       $old$  IF v_problem IS NULL OR v_refusal = 'books_exist' THEN
$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 3,
       $new$        v_ctx.tenant_id, v_connection, v_entity, COALESCE(v_books.sequence, 0) + 1,
        v_attempt.provider, v_attempt.environment,
$new$,
       $old$        v_ctx.tenant_id, v_connection, v_entity, 1, v_attempt.provider, v_attempt.environment,
$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 4,
       $new$        tenant_id, legal_entity_id, sequence, kind, effective_from,
        replaces_sequence, replaces_effective_from, first_day, time_zone, change_reason
      )
      VALUES (
        v_ctx.tenant_id, v_entity, COALESCE(v_books.sequence, 0) + 1, v_attempt.provider,
        COALESCE(p_first_day::TIMESTAMP AT TIME ZONE v_zone, v_now),
        v_books.sequence, v_books.effective_from, p_first_day, v_zone, v_reason
      );
$new$,
       $old$        tenant_id, legal_entity_id, sequence, kind, effective_from
      )
      VALUES (v_ctx.tenant_id, v_entity, 1, v_attempt.provider, v_now);
$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 5,
       $new$    SELECT b.sequence, b.effective_from INTO v_books
      FROM private.outside_books_current(v_ctx.tenant_id, v_entity) AS b;
    v_now := pg_catalog.clock_timestamp();
    v_connection$new$,
       $old$    v_now := pg_catalog.clock_timestamp();
    v_connection$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 6,
       $new$    v_problem := 'connected_company_unreached';
  ELSE
    v_problem := private.outside_books_company_refusal(
      v_ctx.tenant_id, v_entity, v_attempt.provider, v_attempt.environment,
      ARRAY[COALESCE(v_attempt.external_id, v_candidate.external_id)]);
  END IF;
$new$,
       $old$    v_problem := 'connected_company_unreached';
  END IF;
$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 7,
       $new$       AND c.ended_at IS NULL
       -- Who changes the books may have lost the old ones: nobody needs that login to stop.
       -- A company that no longer keeps the books of its entity holds up no other entity.
       AND c.legal_entity_id <> v_entity
       AND c.destination_sequence >= (
         SELECT b.sequence
           FROM private.outside_books_current(v_ctx.tenant_id, c.legal_entity_id) AS b)
       AND c.id <> ALL (v_attempt.reached_connection_ids)
$new$,
       $old$       AND c.ended_at IS NULL
       AND c.id <> ALL (v_attempt.reached_connection_ids)
$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 8,
       $new$    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF v_attempt.replaces_sequence IS NULL
     AND (p_first_day IS NOT NULL OR v_reason IS NOT NULL) THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF v_attempt.replaces_sequence IS NOT NULL THEN
    -- The first day begins by this zone, so nobody changes it before the end.
    SELECT COALESCE(le.tax_time_zone, 'UTC') INTO v_zone
      FROM public.legal_entities AS le
     WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
       FOR SHARE;
    v_today := (pg_catalog.clock_timestamp() AT TIME ZONE v_zone)::DATE;

    -- Nothing changes here, so the same review can go on with another day or a reason.
    v_problem := CASE
      WHEN v_refusal IS NOT NULL THEN NULL
      WHEN (p_first_day >= private.books_change_earliest_day(
              v_ctx.tenant_id, v_entity, v_attempt.replaces_sequence, v_today)
            AND p_first_day <= v_today + private.books_change_days_ahead()) IS NOT TRUE
        THEN 'first_day_not_offered'
      WHEN v_reason IS NULL THEN 'reason_missing'
      WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    END;

    IF v_problem IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
    END IF;
  END IF;

  IF v_attempt.login_sha256 IS NOT NULL THEN
$new$,
       $old$    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF v_attempt.login_sha256 IS NOT NULL THEN
$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 9,
       $new$v_refusal := private.outside_books_refusal(
    v_ctx.tenant_id, v_entity, v_attempt.replaces_sequence);$new$,
       $old$v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 10,
       $new$       OR v_done.connected_by <> v_ctx.actor_id
       OR NOT EXISTS (
         SELECT 1 FROM private.accounting_destinations AS d
          WHERE d.tenant_id = v_done.tenant_id
            AND d.legal_entity_id = v_done.legal_entity_id
            AND d.sequence = v_done.destination_sequence
            AND d.first_day IS NOT DISTINCT FROM p_first_day
            AND d.change_reason IS NOT DISTINCT FROM v_reason) THEN
$new$,
       $old$       OR v_done.connected_by <> v_ctx.actor_id THEN
$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 11,
       $new$  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
$new$,
       $old$  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 12,
       $new$  v_now TIMESTAMPTZ;
  v_books RECORD;
  v_reason TEXT;
  v_zone TEXT;
  v_today DATE;
BEGIN
$new$,
       $old$  v_now TIMESTAMPTZ;
BEGIN
$old$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid,date,text)', 13,
       $new$p_correlation_id uuid, p_first_day date DEFAULT NULL::date, p_reason text DEFAULT NULL::text)
 RETURNS jsonb$new$,
       $old$p_correlation_id uuid)
 RETURNS jsonb$old$)
      ) AS v(target, place, new_text, old_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.new_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.new_texts[v_place], ''))
         <> pg_catalog.length(change.new_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.new_texts[v_place], change.old_texts[v_place]);
    END LOOP;

    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;

    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID, BIGINT);
DROP FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, DATE, TEXT);
REVOKE ALL ON FUNCTION tenant_guard.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID)
  TO authenticated;
REVOKE ALL ON FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.begin_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_provider TEXT,
  p_environment TEXT,
  p_scopes TEXT[],
  p_state_sha256 TEXT,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.begin_accounting_connection(
    p_tenant_id, p_legal_entity_id, p_provider, p_environment, p_scopes, p_state_sha256, p_correlation_id
  );
$$;
REVOKE ALL ON FUNCTION public.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID)
  TO authenticated;

CREATE FUNCTION public.confirm_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_attempt_id UUID,
  p_candidate_id UUID,
  p_provider TEXT,
  p_environment TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.confirm_accounting_connection(
    p_tenant_id, p_legal_entity_id, p_attempt_id, p_candidate_id, p_provider,
    p_environment, p_command_id, p_correlation_id
  );
$$;
REVOKE ALL ON FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  TO authenticated;

DROP TRIGGER accounting_destinations_line ON private.accounting_destinations;
DROP FUNCTION private.check_accounting_books_line();
DROP TRIGGER gift_dispute_steps_change_days ON private.gift_dispute_steps;
DROP TRIGGER posted_gift_entries_change_days ON public.posted_gift_entries;
DROP FUNCTION private.keep_gift_change_days();
DROP FUNCTION private.accounting_books_occurrences(UUID, UUID);
DROP TABLE private.gift_change_days;
DROP FUNCTION private.accounting_books_line(UUID, UUID);
REVOKE EXECUTE ON FUNCTION private.accounting_opening_zone(UUID, UUID, DATE)
  FROM tenant_guard;
DROP FUNCTION private.native_books_change_refusal(UUID, UUID, TEXT, DATE);
DROP FUNCTION private.outside_books_company_refusal(UUID, UUID, TEXT, TEXT, TEXT[]);
DROP FUNCTION private.outside_books_current(UUID, UUID);
DROP FUNCTION private.books_change_earliest_day(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.books_change_days_ahead();
DROP FUNCTION private.outside_books_refusal(UUID, UUID, BIGINT);

CREATE FUNCTION private.outside_books_refusal(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS TEXT
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN b.state <> 'not_managed' THEN 'books_exist'
           WHEN EXISTS (
             SELECT 1
               FROM private.accounting_native_preparations AS p
              WHERE p.tenant_id = p_tenant_id
                AND p.legal_entity_id = p_legal_entity_id
                AND NOT EXISTS (
                  SELECT 1
                    FROM private.accounting_native_decisions AS d
                   WHERE d.tenant_id = p.tenant_id
                     AND d.legal_entity_id = p.legal_entity_id
                     AND d.preparation = p.preparation
                )
           ) THEN 'books_in_preparation'
         END
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b;
$$;
REVOKE ALL ON FUNCTION private.outside_books_refusal(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.outside_books_refusal(UUID, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.outside_books_refusal(UUID, UUID) IS
  'Why an outside company can''t become the books of a Legal Entity now, or NULL when nothing stands in the way: the entity has books, or a preparation of books in Core is open. A command that relies on it holds the lock accounting_books:<tenant> (AL-1047).';

ALTER TABLE private.accounting_connection_attempts
  DROP CONSTRAINT accounting_connection_attempts_replaces_fk,
  DROP COLUMN replaces_sequence;
ALTER TABLE private.accounting_destinations
  DROP CONSTRAINT accounting_destinations_change_check,
  DROP COLUMN change_reason,
  DROP COLUMN time_zone,
  DROP COLUMN first_day;
COMMENT ON TABLE private.accounting_destinations IS
  'Where a Legal Entity''s books are kept: one dated line per entity, each row in force until the next one starts. A row is written only when its start is final: a replacement that is still scheduled stays in its own approval record until then. No row means Not managed in Core (AL-3702).';

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Rollback of 20270357366895_al3702_year_end_close.sql. Operator use only; the migration runner
-- never applies it. Run it only while that migration is the newest applied and after the
-- application that calls these functions is rolled back. It refuses while a person has accepted
-- an exception. From the functions that the migration changed in named places it takes only the
-- lines that the migration added, and stops when it doesn't find them. Afterwards no month can
-- close for good, because nothing answers for bank accounts.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_closes, private.bank_evidence_exceptions IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.bank_evidence_exceptions)
     OR EXISTS (
       SELECT 1 FROM private.accounting_closes AS c
        WHERE COALESCE(c.content::JSONB -> 'exceptions', '[]'::JSONB) <> '[]'::JSONB) THEN
    RAISE EXCEPTION 'a person accepted an exception for a bank account; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.accept_bank_evidence_change(UUID, UUID, UUID, BIGINT, TEXT, TEXT, UUID, UUID);
DROP FUNCTION public.read_bank_evidence_changes(UUID, UUID, UUID);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.accept_bank_evidence_change(UUID, UUID, UUID, BIGINT, TEXT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.read_bank_evidence_changes(UUID, UUID, UUID);
RESET ROLE;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
BEGIN
  FOR change IN
    SELECT v.*
      FROM (VALUES
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$      'accepted_accounts', pg_catalog.jsonb_path_query_array(v_exceptions, '$[*].account_id'),
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
$old$,
       $new$      'command_id', p_command_id,
      'correlation_id', p_correlation_id
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$  PERFORM private.accept_bank_evidence(
            v_ctx, (b.item ->> 'reconciliation_id')::UUID,
            (p_period_start + INTERVAL '1 month' - INTERVAL '1 day')::DATE,
            x.item ->> 'reason', p_command_id, p_correlation_id)
     FROM pg_catalog.jsonb_array_elements(v_exceptions) AS x(item)
     JOIN pg_catalog.jsonb_array_elements(v_view -> 'bank_accounts') AS b(item)
       ON b.item -> 'account_id' = x.item -> 'account_id'
    WHERE b.item ->> 'status' = 'evidence_changed';

  INSERT INTO public.audit_logs (
$old$,
       $new$  INSERT INTO public.audit_logs (
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$    v_view || pg_catalog.jsonb_build_object(
      'view_sha256', p_view_sha256,
      'exceptions', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 x.item || pg_catalog.jsonb_build_object(
                   'status', b.item -> 'status',
                   'reconciled_through', b.item -> 'reconciled_through',
                   'reconciliation_id', b.item -> 'reconciliation_id',
                   'difference', COALESCE(
                     NULLIF(b.item -> 'difference', 'null'::JSONB), '"unknown"'::JSONB),
                   'policy_version', v_view #> '{year_end_exception,policy_version}')
                 ORDER BY x.place), '[]'::JSONB)
          FROM pg_catalog.jsonb_array_elements(v_exceptions) WITH ORDINALITY AS x(item, place)
          JOIN pg_catalog.jsonb_array_elements(v_view -> 'bank_accounts') AS b(item)
            ON b.item -> 'account_id' = x.item -> 'account_id')), v_cards);
$old$,
       $new$    v_view || pg_catalog.jsonb_build_object('view_sha256', p_view_sha256), v_cards);
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$    WHEN v_second.asked AND v_second.prepared THEN 'close_needs_second_person'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(v_exceptions) AS x(item)
       WHERE NOT (v_view -> 'bank_accounts') @> pg_catalog.jsonb_build_array(
         pg_catalog.jsonb_build_object(
           'account_id', x.item -> 'account_id', 'may_accept', TRUE))) THEN 'exception_not_possible'
    WHEN v_exceptions <> '[]'::JSONB
      AND ('accounting.confirm_policy'
           = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE
      THEN 'exception_needs_authority'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(v_exceptions) AS x(item)
       WHERE x.item ->> 'reason' !~ '[^[:space:]]') THEN 'exception_reason_missing'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(v_exceptions) AS x(item)
       WHERE pg_catalog.char_length(x.item ->> 'reason') > 500) THEN 'exception_reason_too_long'
$old$,
       $new$    WHEN v_second.asked AND v_second.prepared THEN 'close_needs_second_person'
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$     WHERE (f.finding ->> 'state' = 'clear') IS NOT TRUE
       AND (f.finding ->> 'state' = 'open'
            AND f.finding ->> 'code' IN ('bank_accounts', 'bank_accounts_at_year_end')
            AND NOT EXISTS (
              SELECT 1 FROM pg_catalog.jsonb_array_elements(v_view -> 'bank_accounts') AS b(item)
               WHERE b.item ->> 'status' <> 'reconciled'
                 AND ((b.item -> 'may_accept')::BOOLEAN
                      AND v_exceptions @> pg_catalog.jsonb_build_array(
                        pg_catalog.jsonb_build_object('account_id', b.item -> 'account_id'))
                     ) IS NOT TRUE)) IS NOT TRUE
$old$,
       $new$     WHERE (f.finding ->> 'state' = 'clear') IS NOT TRUE
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$             AND r.content::JSONB #> '{cards,accounts}' = pg_catalog.to_jsonb(v_cards)
             AND (
               SELECT COALESCE(pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'account_id', x.item -> 'account_id', 'reason', x.item -> 'reason')
                        ORDER BY x.place), '[]'::JSONB)
                 FROM pg_catalog.jsonb_array_elements(r.content::JSONB -> 'exceptions')
                      WITH ORDINALITY AS x(item, place)) = v_exceptions
$old$,
       $new$             AND r.content::JSONB #> '{cards,accounts}' = pg_catalog.to_jsonb(v_cards)
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$    pg_catalog.hashtextextended('accounting_mapping:' || v_ctx.tenant_id::TEXT, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_bank_evidence:' || v_ctx.tenant_id::TEXT, 0));
$old$,
       $new$    pg_catalog.hashtextextended('accounting_mapping:' || v_ctx.tenant_id::TEXT, 0));
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$  v_exceptions := (
    SELECT COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'account_id', (x.item ->> 'account_id')::UUID,
               'reason', pg_catalog.btrim(x.item ->> 'reason', E' \t\r\n'))
             ORDER BY (x.item ->> 'account_id')::UUID), '[]'::JSONB)
      FROM pg_catalog.jsonb_array_elements(p_attestation -> 'exceptions') AS x(item));

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
$old$,
       $new$  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$  v_codes TEXT[];
  v_exceptions JSONB;
$old$,
       $new$  v_codes TEXT[];
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$        WHERE pg_catalog.pg_input_is_valid(c.id, 'uuid') IS NOT TRUE)
     OR COALESCE(pg_catalog.jsonb_typeof(p_attestation -> 'exceptions'), 'array') <> 'array'
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_array_elements(p_attestation -> 'exceptions') AS x(item)
        WHERE (pg_catalog.pg_input_is_valid(x.item ->> 'account_id', 'uuid')
               AND pg_catalog.jsonb_typeof(x.item -> 'reason') = 'string') IS NOT TRUE)
     OR (
       SELECT pg_catalog.count(*) > 200
              OR pg_catalog.count(*)
                 <> pg_catalog.count(DISTINCT (x.item ->> 'account_id')::UUID)
         FROM pg_catalog.jsonb_array_elements(p_attestation -> 'exceptions') AS x(item)) THEN
$old$,
       $new$        WHERE pg_catalog.pg_input_is_valid(c.id, 'uuid') IS NOT TRUE) THEN
$new$),
      ('tenant_guard.read_accounting_close(uuid,uuid,date)',
       $old$    'may_accept_exceptions', COALESCE(
      ARRAY['accounting.manage_setup', 'accounting.confirm_policy']
        <@ authz.assignment_capabilities(v_ctx.assignment_id), FALSE),
    'second_person_asked', v_second.asked,
$old$,
       $new$    'second_person_asked', v_second.asked,
$new$),
      ('private.accounting_close_view(uuid,uuid,bigint,date)',
       $old$    'bank_accounts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'account_id', b.account_id, 'status', b.status,
                 'reconciled_through', b.reconciled_through,
                 'reconciliation_id', b.reconciliation_id, 'difference', b.difference,
                 'changes_sha256', b.changes_sha256, 'changes', b.changes,
                 'may_accept', b.may_accept)
               ORDER BY b.number COLLATE "C", b.account_id), '[]'::JSONB)
        FROM private.close_bank_account_states(
          p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS b),
    'year_end_exception', CASE WHEN m.closes_year THEN (
      SELECT pg_catalog.jsonb_build_object(
               'amount', e.amount, 'policy_version', e.policy_version)
        FROM private.close_year_end_exception(p_tenant_id, p_legal_entity_id) AS e) END,
    'statements', pg_catalog.jsonb_build_array(
$old$,
       $new$    'statements', pg_catalog.jsonb_build_array(
$new$),
      ('tenant_guard.read_bank_reconciliations(uuid,uuid)',
       $old$                            'evidence_accepted', CASE
                              WHEN (b.changed -> r.id::TEXT ->> 'evidence_changed')::BOOLEAN
                                THEN r.id IN (
                                  SELECT x.reconciliation_id
                                    FROM private.bank_evidence_accepted(v_ctx.tenant_id, b.id) AS x)
                              ELSE FALSE END,
                            'earlier_changed_to', b.changed -> r.id::TEXT ->> 'earlier_end_date',
$old$,
       $new$                            'earlier_changed_to', b.changed -> r.id::TEXT ->> 'earlier_end_date',
$new$),
      ('private.bank_reconciliation_figures(uuid,uuid)',
       $old$    'matches_broken', v_bank.broken,
    'rows_unmatched', v_bank.unmatched,
$old$,
       $new$    'matches_broken', v_bank.broken,
$new$),
      ('private.bank_reconciliation_figures(uuid,uuid)',
       $old$         pg_catalog.count(DISTINCT b.group_id) FILTER (WHERE NOT b.counts) AS broken,
         -- Count new unmatched rows and withdrawn matches, each without its sign.
         COALESCE(pg_catalog.sum(pg_catalog.abs(b.amount))
           FILTER (WHERE b.counts = (b.group_id IS NULL)), 0)::BIGINT AS unmatched
$old$,
       $new$         pg_catalog.count(DISTINCT b.group_id) FILTER (WHERE NOT b.counts) AS broken
$new$),
      ('private.changed_bank_reconciliations(uuid,uuid)',
       $old$         d.state, d.is_broken AND NOT d.accepted
    FROM counting AS d
    LEFT JOIN first AS f ON f.number <= d.number
   WHERE f.id IS NOT NULL OR d.accepted;$old$,
       $new$         d.state, d.is_broken
    FROM counting AS d
    JOIN first AS f ON f.number <= d.number;$new$),
      ('private.changed_bank_reconciliations(uuid,uuid)',
       $old$     WHERE (d.changed OR d.is_broken) AND NOT d.accepted
$old$,
       $new$     WHERE d.changed OR d.is_broken
$new$),
      ('private.changed_bank_reconciliations(uuid,uuid)',
       $old$               FROM private.bank_evidence_changes(p_tenant_id, p_bank_account_id) AS c
           ) AS changed,
           r.id IN (
             SELECT a.reconciliation_id
               FROM private.bank_evidence_accepted(p_tenant_id, p_bank_account_id) AS a
           ) AS accepted
$old$,
       $new$               FROM private.bank_evidence_changes(p_tenant_id, p_bank_account_id) AS c
           ) AS changed
$new$)
      ) AS v(target, old_text, new_text)
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    IF pg_catalog.length(v_definition)
         - pg_catalog.length(pg_catalog.replace(v_definition, change.old_text, ''))
       <> pg_catalog.length(change.old_text) THEN
      RAISE EXCEPTION 'Unexpected text of %: %', change.target, change.old_text;
    END IF;

    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;

    EXECUTE pg_catalog.replace(v_definition, change.old_text, change.new_text);
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.close_bank_accounts(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 'not_built'::TEXT, 0::BIGINT, NULL::BIGINT, '[]'::JSONB;
$$;

COMMENT ON FUNCTION private.close_bank_accounts(UUID, UUID, BIGINT, DATE) IS
  'Keeps every month from closing for good until its own change answers for bank accounts (AL-3702).';
DROP FUNCTION private.accept_bank_evidence(tenant_guard.command_context, UUID, DATE, TEXT, UUID, UUID);
DROP FUNCTION private.close_bank_account_states(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_year_end_exception(UUID, UUID);
DROP FUNCTION private.bank_evidence_accepted(UUID, UUID);
DROP FUNCTION private.bank_evidence_change_list(UUID, UUID, UUID);
DROP TABLE private.bank_evidence_exceptions;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Rollback of 20270357366864_al3702_hard_close.sql. Operator use only; the migration runner never
-- applies it. Run it only while that migration is the newest applied and after the application
-- that calls these functions is rolled back. It refuses while a hard close exists. From the
-- functions that the migration changed in named places it takes only the lines that the migration
-- added, and stops when it doesn't find them.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF pg_catalog.to_regclass('private.bank_evidence_exceptions') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366865 first' USING ERRCODE = '55000';
  END IF;
END;
$$;

LOCK TABLE private.accounting_period_changes, private.accounting_closes IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_closes) THEN
    RAISE EXCEPTION 'a month is closed for good; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.hard_close_accounting_period(UUID, UUID, DATE, BIGINT, TEXT, JSONB, TEXT, UUID, UUID);
DROP FUNCTION public.read_accounting_close(UUID, UUID, DATE);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.hard_close_accounting_period(UUID, UUID, DATE, BIGINT, TEXT, JSONB, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.read_accounting_close(UUID, UUID, DATE);
RESET ROLE;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
BEGIN
  FOR change IN
    SELECT v.*
      FROM (VALUES
      ('private.native_book_guards()',
       $old$    ('accounting_closes', 'trigger', 'accounting_closes_complete', 'accounting_close_complete'),
    ('accounting_closes', 'trigger', 'accounting_closes_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_closes', 'trigger', 'accounting_closes_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_closes', 'foreign_key', 'accounting_closes_change_fk', NULL),
    ('accounting_closes', 'foreign_key', 'accounting_closes_tenant_id_fkey', NULL),
    ('accounting_closes', 'unique_key', 'accounting_closes_pkey', NULL),
    ('accounting_period_changes', 'trigger', 'accounting_period_changes_close_recorded', 'accounting_close_recorded'),
    ('accounting_period_changes', 'trigger', 'accounting_period_changes_wait_for_check', 'accounting_books_wait_for_check'),
$old$,
       $new$    ('accounting_period_changes', 'trigger', 'accounting_period_changes_wait_for_check', 'accounting_books_wait_for_check'),
$new$),
      ('private.native_book_faults(uuid,uuid,bigint)',
       $old$          AND o.posted_at < c.until
        ORDER BY o.entry_date DESC, o.posted_at DESC, o.id DESC
       OFFSET 0
$old$,
       $new$          AND o.posted_at < c.until
       OFFSET 0
$new$),
      ('private.native_book_faults(uuid,uuid,bigint)',
       $old$  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fault', 'period_change_differs', 'period_start', u.period_start,
             'revision', u.sequence)
           ORDER BY u.sequence), '[]'::JSONB)
    INTO v_found
    FROM private.accounting_closes_unproven(
      p_tenant_id, p_legal_entity_id, p_native_preparation) AS u
   WHERE NOT faults @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
           'fault', 'period_change_differs', 'revision', u.sequence));
  faults := faults || v_found;

  WITH named AS (
    SELECT g.id, g.created_at, g.details -> 'command_id' AS command_id,
$old$,
       $new$  WITH named AS (
    SELECT g.id, g.created_at, g.details -> 'command_id' AS command_id,
$new$),
      ('private.accounting_report(tenant_guard.command_context,uuid,date,date)',
       $old$v_report;$old$,
       $new$v_report OPERATOR(pg_catalog.-) 'period_revision';$new$),
      ('tenant_guard.read_accounting_report_lines(uuid,uuid,date,uuid,bigint,date,date,text[],uuid,uuid,text,text,uuid,integer)',
       $old$  RETURN pg_catalog.jsonb_build_object('period_revision', (
    SELECT COALESCE(pg_catalog.max(c.sequence), 0)
      FROM private.accounting_period_changes AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.legal_entity_id = v_entity
       AND c.native_preparation = v_books.native_preparation
  )) OPERATOR(pg_catalog.||) private.accounting_report_figure_lines(
$old$,
       $new$  RETURN private.accounting_report_figure_lines(
$new$)
      ) AS v(target, old_text, new_text)
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    IF pg_catalog.length(v_definition)
         - pg_catalog.length(pg_catalog.replace(v_definition, change.old_text, ''))
       <> pg_catalog.length(change.old_text) THEN
      RAISE EXCEPTION 'Unexpected text of %', change.target;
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

DROP TRIGGER accounting_period_changes_close_recorded ON private.accounting_period_changes;
DROP FUNCTION private.accounting_gifts_in_intake(UUID, UUID, DATE);
DROP FUNCTION private.accounting_close_second_person(UUID, UUID, BIGINT, DATE, BIGINT, UUID);
DROP FUNCTION private.accounting_close_content(UUID, UUID, BIGINT, JSONB, UUID[]);
DROP FUNCTION private.accounting_close_card_statement(JSONB, UUID[]);
DROP FUNCTION private.accounting_close_view(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.accounting_close_money(NUMERIC);
DROP FUNCTION private.accounting_close_findings(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_errors(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_outside_record(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_designations(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_subledgers(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_shared_costs(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_expenses(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_released_too_much(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_restrictions_short(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_due_releases(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_releases_due(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_release_evidence(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_bank_accounts(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_ended_disputes(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_provider_messages(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_gift_changes(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.accounting_dispute_steps_not_booked(UUID, UUID, BIGINT);
DROP FUNCTION private.close_gifts(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_books_check(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_earlier_periods(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.close_period(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.accounting_close_reasons();
DROP TABLE private.accounting_closes;
DROP FUNCTION private.accounting_close_complete();
DROP FUNCTION private.accounting_close_recorded();
DROP FUNCTION private.accounting_closes_unproven(UUID, UUID, BIGINT);
DROP FUNCTION private.accounting_close_chain(UUID, UUID, BIGINT, DATE, BIGINT);

NOTIFY pgrst, 'reload schema';
COMMIT;

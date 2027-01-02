-- Rollback of 20270358100800_al3702_auditor_export.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. The auditor's
-- export of a closed year is no longer there. A close that holds the names of its year keeps
-- them: its record can't change, and nothing else reads that part. A year closed after this
-- rollback keeps none, so its export will need the last month closed again.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

DROP FUNCTION public.read_accounting_year_export(UUID, UUID, DATE, BIGINT, TEXT, UUID, INTEGER);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_accounting_year_export(
  UUID, UUID, DATE, BIGINT, TEXT, UUID, INTEGER);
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
      ('private.accounting_close_content(uuid,uuid,bigint,jsonb,uuid[])', 1,
       $new$  SELECT (p_view || private.accounting_year_record(
    p_tenant_id, p_legal_entity_id, p_native_preparation, p_view)
    || pg_catalog.jsonb_build_object(
    'cards'$new$,
       $old$  SELECT (p_view || pg_catalog.jsonb_build_object(
    'cards'$old$),
      ('private.accounting_close_content(uuid,uuid,bigint,jsonb,uuid[])', 2,
       $new$                 'name', CASE WHEN NOT w.one THEN f.name END,
                 'code', CASE WHEN NOT w.one THEN f.fund_code END,
                 'kind', f.fund_kind, 'restriction_class', f.restriction_class,
                 'is_active', COALESCE(f.is_active, FALSE))
$new$,
       $old$                 'name', CASE WHEN NOT w.one THEN f.name END)
$old$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)', 1,
       $new$  PERFORM private.accept_bank_evidence(
            v_ctx, (b.item ->> 'reconciliation_id')::UUID,
            (p_period_start + INTERVAL '1 month' - INTERVAL '1 day')::DATE,
            x.item ->> 'reason', p_command_id, p_correlation_id)
     FROM pg_catalog.jsonb_array_elements(v_exceptions) AS x(item)
     JOIN pg_catalog.jsonb_array_elements(v_view -> 'bank_accounts') AS b(item)
       ON b.item -> 'account_id' = x.item -> 'account_id'
    WHERE b.item ->> 'status' = 'evidence_changed';

  v_content := private.accounting_close_content(
$new$,
       $old$  v_content := private.accounting_close_content(
$old$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)', 2,
       $new$  INSERT INTO public.audit_logs (
$new$,
       $old$  PERFORM private.accept_bank_evidence(
            v_ctx, (b.item ->> 'reconciliation_id')::UUID,
            (p_period_start + INTERVAL '1 month' - INTERVAL '1 day')::DATE,
            x.item ->> 'reason', p_command_id, p_correlation_id)
     FROM pg_catalog.jsonb_array_elements(v_exceptions) AS x(item)
     JOIN pg_catalog.jsonb_array_elements(v_view -> 'bank_accounts') AS b(item)
       ON b.item -> 'account_id' = x.item -> 'account_id'
    WHERE b.item ->> 'status' = 'evidence_changed';

  INSERT INTO public.audit_logs (
$old$),
      ('tenant_guard.record_export_audit(uuid,uuid,uuid,text,text,text,jsonb,text,text)', 1,
       $new$    WHEN 'reimbursement_package_downloaded' THEN 'expenses.reimburse'
    WHEN 'accounting_year_exported' THEN 'accounting.view'
$new$,
       $old$    WHEN 'reimbursement_package_downloaded' THEN 'expenses.reimburse'
$old$)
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

    IF starts_with(change.target, 'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;
    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.accounting_year_open_items(UUID, JSONB, UUID, INTEGER);
DROP FUNCTION private.accounting_year_lines(UUID, UUID, BIGINT, JSONB, UUID, INTEGER);
DROP FUNCTION private.accounting_year_entries(UUID, UUID, BIGINT, JSONB, UUID);
DROP FUNCTION private.accounting_year_record(UUID, UUID, BIGINT, JSONB);
DROP FUNCTION private.accounting_entry_returns(UUID, UUID, BIGINT, UUID[]);
DROP FUNCTION private.accounting_entry_people(UUID, UUID[]);
DROP FUNCTION private.accounting_year_rows(UUID, UUID, BIGINT, BIGINT, JSONB, TEXT);

NOTIFY pgrst, 'reload schema';

COMMIT;

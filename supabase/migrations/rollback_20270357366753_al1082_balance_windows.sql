-- AL-1082. Roll back only as the tip, before any balance pages have arrived.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE private.settlement_balance_pages, private.settlement_balance_windows IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF pg_catalog.row_security_active('private.settlement_balance_pages'::regclass)
     OR pg_catalog.row_security_active('private.settlement_balance_windows'::regclass)
     OR EXISTS (SELECT FROM private.settlement_balance_pages)
     OR EXISTS (SELECT FROM private.settlement_balance_windows) THEN
    RAISE EXCEPTION 'Balance evidence may exist. Repair forward.' USING ERRCODE = '55000';
  END IF;
END;
$guard$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $change$
DECLARE
  part RECORD;
  definition TEXT;
BEGIN
  FOR part IN SELECT * FROM (VALUES
    ('tenant_guard.record_settlement_page(uuid,uuid,uuid,jsonb)',
$before$    v_kept := private.keep_settlement_components(
      p_tenant_id, v_state.id, v_items, p_page ->> 'request_id');
    PERFORM private.keep_settlement_balance_page(v_state, p_page, v_now);$before$,
$after$    v_kept := private.keep_settlement_components(
      p_tenant_id, v_state.id, v_items, p_page ->> 'request_id');$after$),
    ('tenant_guard.read_payout(uuid,uuid,text,text,integer)',
$before$             e.settlement_account_id, e.payout_id, e.snapshot_revision) END AS cost_evidence,
         CASE WHEN e.state IN ('not_attributable', 'waiting', 'not_read') THEN
           private.settlement_balance_window(e.settlement_account_id, e.payout_id) END AS balance_window$before$,
$after$             e.settlement_account_id, e.payout_id, e.snapshot_revision) END AS cost_evidence$after$),
    ('tenant_guard.read_payout(uuid,uuid,text,text,integer)',
$before$    'cost_evidence', v_payout.cost_evidence,
    'balance_window', v_payout.balance_window,$before$,
$after$    'cost_evidence', v_payout.cost_evidence,$after$)
  ) AS edits(routine, earlier, later) LOOP
    definition := pg_catalog.pg_get_functiondef(part.routine::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(definition, part.earlier), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', part.routine;
    END IF;
    EXECUTE pg_catalog.replace(definition, part.earlier, part.later);
  END LOOP;
END;
$change$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.settlement_balance_window(UUID, TEXT);
DROP FUNCTION private.keep_settlement_balance_page(private.settlement_accounts, JSONB, TIMESTAMPTZ);
REVOKE EXECUTE ON FUNCTION private.settlement_catalog_version() FROM tenant_guard;
DROP TABLE private.settlement_balance_windows;
DROP TABLE private.settlement_balance_pages;
COMMIT;

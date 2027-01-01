-- Takes AL-1150 back. Before use only: it refuses once a case was opened, also when it is
-- cleared by now. Then a follow-up migration is the way, because the history of a fault
-- must stay. The checkpoints say nothing that the books don't, so they go.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.field_account_integrity_cases, private.field_account_integrity_events,
  private.field_account_integrity_checkpoints IN ACCESS EXCLUSIVE MODE;
SET LOCAL row_security = off;

DO $empty$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_account_integrity_cases) THEN
    RAISE EXCEPTION 'integrity cases are in use: write a follow-up migration'
      USING ERRCODE = '23514';
  END IF;
END;
$empty$;
SET LOCAL row_security = on;

DO $capability$
DECLARE
  v_added CONSTANT TEXT := $new$      ('staff_finance', 'field_accounts.view_integrity'),
      ('staff_finance', 'field_accounts.repair_integrity'),
$new$;
  v_text TEXT := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_added, ''))
     <> pg_catalog.length(v_added) THEN
    RAISE EXCEPTION 'Unexpected text of authz.assignment_capabilities';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_added, '');
END;
$capability$;

DROP FUNCTION public.read_field_account_integrity(UUID, TEXT, UUID);
DROP FUNCTION public.repair_field_account_integrity_case(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION public.repair_due_field_account_integrity_case(UUID, TEXT, UUID);
DROP FUNCTION public.check_field_account_integrity(UUID, TEXT);
DROP FUNCTION public.due_field_account_integrity_checks(INTEGER);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_field_account_integrity(UUID, TEXT, UUID);
DROP FUNCTION tenant_guard.repair_field_account_integrity_case(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION tenant_guard.repair_due_field_account_integrity_case(UUID, UUID, TEXT, UUID);
DROP FUNCTION tenant_guard.check_field_account_integrity(UUID, UUID, TEXT);
RESET ROLE;

DROP FUNCTION private.staff_field_account_integrity(UUID, UUID[], TEXT, UUID);
DROP VIEW tenant_guard.field_account_integrity_anchors;
DROP VIEW private.field_account_integrity_scopes;
DROP FUNCTION private.field_account_scope_has_started(UUID, UUID, TEXT);
DROP FUNCTION private.field_account_integrity_objections(UUID, UUID, TEXT);
DROP FUNCTION private.field_account_containment(UUID, UUID);

DROP FUNCTION private.check_field_account_integrity(UUID, UUID, TEXT);
DROP FUNCTION private.repair_field_account_integrity_case(UUID, UUID[], UUID, TEXT, BIGINT, UUID, UUID, UUID, UUID);
DROP FUNCTION private.add_field_account_integrity_event(
  UUID, UUID, TEXT, PG_SNAPSHOT, BIGINT, TEXT[], DATE, TEXT, UUID[], UUID, UUID, UUID, UUID);
DROP FUNCTION private.field_account_integrity_findings(UUID, UUID, TEXT, BOOLEAN, XID8, JSONB);
DROP FUNCTION private.field_account_misplaced_gifts(UUID, UUID[]);
DROP FUNCTION private.field_account_gift_scope(UUID, UUID, BOOLEAN);
DROP FUNCTION private.field_account_occurrence_fault(UUID, UUID);
DROP FUNCTION private.field_account_further_faults(UUID, UUID, TEXT);

DROP VIEW private.field_account_integrity_state;
DROP TABLE private.field_account_integrity_checkpoints;
DROP TABLE private.field_account_integrity_events;
DROP TABLE private.field_account_integrity_cases;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');

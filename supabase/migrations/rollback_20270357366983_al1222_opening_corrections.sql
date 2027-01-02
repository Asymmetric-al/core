-- Rollback of 20270357366983_al1222_opening_corrections.sql. Before first use only.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;
LOCK TABLE private.field_account_opening_successors IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_account_opening_successors) THEN
    RAISE EXCEPTION 'Opening corrections exist. Repair forward instead.' USING ERRCODE = '23514';
  END IF;
END;
$empty$;
DELETE FROM private.field_records_purposes WHERE purpose = 'opening_correction';
SET LOCAL row_security = on;

DO $overlap$
DECLARE
  v_text TEXT := pg_catalog.pg_get_functiondef('private.field_account_opening_faults(uuid,uuid,text,boolean)'::REGPROCEDURE);
  v_old CONSTANT TEXT := $before$       AND o.occurred_on < v_open.through_date AND o.kind = 'gift'
$before$;
  v_new CONSTANT TEXT := v_old || $after$       AND NOT private.field_account_corrected_gift(p_tenant_id, p_legal_entity_id, p_currency,
         v_open.manifest_id, v_open.manifest_sha256, o.posted_gift_id, o.id)
$after$;
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_new, ''))
       <> pg_catalog.length(v_new) THEN
    RAISE EXCEPTION 'Unexpected opening overlap check' USING ERRCODE = '55000';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_new, v_old);
END;
$overlap$;

DROP FUNCTION private.field_account_corrected_gift(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID);

DO $worker$
DECLARE
  v_text TEXT := pg_catalog.pg_get_functiondef('private.process_field_account_gift(uuid,uuid,boolean,uuid)'::REGPROCEDURE);
  v_insert CONSTANT TEXT := $before$    BEGIN
      IF EXISTS (
        SELECT 1 FROM private.field_account_waiting_changes(p_tenant_id, p_gift_id)
$before$;
  v_anchor CONSTANT TEXT := $after$    BEGIN
      IF NOT private.try_adverse_field_account_correction(p_tenant_id, gift.legal_entity_id, gift.currency,
        p_gift_id, checked) THEN RETURN problem; END IF;
      IF EXISTS (
        SELECT 1 FROM private.field_account_waiting_changes(p_tenant_id, p_gift_id)
$after$;
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_anchor, ''))
       <> pg_catalog.length(v_anchor) THEN
    RAISE EXCEPTION 'Unexpected Giving worker' USING ERRCODE = '55000';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_anchor, v_insert);
END;
$worker$;

DROP FUNCTION public.read_field_account_opening_corrections(UUID, UUID, TEXT, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_field_account_opening_corrections(UUID, UUID, TEXT, UUID);
RESET ROLE;
DROP FUNCTION public.correct_field_account_opening(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.correct_field_account_opening(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID);
RESET ROLE;
DROP FUNCTION private.correct_field_account_opening(UUID, UUID, TEXT, UUID, UUID, UUID, UUID, TEXT);
DROP FUNCTION private.try_adverse_field_account_correction(UUID, UUID, TEXT, UUID, TIMESTAMPTZ);
DROP FUNCTION private.append_field_account_correction(UUID, UUID, TEXT, UUID, UUID, UUID, UUID, TEXT);
DROP FUNCTION private.staff_field_account_corrections(UUID, UUID, TEXT, UUID, UUID, UUID);
DROP FUNCTION private.field_account_correction_digest(UUID, TEXT, UUID, JSONB, TEXT);
DROP FUNCTION private.field_account_correction_authority(UUID, UUID, UUID, UUID);
DROP FUNCTION private.field_account_correction_proof(UUID, UUID, UUID, TEXT);
-- A zero opening excluded every original already known to it. The first
-- later designation starts that share's supported history, even if a new
-- link now points both ends of the move to the same account.
DO $outside$
DECLARE
  v_text TEXT;
  v_edit RECORD;
BEGIN
  FOR v_edit IN SELECT * FROM (VALUES
    ('private.field_account_gift_targets(uuid,uuid)', ') AS s ON true',
     ' AND NOT private.field_account_excluded_designation(g.tenant_id, g.id, l.id, NULL)'),
    ('private.field_account_gift_targets(uuid,uuid)', ') AS t ON m.id IS NOT NULL',
     ' AND NOT private.field_account_excluded_designation(g.tenant_id, g.id, l.id, m.id)'),
    ('private.field_account_line_changes(uuid,uuid)', ') AS link ON e.action = ''fund_correction''',
     ' AND NOT private.field_account_excluded_designation(p_tenant_id, p_gift_id, h.line, e.successor)'),
    ('private.field_account_live_balance(uuid,uuid)', 'AND link.support_assignment_id = a.support_assignment_id',
     E'\n                  AND (l.id = ANY (w.late) OR NOT COALESCE(w.posted_at < (\n                    SELECT r.first_day::TIMESTAMP AT TIME ZONE r.zone\n                      FROM private.field_account_correction_root(a.tenant_id, a.legal_entity_id, a.currency) AS r\n                  ), FALSE))')
  ) AS edits(signature, anchor, predicate)
  LOOP
    v_text := pg_catalog.pg_get_functiondef(v_edit.signature::REGPROCEDURE);
    IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_edit.anchor || v_edit.predicate, ''))
         <> pg_catalog.length(v_edit.anchor || v_edit.predicate) THEN
      RAISE EXCEPTION 'Unexpected designation lookup in %', v_edit.signature USING ERRCODE = '55000';
    END IF;
    EXECUTE pg_catalog.replace(v_text, v_edit.anchor || v_edit.predicate, v_edit.anchor);
  END LOOP;
END;
$outside$;
DROP FUNCTION private.field_account_excluded_designation(UUID, UUID, UUID, UUID);

DROP FUNCTION private.field_account_correction_root(UUID, UUID, TEXT);
DROP FUNCTION private.field_records_of_opening_correction(UUID, UUID);
DROP TABLE private.field_account_opening_corrections;
DROP TABLE private.field_account_opening_successors;

DO $capability$
DECLARE
  v_added CONSTANT TEXT := E'      (''staff_finance'', ''field_accounts.correct_opening''),\n';
  v_text TEXT := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_added, ''))
     <> pg_catalog.length(v_added) THEN
    RAISE EXCEPTION 'authz.assignment_capabilities has another text than expected'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_added, '');
END;
$capability$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');

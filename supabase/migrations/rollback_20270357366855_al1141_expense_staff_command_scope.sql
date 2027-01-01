-- Rollback of 20270357366855_al1141_expense_staff_command_scope.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest applied. The
-- four commands get their older text back in the named places, so an ID that was used in a Legal
-- Entity the sender can't reach is called used again. No row changes.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $order$
BEGIN
  IF pg_catalog.to_regprocedure('authz.caller_support_assignment_ids()') IS NOT NULL
     OR pg_catalog.to_regclass('private.expense_card_findings') IS NOT NULL THEN
    RAISE EXCEPTION 'later_expense_migrations_applied'
      USING ERRCODE = '55000', HINT = 'Undo 20270357366857 and 20270357366856 first.';
  END IF;
END;
$order$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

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
      ('tenant_guard.decide_expense_claim(uuid,uuid,text,text,uuid,uuid)', 1,
       $new$  IF NOT FOUND THEN
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT d.legal_entity_id
        FROM private.expense_decisions AS d
       WHERE d.tenant_id = v_ctx.tenant_id
         AND d.command_id = p_command_id));
$new$,
       $old$  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.decide_expense_claim(uuid,uuid,text,text,uuid,uuid)', 2,
       $new$ THEN
      RETURN private.field_command_reused(v_ctx.assignment_id, (
        SELECT d.legal_entity_id
          FROM private.expense_decisions AS d
         WHERE d.tenant_id = v_ctx.tenant_id
           AND d.command_id = p_command_id));
$new$,
       $old$ THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.prepare_reimbursement_package(uuid,uuid,uuid[],uuid,uuid)', 1,
       $new$  IF NOT FOUND THEN
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT p.legal_entity_id
        FROM private.reimbursement_packages AS p
       WHERE p.tenant_id = v_ctx.tenant_id
         AND p.command_id = p_command_id));
$new$,
       $old$  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.prepare_reimbursement_package(uuid,uuid,uuid[],uuid,uuid)', 2,
       $new$ THEN
      RETURN private.field_command_reused(v_ctx.assignment_id, (
        SELECT p.legal_entity_id
          FROM private.reimbursement_packages AS p
         WHERE p.tenant_id = v_ctx.tenant_id
           AND p.command_id = p_command_id));
$new$,
       $old$ THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.release_reimbursement_package(uuid,uuid,text,text,date,text,uuid,uuid)', 1,
       $new$  IF NOT FOUND THEN
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT r.legal_entity_id
        FROM private.reimbursement_execution_claims AS r
       WHERE r.tenant_id = v_ctx.tenant_id
         AND r.command_id = p_command_id));
$new$,
       $old$  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.release_reimbursement_package(uuid,uuid,text,text,date,text,uuid,uuid)', 2,
       $new$ THEN
      RETURN private.field_command_reused(v_ctx.assignment_id, (
        SELECT r.legal_entity_id
          FROM private.reimbursement_execution_claims AS r
         WHERE r.tenant_id = v_ctx.tenant_id
           AND r.command_id = p_command_id));
$new$,
       $old$ THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.record_reimbursement_payment(uuid,text,uuid,jsonb,bigint,date,text,uuid,uuid)', 1,
       $new$  IF NOT FOUND THEN
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT e.legal_entity_id
        FROM private.external_payment_occurrences AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.command_id = p_command_id));
$new$,
       $old$  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.record_reimbursement_payment(uuid,text,uuid,jsonb,bigint,date,text,uuid,uuid)', 2,
       $new$ THEN
      RETURN private.field_command_reused(v_ctx.assignment_id, (
        SELECT e.legal_entity_id
          FROM private.external_payment_occurrences AS e
         WHERE e.tenant_id = v_ctx.tenant_id
           AND e.command_id = p_command_id));
$new$,
       $old$ THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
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

    SET LOCAL ROLE tenant_guard;
    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

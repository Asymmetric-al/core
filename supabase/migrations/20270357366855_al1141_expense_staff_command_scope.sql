-- AL-1141: what a used command ID tells staff who work on expenses.
--
-- The four commands below answered that an ID was used, also when that was in a Legal Entity the
-- sender can't reach. They now answer like the Field Accounts commands of
-- 20270357366787_al1141_command_id_scope.sql: not found, with nothing written, unless the
-- sender's assignment reaches the Legal Entity of the first use now.
--
-- decide_expense_claim, prepare_reimbursement_package, release_reimbursement_package and
-- record_reimbursement_payment ask
-- private.field_command_reused in both places where they said that an ID was used: when they find
-- the first use, and after they waited for one that was being saved.
--
-- The rest stays as it was. The person who sent a command gets its result again, and staff who
-- reach the same Legal Entity still read that the ID was used.
--
-- Locks. None but those of the functions' own rows in the catalogue.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops with "Unexpected text"
-- and changes nothing. Whether the file has committed:
-- SELECT pg_catalog.strpos(p.prosrc, 'private.field_command_reused(') > 0 FROM pg_catalog.pg_proc AS p
--  WHERE p.oid = to_regprocedure('tenant_guard.decide_expense_claim(uuid,uuid,text,text,uuid,uuid)');
-- Grants: docs/security/function-execute-grants/al-1141-expense-command-scope.md.
-- Down: rollback_20270357366855_al1141_expense_staff_command_scope.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

-- The functions change in the named places only, so whatever else their text says stays.
DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts
      FROM (VALUES
      ('tenant_guard.decide_expense_claim(uuid,uuid,text,text,uuid,uuid)', 1,
       $old$ THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$ THEN
      RETURN private.field_command_reused(v_ctx.assignment_id, (
        SELECT d.legal_entity_id
          FROM private.expense_decisions AS d
         WHERE d.tenant_id = v_ctx.tenant_id
           AND d.command_id = p_command_id));
$new$),
      ('tenant_guard.decide_expense_claim(uuid,uuid,text,text,uuid,uuid)', 2,
       $old$  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$  IF NOT FOUND THEN
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT d.legal_entity_id
        FROM private.expense_decisions AS d
       WHERE d.tenant_id = v_ctx.tenant_id
         AND d.command_id = p_command_id));
$new$),
      ('tenant_guard.prepare_reimbursement_package(uuid,uuid,uuid[],uuid,uuid)', 1,
       $old$ THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$ THEN
      RETURN private.field_command_reused(v_ctx.assignment_id, (
        SELECT p.legal_entity_id
          FROM private.reimbursement_packages AS p
         WHERE p.tenant_id = v_ctx.tenant_id
           AND p.command_id = p_command_id));
$new$),
      ('tenant_guard.prepare_reimbursement_package(uuid,uuid,uuid[],uuid,uuid)', 2,
       $old$  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$  IF NOT FOUND THEN
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT p.legal_entity_id
        FROM private.reimbursement_packages AS p
       WHERE p.tenant_id = v_ctx.tenant_id
         AND p.command_id = p_command_id));
$new$),
      ('tenant_guard.release_reimbursement_package(uuid,uuid,text,text,date,text,uuid,uuid)', 1,
       $old$ THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$ THEN
      RETURN private.field_command_reused(v_ctx.assignment_id, (
        SELECT r.legal_entity_id
          FROM private.reimbursement_execution_claims AS r
         WHERE r.tenant_id = v_ctx.tenant_id
           AND r.command_id = p_command_id));
$new$),
      ('tenant_guard.release_reimbursement_package(uuid,uuid,text,text,date,text,uuid,uuid)', 2,
       $old$  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$  IF NOT FOUND THEN
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT r.legal_entity_id
        FROM private.reimbursement_execution_claims AS r
       WHERE r.tenant_id = v_ctx.tenant_id
         AND r.command_id = p_command_id));
$new$),
      ('tenant_guard.record_reimbursement_payment(uuid,text,uuid,jsonb,bigint,date,text,uuid,uuid)', 1,
       $old$ THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$ THEN
      RETURN private.field_command_reused(v_ctx.assignment_id, (
        SELECT e.legal_entity_id
          FROM private.external_payment_occurrences AS e
         WHERE e.tenant_id = v_ctx.tenant_id
           AND e.command_id = p_command_id));
$new$),
      ('tenant_guard.record_reimbursement_payment(uuid,text,uuid,jsonb,bigint,date,text,uuid,uuid)', 2,
       $old$  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$  IF NOT FOUND THEN
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT e.legal_entity_id
        FROM private.external_payment_occurrences AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.command_id = p_command_id));
$new$)
      ) AS v(target, place, old_text, new_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.old_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.old_texts[v_place], ''))
         <> pg_catalog.length(change.old_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.old_texts[v_place], change.new_texts[v_place]);
    END LOOP;

    SET LOCAL ROLE tenant_guard;
    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

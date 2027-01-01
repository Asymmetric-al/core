-- Rollback of 20270357366853_al1141_own_expense_command_scope.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest applied. The
-- three commands get their older text back in the named places, so they answer about an ID that
-- was used without asking whether the sender may read the expense of the first use. No row
-- changes.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $order$
BEGIN
  IF pg_catalog.to_regclass('private.reimbursement_packages') IS NOT NULL
     OR COALESCE((SELECT pg_catalog.strpos(p.prosrc, 'private.field_command_reused(') > 0
                     FROM pg_catalog.pg_proc AS p
                    WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.decide_expense_claim(uuid,uuid,text,text,uuid,uuid)')), FALSE)
     OR pg_catalog.to_regprocedure('authz.caller_support_assignment_ids()') IS NOT NULL
     OR pg_catalog.to_regclass('private.expense_card_findings') IS NOT NULL THEN
    RAISE EXCEPTION 'later_expense_migrations_applied'
      USING ERRCODE = '55000', HINT = 'Undo 20270357366857, 20270357366856, 20270357366855 and 20270357366854 first.';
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
      ('tenant_guard.save_expense_claim(uuid,uuid,bigint,uuid,date,text,text,text,bigint,boolean,uuid,uuid)', 1,
       $new$  IF FOUND THEN
    IF private.own_expense_is_readable(
         v_ctx.tenant_id, v_ctx.assignment_id, v_earlier.claim_id, v_earlier.version) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    IF v_earlier.recorded_by <> v_ctx.actor_id
$new$,
       $old$  IF FOUND THEN
    IF v_earlier.recorded_by <> v_ctx.actor_id
$old$),
      ('tenant_guard.submit_expense_claim(uuid,uuid,bigint,uuid,uuid)', 1,
       $new$  IF NOT FOUND THEN
    IF (SELECT private.own_expense_is_readable(
                 v_ctx.tenant_id, v_ctx.assignment_id, s.claim_id, s.version)
          FROM private.expense_submissions AS s
         WHERE s.tenant_id = v_ctx.tenant_id
           AND s.command_id = p_command_id) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$new$,
       $old$  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.submit_expense_claim(uuid,uuid,bigint,uuid,uuid)', 2,
       $new$  IF FOUND THEN
    IF private.own_expense_is_readable(
         v_ctx.tenant_id, v_ctx.assignment_id, p_claim_id, p_expected_version) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'claim_id', p_claim_id, 'version', p_expected_version,
$new$,
       $old$  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'claim_id', p_claim_id, 'version', p_expected_version,
$old$),
      ('tenant_guard.submit_expense_claim(uuid,uuid,bigint,uuid,uuid)', 3,
       $new$  IF FOUND AND private.own_expense_is_readable(
       v_ctx.tenant_id, v_ctx.assignment_id, v_earlier.claim_id, v_earlier.version) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF FOUND AND (v_earlier.recorded_by, v_earlier.claim_id, v_earlier.version)
               IS DISTINCT FROM (v_ctx.actor_id, p_claim_id, p_expected_version) THEN
$new$,
       $old$  IF FOUND AND (v_earlier.recorded_by, v_earlier.claim_id, v_earlier.version)
               IS DISTINCT FROM (v_ctx.actor_id, p_claim_id, p_expected_version) THEN
$old$),
      ('tenant_guard.close_expense_draft(uuid,uuid,bigint,uuid,uuid)', 1,
       $new$  IF NOT FOUND THEN
    IF (SELECT private.own_expense_is_readable(
                 v_ctx.tenant_id, v_ctx.assignment_id, d.claim_id, NULL)
          FROM private.expense_draft_closures AS d
         WHERE d.tenant_id = v_ctx.tenant_id
           AND d.command_id = p_command_id) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$new$,
       $old$  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.close_expense_draft(uuid,uuid,bigint,uuid,uuid)', 2,
       $new$    IF v_earlier.claim_id <> p_claim_id THEN
      IF private.own_expense_is_readable(
           v_ctx.tenant_id, v_ctx.assignment_id, v_earlier.claim_id, NULL) IS NOT TRUE THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
      END IF;

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$new$,
       $old$    IF v_earlier.claim_id <> p_claim_id THEN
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

DROP FUNCTION private.own_expense_is_readable(UUID, UUID, UUID, BIGINT);

COMMIT;

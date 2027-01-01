-- Rollback of 20270357366787_al1141_command_id_scope.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. The three
-- commands get their older text back in the named places, so an ID that was used in a Legal
-- Entity the sender can't reach is called used again. No row changes.
BEGIN;
SET LOCAL lock_timeout = '5s';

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
      ('tenant_guard.create_field_support_assignment(uuid,uuid,text,text,bigint,boolean,uuid,uuid)', 1,
       $new$  RETURNING * INTO v_assignment;

  IF NOT FOUND THEN
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT s.legal_entity_id
        FROM private.field_support_assignments AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.command_id = p_command_id));
$new$,
       $old$  RETURNING * INTO v_assignment;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.create_field_support_assignment(uuid,uuid,text,text,bigint,boolean,uuid,uuid)', 2,
       $new$         CASE WHEN p_confirm_currency THEN 0 ELSE v_account.currency_version END
       ) THEN
      RETURN private.field_command_reused(v_ctx.assignment_id, v_assignment.legal_entity_id);
$new$,
       $old$         CASE WHEN p_confirm_currency THEN 0 ELSE v_account.currency_version END
       ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.save_field_support_person(uuid,jsonb,uuid,uuid)', 1,
       $new$      RETURN private.field_command_reused(v_ctx.assignment_id, (
        SELECT s.legal_entity_id
          FROM public.crm_command_logs AS log
          JOIN private.field_support_assignments AS s
            ON s.tenant_id = log.tenant_id
           AND s.id::TEXT = log.resource_id
         WHERE log.tenant_id = v_ctx.tenant_id
           AND log.idempotency_key = p_command_id::TEXT
           AND pg_catalog.starts_with(log.action, 'field_accounts.people.')));
$new$,
       $old$      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.set_field_support_source(uuid,uuid,uuid,jsonb,uuid,uuid)', 1,
       $new$      RAISE;
    END IF;
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT s.legal_entity_id
        FROM private.field_support_sources AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.command_id = p_command_id
       LIMIT 1));
$new$,
       $old$      RAISE;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$),
      ('tenant_guard.set_field_support_source(uuid,uuid,uuid,jsonb,uuid,uuid)', 2,
       $new$  IF v_replayed AND NOT v_exact THEN
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT s.legal_entity_id
        FROM private.field_support_sources AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.command_id = p_command_id
       LIMIT 1));
$new$,
       $old$  IF v_replayed AND NOT v_exact THEN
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

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
     WHERE pg_catalog.strpos(p.prosrc, 'private.field_command_reused(') > 0
  ) THEN
    RAISE EXCEPTION 'a newer migration still asks private.field_command_reused; roll that one back first'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION private.field_command_reused(UUID, UUID);

COMMIT;

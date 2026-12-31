-- AL-1141: what a command ID that was used before tells the person who sends it.
--
-- A command ID counts once for a whole organization. When somebody sent an ID that a colleague
-- had used, the three commands below answered that it was used, also when that was in a Legal
-- Entity the sender can't reach. The accepted rule is one answer for whatever lies outside the
-- caller's scope: not found, with nothing written (openspec/changes/add-field-account-operations,
-- "Guessed cross-scope identifier").
--
-- 1. private.field_command_reused(assignment, legal entity): that the ID was used, when the
--    assignment reaches the Legal Entity of the first use now, and not found when it doesn't.
--    No Legal Entity, as for an ID that another part of Core used, is not found as well.
-- 2. create_field_support_assignment, set_field_support_source and save_field_support_person
--    ask it wherever they said that an ID was used: when they find the first use, and after they
--    waited for one that was being saved. There the first use is read again, so the answer
--    follows what was saved.
--
-- The rest stays as it was. The person who sent a command gets its result again, and a colleague
-- who reaches the same Legal Entity still reads that the ID was used.
--
-- Locks. None but those of the functions' own rows in the catalogue.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at the new function
-- with 42723 and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.field_command_reused(uuid,uuid)') IS NOT NULL;
-- Grants: docs/security/function-execute-grants/al-1141-command-id-scope.md.
-- Down: rollback_20270357366787_al1141_command_id_scope.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.field_command_reused(p_assignment_id UUID, p_legal_entity_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN p_legal_entity_id = ANY (authz.assignment_legal_entities(p_assignment_id))
             THEN '{"outcome": "semantic_conflict", "reason": "command_reused"}'::JSONB
           ELSE '{"outcome": "not_found"}'::JSONB
         END;
$$;
ALTER FUNCTION private.field_command_reused(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_command_reused(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_command_reused(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.field_command_reused(UUID, UUID) IS
  'What a command answers about an ID that was used before: that it was used, to an assignment that reaches the Legal Entity of the first use, and not found to any other (AL-1141).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

-- The functions below change in the named places only, so whatever else their text says stays.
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
      ('tenant_guard.create_field_support_assignment(uuid,uuid,text,text,bigint,boolean,uuid,uuid)', 1,
       $old$         CASE WHEN p_confirm_currency THEN 0 ELSE v_account.currency_version END
       ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$         CASE WHEN p_confirm_currency THEN 0 ELSE v_account.currency_version END
       ) THEN
      RETURN private.field_command_reused(v_ctx.assignment_id, v_assignment.legal_entity_id);
$new$),
      ('tenant_guard.create_field_support_assignment(uuid,uuid,text,text,bigint,boolean,uuid,uuid)', 2,
       $old$  RETURNING * INTO v_assignment;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$  RETURNING * INTO v_assignment;

  IF NOT FOUND THEN
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT s.legal_entity_id
        FROM private.field_support_assignments AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.command_id = p_command_id));
$new$),
      ('tenant_guard.save_field_support_person(uuid,jsonb,uuid,uuid)', 1,
       $old$      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$      RETURN private.field_command_reused(v_ctx.assignment_id, (
        SELECT s.legal_entity_id
          FROM public.crm_command_logs AS log
          JOIN private.field_support_assignments AS s
            ON s.tenant_id = log.tenant_id
           AND s.id::TEXT = log.resource_id
         WHERE log.tenant_id = v_ctx.tenant_id
           AND log.idempotency_key = p_command_id::TEXT
           AND pg_catalog.starts_with(log.action, 'field_accounts.people.')));
$new$),
      ('tenant_guard.set_field_support_source(uuid,uuid,uuid,jsonb,uuid,uuid)', 1,
       $old$  IF v_replayed AND NOT v_exact THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$  IF v_replayed AND NOT v_exact THEN
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT s.legal_entity_id
        FROM private.field_support_sources AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.command_id = p_command_id
       LIMIT 1));
$new$),
      ('tenant_guard.set_field_support_source(uuid,uuid,uuid,jsonb,uuid,uuid)', 2,
       $old$      RAISE;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$      RAISE;
    END IF;
    RETURN private.field_command_reused(v_ctx.assignment_id, (
      SELECT s.legal_entity_id
        FROM private.field_support_sources AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.command_id = p_command_id
       LIMIT 1));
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

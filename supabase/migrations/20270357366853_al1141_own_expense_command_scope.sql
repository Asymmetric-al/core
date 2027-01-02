-- AL-1141: what a used command ID tells a person who claims an expense.
--
-- A command ID counts once for a whole organization. When a person sent an ID that somebody
-- else's expense had used, the three commands below answered that it was used. The person who
-- sent it before got its result again without a look at whether that expense is still theirs to
-- read. Both told something about an expense that read_own_expenses keeps from that person.
--
-- 1. private.own_expense_is_readable(tenant, assignment, claim, version): whether the assignment
--    may read that version of its own expense now, by the same three conditions as
--    read_own_expenses: the person of the login, the Legal Entity and the Support Assignment of
--    the version. No version means the newest one.
-- 2. save_expense_claim, submit_expense_claim and close_expense_draft ask it before they say that
--    an ID was used or what a command did, also after they waited for one that was being saved.
--    Whoever may not read the expense of the first use gets not found, and nothing is written.
--
-- The rest stays as it was. A person who can still open the work of the first use gets the result
-- again after a lost answer, and reads that the ID was used when the request has changed.
--
-- Locks. None but those of the functions' own rows in the catalogue.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at the new function
-- with 42723 and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.own_expense_is_readable(uuid,uuid,uuid,bigint)') IS NOT NULL;
-- Grants: docs/security/function-execute-grants/al-1141-expense-command-scope.md.
-- Down: rollback_20270357366853_al1141_own_expense_command_scope.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.own_expense_is_readable(
  p_tenant_id UUID,
  p_assignment_id UUID,
  p_claim_id UUID,
  p_version BIGINT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM private.expense_claims AS c
      JOIN private.expense_claim_items AS i
        ON i.tenant_id = c.tenant_id
       AND i.legal_entity_id = c.legal_entity_id
       AND i.claim_id = c.id
       AND i.version = COALESCE(p_version, (
             SELECT pg_catalog.max(newest.version)
               FROM private.expense_claim_versions AS newest
              WHERE newest.tenant_id = c.tenant_id
                AND newest.claim_id = c.id))
       AND i.item = 1
      JOIN private.expense_claimant_assignments(p_tenant_id, p_assignment_id) AS mine
        ON mine.party_id = c.claimant_party_id
       AND mine.legal_entity_id = i.legal_entity_id
       AND mine.support_assignment_id = i.support_assignment_id
     WHERE c.tenant_id = p_tenant_id
       AND c.id = p_claim_id
  );
$$;
ALTER FUNCTION private.own_expense_is_readable(UUID, UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.own_expense_is_readable(UUID, UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.own_expense_is_readable(UUID, UUID, UUID, BIGINT) TO tenant_guard;

COMMENT ON FUNCTION private.own_expense_is_readable(UUID, UUID, UUID, BIGINT) IS
  'Whether an assignment may read a version of its own expense now; without a version, the newest one (AL-1141).';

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
      ('tenant_guard.save_expense_claim(uuid,uuid,bigint,uuid,date,text,text,text,bigint,boolean,uuid,uuid)', 1,
       $old$  IF FOUND THEN
    IF v_earlier.recorded_by <> v_ctx.actor_id
$old$,
       $new$  IF FOUND THEN
    IF private.own_expense_is_readable(
         v_ctx.tenant_id, v_ctx.assignment_id, v_earlier.claim_id, v_earlier.version) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    IF v_earlier.recorded_by <> v_ctx.actor_id
$new$),
      ('tenant_guard.submit_expense_claim(uuid,uuid,bigint,uuid,uuid)', 1,
       $old$  IF FOUND AND (v_earlier.recorded_by, v_earlier.claim_id, v_earlier.version)
               IS DISTINCT FROM (v_ctx.actor_id, p_claim_id, p_expected_version) THEN
$old$,
       $new$  IF FOUND AND private.own_expense_is_readable(
       v_ctx.tenant_id, v_ctx.assignment_id, v_earlier.claim_id, v_earlier.version) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF FOUND AND (v_earlier.recorded_by, v_earlier.claim_id, v_earlier.version)
               IS DISTINCT FROM (v_ctx.actor_id, p_claim_id, p_expected_version) THEN
$new$),
      ('tenant_guard.submit_expense_claim(uuid,uuid,bigint,uuid,uuid)', 2,
       $old$  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'claim_id', p_claim_id, 'version', p_expected_version,
$old$,
       $new$  IF FOUND THEN
    IF private.own_expense_is_readable(
         v_ctx.tenant_id, v_ctx.assignment_id, p_claim_id, p_expected_version) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'claim_id', p_claim_id, 'version', p_expected_version,
$new$),
      ('tenant_guard.submit_expense_claim(uuid,uuid,bigint,uuid,uuid)', 3,
       $old$  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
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
$new$),
      ('tenant_guard.close_expense_draft(uuid,uuid,bigint,uuid,uuid)', 1,
       $old$    IF v_earlier.claim_id <> p_claim_id THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
       $new$    IF v_earlier.claim_id <> p_claim_id THEN
      IF private.own_expense_is_readable(
           v_ctx.tenant_id, v_ctx.assignment_id, v_earlier.claim_id, NULL) IS NOT TRUE THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
      END IF;

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
$new$),
      ('tenant_guard.close_expense_draft(uuid,uuid,bigint,uuid,uuid)', 2,
       $old$  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
$old$,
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

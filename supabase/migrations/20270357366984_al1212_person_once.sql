-- AL-1212. Each reimbursement list marks the caller's own expense with one person lookup, not with
-- one per row. Once autovacuum had recorded public.account_links as empty, the planner hashed the
-- links of the whole organization and looked the caller up again for every one of them.
-- The lookup follows the lock on the caller's assignment, so a wait there can't make it old.
-- Recovery. A second run stops at "Unexpected text" and changes nothing.
-- SELECT pg_get_functiondef('tenant_guard.read_reimbursements(uuid,text,uuid,uuid)'::regprocedure)
--   LIKE '%v_my_logins%';
-- Down: rollback_20270357366984_al1212_person_once.sql.
-- Grants: docs/security/function-execute-grants/al-1212-person-once.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
BEGIN
  FOR change IN
    SELECT f.target, t.old_text, t.new_text
      FROM (VALUES
        ('tenant_guard.read_reimbursements(uuid,text,uuid,uuid)'),
        ('tenant_guard.read_reimbursement_packages(uuid,uuid,uuid)')
      ) AS f(target)
     CROSS JOIN (VALUES
       (1, $old$  v_allowed UUID[];
$old$, $new$  v_allowed UUID[];
  v_my_logins UUID[];
$new$),
       (2, $old$  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.reimburse');
$old$, $new$  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.reimburse');
  v_my_logins := private.person_logins(v_ctx.actor_id);
$new$),
       (3, $old$ AND own.user_id = ANY (private.person_logins(v_ctx.actor_id))
$old$, $new$ AND own.user_id = ANY (v_my_logins)
$new$)
     ) AS t(place, old_text, new_text)
     ORDER BY f.target, t.place
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, change.old_text)) <> 2
       OR pg_catalog.strpos(v_definition, change.new_text) > 0 THEN
      RAISE EXCEPTION 'Unexpected text of %', change.target;
    END IF;

    SET LOCAL ROLE tenant_guard;
    EXECUTE pg_catalog.replace(v_definition, change.old_text, change.new_text);
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

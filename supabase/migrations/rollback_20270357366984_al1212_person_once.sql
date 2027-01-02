-- Rollback of 20270357366984_al1212_person_once.sql. Operator use only; the migration runner never
-- applies it. Run it only while that migration is the newest applied. It changes no data.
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
  v_my_logins UUID[];
$old$, $new$  v_allowed UUID[];
$new$),
       (2, $old$  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.reimburse');
  v_my_logins := private.person_logins(v_ctx.actor_id);
$old$, $new$  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.reimburse');
$new$),
       (3, $old$ AND own.user_id = ANY (v_my_logins)
$old$, $new$ AND own.user_id = ANY (private.person_logins(v_ctx.actor_id))
$new$)
     ) AS t(place, old_text, new_text)
     ORDER BY f.target, t.place DESC
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, change.old_text)) <> 2 THEN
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

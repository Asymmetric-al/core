-- AL-3339 review point B: automatic Eve admin memory saves must also stop when
-- the Active runs kill switch is on. The two functions that write a new memory
-- row from an 'auto_save' source already refuse when any of release_enabled is
-- off, emergency_off is set, all_automation, production_writes or
-- force_approval is set, or policy_status is not 'ready'. Neither reads
-- 'active_runs'. The owner decided automatic saves stop when Active runs is
-- stopped (true), matching production_writes.
--
-- Each function is patched in place from the definition in force, so its
-- signature, owner, grants, SECURITY DEFINER and search_path stay the same, and
-- the file stops if a definition is not the one expected. No table changes.
--
-- Grants: docs/security/function-execute-grants/al-3339-eve-memory-active-runs.md.
-- Locks: catalog only. No table is changed, and no row is read or written.
--
-- Recovery. This file runs in one transaction. A second run stops at the first
-- "Unexpected definition" raise and changes nothing. It has committed when this
-- read-only check is true:
-- Check begins
-- SELECT position(
--          '''active_runs'''
--          IN pg_catalog.pg_get_functiondef(
--              'tenant_guard.create_eve_admin_memory_entry(uuid,text,text,text,text,text,uuid)'::regprocedure)) > 0
--    AND position(
--          '''active_runs'''
--          IN pg_catalog.pg_get_functiondef(
--              'public.create_eve_admin_memory(text,text,text,text,text,uuid,text,uuid,text,uuid,text,text)'::regprocedure)) > 0
--     AS committed;
-- Check ends
--
-- EXPAND-EXCEPTION: Remove only this transaction's temporary schema CREATE grant. issue=AL-3339
--
-- Down: rollback_20270357365570_al3339_eve_memory_active_runs.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  target CONSTANT regprocedure :=
    'tenant_guard.create_eve_admin_memory_entry(uuid,text,text,text,text,text,uuid)'::regprocedure;
  before CONSTANT text :=
E'       OR COALESCE((v_governance -> \'kill_switch_state\' ->> \'production_writes\')::BOOLEAN, TRUE)\n       OR COALESCE((v_governance -> \'kill_switch_state\' ->> \'force_approval\')::BOOLEAN, TRUE)\n';
  after CONSTANT text :=
E'       OR COALESCE((v_governance -> \'kill_switch_state\' ->> \'production_writes\')::BOOLEAN, TRUE)\n       OR COALESCE((v_governance -> \'kill_switch_state\' ->> \'active_runs\')::BOOLEAN, TRUE)\n       OR COALESCE((v_governance -> \'kill_switch_state\' ->> \'force_approval\')::BOOLEAN, TRUE)\n';
  definition text;
BEGIN
  definition := pg_catalog.pg_get_functiondef(target);
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure :=
    'public.create_eve_admin_memory(text,text,text,text,text,uuid,text,uuid,text,uuid,text,text)'::regprocedure;
  before CONSTANT text :=
E'            OR (governance.kill_switch_state ->> \'production_writes\')::BOOLEAN\n            OR (governance.kill_switch_state ->> \'force_approval\')::BOOLEAN\n';
  after CONSTANT text :=
E'            OR (governance.kill_switch_state ->> \'production_writes\')::BOOLEAN\n            OR COALESCE((governance.kill_switch_state ->> \'active_runs\')::BOOLEAN, TRUE)\n            OR (governance.kill_switch_state ->> \'force_approval\')::BOOLEAN\n';
  definition text;
BEGIN
  definition := pg_catalog.pg_get_functiondef(target);
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

COMMIT;

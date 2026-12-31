-- AL-1139: takes back the record of who gets updates and the check for a waiting notice.
-- It stops when a choice is on record, because dropping the table would lose it. Repair forward then.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.field_support_update_choices IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_support_update_choices) THEN
    RAISE EXCEPTION 'support_updates_already_in_use' USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.save_field_support_updates(
  UUID, UUID, UUID, BIGINT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, UUID, UUID
);
DROP FUNCTION public.read_field_support_updates(UUID, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.save_field_support_updates(
  UUID, UUID, UUID, BIGINT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, UUID, UUID
);
DROP FUNCTION tenant_guard.read_field_support_updates(UUID, UUID);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.field_support_notice_objection(UUID, UUID, UUID, UUID, TEXT);
DROP FUNCTION private.field_support_notice_offered_since(TEXT, TEXT);
DROP TABLE private.field_support_update_choices;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');

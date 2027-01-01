-- Down for 20270357366795_al1668_support_cover.sql (AL-1668). Run it as the migrating role, after
-- every application that shows who covers an inbox is rolled back.
--
-- It refuses (55000) while one inbox has somebody who covers it: an administrator decided that, and
-- nothing else holds it as it is now. Give this release back its pages instead, or take the people
-- out by hand once that is agreed; the lines in public.support_audit_log still say who they were.
--
-- It also refuses until the down file of 20270357366828 (AL-1806) has run: setting up the address of
-- an inbox asks who works here through private.support_staff.
--
-- It drops the commands, the helpers and the empty table, and takes the two rights on
-- public.support_agents back from tenant_guard. Nothing is lost. The Support agents that an
-- administrator added stay, because conversations may be assigned to them; so do every assignment,
-- its history and the lines in public.support_audit_log.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on public.support_agents for its policies and on the new
-- table, and on public.tenants, public.support_inboxes and auth.users for its keys. Nothing is
-- scanned but the new table. Each wait ends after five seconds (55P03) and changes nothing: run the
-- file again.
--
-- Order. Undo the files of AL-1806 first where they are applied, newest first, from 20270357366831
-- to 20270357366820. Then undo 20270357366811: this file drops its function too, and running
-- 20270357366795 again would bring back the older text without it.
--
-- After those, undo 20270357366802 and 20270357366801 (AL-2671) where they are applied, then
-- 20270357366798, then 20270357366796, then this file. 20270357366801 changes
-- private.support_person_name and private.support_staff in place: without that order its own down
-- file fails, and running 20270357366795 again can show a protected worker's name or address. If
-- donor accounts have been moved, repair forward instead.
--
-- It refuses (55000) while 20270357366796 is there, because the commands for recorded requests call
-- the helpers dropped here.
--
-- 20270357366795 can run again after this file.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE private.support_inbox_cover IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('tenant_guard.record_support_request(uuid, uuid, text, text, text, text, text, text, timestamptz, date)') IS NOT NULL THEN
    RAISE EXCEPTION 'al1668: roll back 20270357366796 first' USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.to_regclass('private.support_address_setups') IS NOT NULL THEN
    RAISE EXCEPTION 'al1668: roll back 20270357366828 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT FROM private.support_inbox_cover) THEN
    RAISE EXCEPTION 'support_cover_still_exists' USING ERRCODE = '55000',
      HINT = 'Give this release back its pages, or delete the rows of private.support_inbox_cover once that is agreed. public.support_audit_log still says who they were.';
  END IF;
END;
$$;

DROP FUNCTION public.assign_support_conversation(uuid, uuid, text, text, text, text);
DROP FUNCTION public.set_support_inbox_cover(uuid, uuid, text, uuid[], uuid[]);
DROP FUNCTION public.set_support_agent(uuid, uuid, uuid, boolean);
DROP FUNCTION public.read_support_cover(uuid);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.assign_support_conversation(uuid, uuid, text, text, text, text);
DROP FUNCTION tenant_guard.set_support_inbox_cover(uuid, uuid, text, uuid[], uuid[]);
DROP FUNCTION tenant_guard.set_support_agent(uuid, uuid, uuid, boolean);
DROP FUNCTION tenant_guard.read_support_cover(uuid);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.hold_support_people(uuid, uuid, uuid[]);
DROP FUNCTION private.support_cover(uuid, boolean);
DROP FUNCTION private.support_staff(uuid, uuid);
DROP FUNCTION private.support_person_name(uuid, uuid);

DROP POLICY tenant_guard_isolation_update ON public.support_agents;
DROP POLICY tenant_guard_isolation_insert ON public.support_agents;
REVOKE INSERT (tenant_id, id, user_id, name, email), UPDATE (is_active, updated_at)
  ON public.support_agents FROM tenant_guard;
DROP TABLE private.support_inbox_cover;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Down for 20270357366911_al2683_erase_person.sql (AL-2683).
-- Functions only. What an erasure emptied doesn't come back, and the guards and records of
-- 20270357366910 keep it final.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.erase_person(uuid, uuid, uuid, text);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.erase_person(uuid, uuid, uuid, text);
RESET ROLE;
DROP FUNCTION private.erase_person(uuid, uuid, uuid, uuid, uuid, text);
DROP FUNCTION private.empty_records_about(uuid, uuid[], uuid[], uuid[], uuid[], text[]);
DROP FUNCTION private.retire_donor_photos(uuid, uuid[], uuid);
DROP FUNCTION private.withdraw_erased_workers(uuid, uuid[], uuid[]);
DROP FUNCTION private.end_memberships(uuid, uuid[]);
DROP FUNCTION private.close_profile(uuid);

COMMIT;

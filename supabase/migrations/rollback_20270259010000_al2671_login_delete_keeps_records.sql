BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE authz.memberships
  DROP CONSTRAINT memberships_user_id_fkey,
  ADD CONSTRAINT memberships_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

COMMIT;

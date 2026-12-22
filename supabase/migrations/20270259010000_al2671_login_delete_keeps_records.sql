-- AL-2671 / FR-32: a login that is a member of an organization is never
-- hard-deleted, so removing a login never deletes an organization's history.
--
-- The plan's rule (core-crm-cms-database-target-architecture.md 5.5 and 3.3):
-- a login is soft-deleted through the Auth admin API, never hard-deleted, and
-- account closure removes every account link and membership of the login
-- before it soft-deletes it. authz.memberships.user_id referenced auth.users
-- ON DELETE CASCADE, so a plain DELETE FROM auth.users of a staff login (one
-- with memberships and no account link, which account_links_user_id_fkey
-- already holds with RESTRICT) succeeded: its memberships were deleted with
-- it, and through profiles every actor stamp it left on corrections and audit
-- rows became NULL.
--
-- The edge now refuses: ON DELETE RESTRICT, so the delete of a login that
-- still holds any membership row fails with 23503 on
-- memberships_user_id_fkey and changes nothing. Closure's order (memberships
-- removed first, then the soft delete, an UPDATE that keeps the row) is
-- unaffected. The actor columns' SET NULL and missionaries.profile_id's
-- CASCADE from profiles are left to their parked work (WP10, WP5-Contract).
--
-- Locks: authz.memberships and auth.users, both small and neither in
-- LARGE_TABLES; the new key validates the existing rows, which the old key
-- already held. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row does not fail on
-- the next run: the file drops the key it added and adds the same key again.
-- This file has committed when this read-only check is true (false, never an
-- error, before it has):
--   SELECT EXISTS (
--     SELECT 1 FROM pg_catalog.pg_constraint
--     WHERE conrelid = 'authz.memberships'::regclass
--       AND conname = 'memberships_user_id_fkey'
--       AND confrelid = 'auth.users'::regclass
--       AND confdeltype = 'r'
--   ) AS committed;
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20270259010000.
--
-- Down: rollback_20270259010000_al2671_login_delete_keeps_records.sql restores
-- ON DELETE CASCADE.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE authz.memberships
  DROP CONSTRAINT memberships_user_id_fkey,
  ADD CONSTRAINT memberships_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE RESTRICT;

COMMIT;

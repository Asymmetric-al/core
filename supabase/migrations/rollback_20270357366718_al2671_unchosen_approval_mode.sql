-- Rollback of 20270357366718_al2671_unchosen_approval_mode.sql (AL-2671).
-- That file changed no schema object, so there is none to restore.
-- It cannot restore the data: nothing recorded which rows had
-- no_approval_required before, and a row that is one_approver now may have been
-- one_approver all along. So this file changes nothing, and every organization
-- keeps the policy it has. An organization that wants no approval chooses it in
-- Settings, which also records who chose it.
BEGIN;
SET LOCAL lock_timeout = '5s';
COMMIT;

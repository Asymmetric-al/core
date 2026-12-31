-- Down for AL-2671. Keep the keys in force for new rows.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE private.donor_logins DROP CONSTRAINT donor_move_source_fk,
  DROP CONSTRAINT donor_moved_from_fk;
ALTER TABLE private.donor_logins
  ADD CONSTRAINT donor_move_source_fk FOREIGN KEY (move_source) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID,
  ADD CONSTRAINT donor_moved_from_fk FOREIGN KEY (moved_from) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID;
COMMIT;

-- AL-1139: takes back the proof of who takes part and who can open each Field Account.
-- Both functions only read, so no record is lost. A caller added later goes back first.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION private.field_support_reader_faults(UUID, UUID, TEXT, TEXT);
DROP FUNCTION private.field_support_reader_proof(UUID, UUID, TEXT);

COMMIT;

-- Rollback of 20270357366928_al1150_integrity_records.sql. Operator use only; the migration
-- runner never applies it. Run it before the rollback of 20270357366919. The foreign keys refuse
-- the DELETE (23503) once a reviewed schedule or a decision names one of these kinds; repair
-- forward then.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;

DELETE FROM private.field_records_purposes WHERE purpose IN ('integrity_case', 'integrity_work');
SET LOCAL row_security = on;

DROP FUNCTION private.field_records_of_integrity_work(UUID, UUID);
DROP FUNCTION private.field_records_of_integrity_case(UUID, UUID);
COMMIT;

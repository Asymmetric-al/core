-- Rollback of 20270357366979_al1217_opening_records.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. The foreign
-- keys refuse the DELETE (23503) once a reviewed schedule or a decision names one of these
-- kinds; repair forward then.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;

DELETE FROM private.field_records_purposes
 WHERE purpose IN ('opening_manifest', 'opening_shadow', 'opening_shadow_work', 'support_notice_choice');
SET LOCAL row_security = on;

DROP FUNCTION private.field_records_of_support_notice_choice(UUID, UUID);
DROP FUNCTION private.field_records_of_opening_shadow_work(UUID, UUID);
DROP FUNCTION private.field_records_of_opening_shadow(UUID, UUID);
DROP FUNCTION private.field_records_of_opening_manifest(UUID, UUID);
COMMIT;

-- AL-1063: validates the check that 20270357339900 added NOT VALID, so that every
-- stored effect line is known to have one of the two shapes. It reads the table
-- under SHARE UPDATE EXCLUSIVE, which holds back no reader and no writer.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. One statement in one transaction: a run that fails leaves nothing
-- behind, and a second run after a commit succeeds and changes nothing. Whether the
-- file has committed:
-- SELECT convalidated FROM pg_catalog.pg_constraint WHERE conname = 'accounting_effect_lines_shape_check';
--
-- Down: none needed; the rollback of 20270357339900 replaces the check.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.accounting_effect_lines
  VALIDATE CONSTRAINT accounting_effect_lines_shape_check;

COMMIT;

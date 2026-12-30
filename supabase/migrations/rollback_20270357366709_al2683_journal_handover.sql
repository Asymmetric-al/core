-- AL-2683. Only an unused installation can return to a two-kind writer.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
LOCK TABLE private.outside_journal_kinds, private.outside_journal_records,
  private.outside_journal_sources IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM private.outside_journal_kinds WHERE kind = 'support_transferred')
     OR EXISTS (SELECT FROM private.outside_journal_records WHERE kind = 'support_transferred')
     OR EXISTS (SELECT FROM private.outside_journal_sources) THEN
    RAISE EXCEPTION 'Journal in use. Keep its evidence and repair forward.' USING ERRCODE = '55000';
  END IF;
END;
$$;
DROP TRIGGER outside_journal_handover ON private.sealed_care_intakes;
DROP TRIGGER outside_journal_source_key ON public.support_conversations;
DROP TRIGGER outside_journal_source ON public.support_conversations;
DROP FUNCTION private.outside_journal_handover_state();
DROP FUNCTION private.outside_journal_handover();
DROP FUNCTION private.outside_journal_source();
DROP TABLE private.outside_journal_sources;
DROP INDEX private.outside_journal_one_transfer;
ALTER TABLE private.outside_journal_records
  DROP CONSTRAINT outside_journal_no_skip,
  DROP CONSTRAINT outside_journal_records_kind_check,
  ADD CONSTRAINT outside_journal_records_kind_check CHECK (kind IN ('organization_closed', 'monthly_gift_stopped'));
ALTER TABLE private.outside_journal_kinds
  DROP COLUMN verified_target, DROP COLUMN handover_cut, DROP COLUMN handover_state,
  DROP CONSTRAINT outside_journal_kinds_kind_check,
  ADD CONSTRAINT outside_journal_kinds_kind_check CHECK (kind IN ('organization_closed', 'monthly_gift_stopped'));
COMMIT;

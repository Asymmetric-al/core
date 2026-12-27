-- Rollback of 20270357366518_al2683_outside_journal.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the
-- newest applied. It refuses while the journal is on or holds a decision: the
-- store would then miss every decision from now on.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE private.outside_journal_kinds, private.outside_journal_records IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.outside_journal_kinds)
     OR EXISTS (SELECT 1 FROM private.outside_journal_records) THEN
    RAISE EXCEPTION 'The outside journal is in use; repair forward instead' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP TRIGGER outside_journal_organization_closed ON public.tenants;
DROP TRIGGER outside_journal_monthly_gift_stopped ON public.recurring_groups;
CREATE OR REPLACE TRIGGER require_settled_recurring_gifts
  BEFORE UPDATE OF status ON public.tenants
  FOR EACH ROW WHEN (NEW.status = 'closed' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION private.require_settled_recurring_gifts();
DROP FUNCTION private.outside_journal_apply(bigint, text, uuid, uuid, timestamptz, boolean);
DROP FUNCTION private.outside_journal_holds_closing(uuid);
DROP FUNCTION private.outside_journal_record();
DROP TABLE private.outside_journal_records;
DROP TABLE private.outside_journal_kinds;

COMMIT;

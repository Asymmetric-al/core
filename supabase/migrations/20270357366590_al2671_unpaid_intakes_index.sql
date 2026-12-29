-- AL-2671 (FR-222, plan 9.2): list the oldest online gifts that were started and never
-- paid without reading every gift ever recorded. The scheduled money job asks for them on
-- every run (public.money_due_work). A paid or abandoned gift leaves the index, so it stays
-- small. A reader's conditions have to imply this index's conditions. Built without
-- blocking writes to gifts; the drop first clears an invalid index that an interrupted
-- build left, so a fresh dispatch builds it again (docs/ops/release-job.md, step Migrate).
-- Never mark this version applied while the index has indisvalid = false.
-- Down: rollback_20270357366590_al2671_unpaid_intakes_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.donations_unpaid_intake_idx;
CREATE INDEX CONCURRENTLY donations_unpaid_intake_idx
  ON public.donations
  (created_at, id)
  WHERE intake_format = 'line_based'
    AND status IN ('pending', 'failed');

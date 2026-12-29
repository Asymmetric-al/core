-- AL-2671 (FR-222, plan 9.2): list the staged gifts that still wait to be posted without
-- reading every gift the organizations ever received. The scheduled money job asks for them
-- on every run (public.auto_post_due_work, inside public.money_due_work). A posted,
-- refunded, voided or failed gift leaves the index, so it stays small. A reader's
-- conditions have to imply this index's conditions. Built without blocking writes to
-- staged gifts; the drop first clears an invalid index that an interrupted build left, so
-- a fresh dispatch builds it again (docs/ops/release-job.md, step Migrate). Never mark this
-- version applied while the index has indisvalid = false.
-- Down: rollback_20270357366589_al2671_open_staged_gifts_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.staged_gifts_open_idx;
CREATE INDEX CONCURRENTLY staged_gifts_open_idx
  ON public.staged_gifts
  (tenant_id, created_at, id)
  WHERE intake_format = 'line_based'
    AND status NOT IN ('posted', 'refunded', 'voided', 'failed');

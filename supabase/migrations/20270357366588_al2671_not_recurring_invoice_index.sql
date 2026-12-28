-- AL-2671 (FR-222, plan 9.2): answer whether Core already read a paid invoice as no Core
-- monthly gift, without reading every stored event of the payment account. A payment that
-- names an invoice waits for this answer; private.invoice_was_not_recurring (20270357366591)
-- asks for it. A hash index keeps a short code of the invoice's id, so an id of any length
-- can still be stored; a B-tree entry may not be longer than 2,704 bytes. A reader's
-- conditions have to imply this index's conditions. Built without blocking event writes;
-- the drop first clears an invalid index that an interrupted build left, so a fresh
-- dispatch builds it again (docs/ops/release-job.md, step Migrate). Never mark this
-- version applied while the index has indisvalid = false.
-- Down: rollback_20270357366588_al2671_not_recurring_invoice_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_not_recurring_invoice_idx;
CREATE INDEX CONCURRENTLY stripe_connect_events_not_recurring_invoice_idx
  ON public.stripe_connect_events USING hash ((processing_outcome ->> 'invoice_id'))
  WHERE event_type = 'invoice.paid'
    AND processing_status = 'processed'
    AND processing_outcome ->> 'outcome' = 'not_recurring';

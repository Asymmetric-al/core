-- AL-2671 (foundation review FR-133): the payment events still to be processed,
-- oldest first. The money worker lists the ones that are due at every run
-- (the payment_event part of public.money_due_work) and the monthly gifts
-- worker lists its own (public.recurring_due_work). Without this index each
-- list reads every payment event ever received. The index holds only the
-- events not finished yet, so it stays small as the finished ones grow, and it
-- keeps them in the order the money worker takes them, so a long backlog costs
-- no more than the batch it asks for. Which of them are due depends on the
-- clock, so the readers check that on each row.
-- Built without blocking writes; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). Never mark this version applied
-- while the index has indisvalid = false.
-- Down: rollback_20270332010000_al2671_stripe_connect_events_to_process_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_to_process_idx;
CREATE INDEX CONCURRENTLY stripe_connect_events_to_process_idx
  ON public.stripe_connect_events (received_at, id)
  WHERE processing_status IN ('received', 'processing', 'failed');

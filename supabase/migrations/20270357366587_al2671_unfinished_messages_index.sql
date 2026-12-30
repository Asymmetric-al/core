-- AL-2671 (FR-222, plan 9.2): find the payment provider's messages that Core has not
-- finished (received, being processed, waiting, failed or stopped) without reading every
-- stored event of the payment account. A refund or dispute that waits for its payment, the
-- refunds a gift shows without their ID, and the money already held on a gift are looked
-- up this way each time such a message arrives. A finished message leaves the index, so it
-- stays small. A reader's conditions have to imply this index's condition. Built without
-- blocking event writes; the drop first clears an invalid index that an interrupted build
-- left, so a fresh dispatch builds it again (docs/ops/release-job.md, step Migrate). Never
-- mark this version applied while the index has indisvalid = false.
-- Down: rollback_20270357366587_al2671_unfinished_messages_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_unfinished_idx;
CREATE INDEX CONCURRENTLY stripe_connect_events_unfinished_idx
  ON public.stripe_connect_events
  (tenant_id, provider_account_id, livemode, processing_status)
  WHERE processing_status NOT IN ('processed', 'ignored');

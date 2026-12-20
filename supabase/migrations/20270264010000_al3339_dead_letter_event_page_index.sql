-- AL-3339 ISM-02: page dead-lettered inbound events by organization, newest
-- first, without blocking event writes for the build. Parked work lists the
-- recurring and account events staff may now retry from this index. Clear any
-- invalid index left by an interrupted build.
-- Down: rollback_20270264010000_al3339_dead_letter_event_page_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_dead_letter_page;
CREATE INDEX CONCURRENTLY stripe_connect_events_dead_letter_page
  ON public.stripe_connect_events (tenant_id, received_at DESC, id DESC)
  WHERE processing_status = 'dead_letter';

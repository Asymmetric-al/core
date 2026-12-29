-- Rollback for 20270357366588_al2671_not_recurring_invoice_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.stripe_connect_events_not_recurring_invoice_idx;

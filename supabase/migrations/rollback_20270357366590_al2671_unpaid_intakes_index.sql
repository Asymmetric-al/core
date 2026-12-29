-- Rollback for 20270357366590_al2671_unpaid_intakes_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.donations_unpaid_intake_idx;

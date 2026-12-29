-- Rollback for 20270357366621_al2671_non_ascii_donor_address_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS public.donors_non_ascii_address_idx;

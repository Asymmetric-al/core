-- Rollback for 20270357366935_al3702_bank_rows_by_account_index.sql
-- Remove the index; no reader depends on it for correctness, only for speed.

DROP INDEX CONCURRENTLY IF EXISTS private.bank_evidence_observations_account_idx;

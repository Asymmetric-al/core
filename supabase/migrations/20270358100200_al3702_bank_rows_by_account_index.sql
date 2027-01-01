-- AL-3702: read the lines of one bank account without reading those of every other one.
-- private.current_bank_rows (20270357357500) asks for them, and the close of a month asks it
-- three times for each bank account of the books (20270358100100). No other index holds the
-- bank account first, so each time read every line of every organization. Built without
-- blocking an import; the drop first clears an invalid index that an interrupted build left, so
-- a fresh dispatch builds it again (docs/ops/release-job.md, step Migrate). Never mark this
-- version applied while the index has indisvalid = false.
-- Down: rollback_20270358100200_al3702_bank_rows_by_account_index.sql

DROP INDEX CONCURRENTLY IF EXISTS private.bank_evidence_observations_account_idx;
CREATE INDEX CONCURRENTLY bank_evidence_observations_account_idx
  ON private.bank_evidence_observations (tenant_id, bank_account_id);

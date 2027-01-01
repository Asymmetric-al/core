-- AL-3702: finds the balance movements of one refund or dispute, so that the day on which its
-- money came back is read without the other movements of the account.
--
-- Alone in its file without a transaction, because a concurrent build commits by
-- itself (supabase/AGENTS.md, "Locks on large tables"). A run that failed runs again as
-- it is: the drop clears an index the failed build left.
-- Down: rollback_20270357366920_al3702_component_source_index.sql
DROP INDEX CONCURRENTLY IF EXISTS private.settlement_components_source_idx;
CREATE INDEX CONCURRENTLY settlement_components_source_idx
  ON private.settlement_components (settlement_account_id, source_id)
  WHERE source_id IS NOT NULL;

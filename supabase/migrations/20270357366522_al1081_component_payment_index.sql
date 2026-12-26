-- AL-1081 (Phase 20, P20-41): finds every balance movement of one payment, so that a
-- payment that was tried twice is credited to its gift once.
--
-- Alone in its file without a transaction, because a concurrent build commits by
-- itself (supabase/AGENTS.md, "Locks on large tables"). A run that failed runs again as
-- it is: the drop clears an index the failed build left.
-- Down: rollback_20270357366522_al1081_component_payment_index.sql
DROP INDEX CONCURRENTLY IF EXISTS private.settlement_components_payment_idx;
CREATE INDEX CONCURRENTLY settlement_components_payment_idx
  ON private.settlement_components (settlement_account_id, payment_intent_id)
  WHERE payment_intent_id IS NOT NULL;

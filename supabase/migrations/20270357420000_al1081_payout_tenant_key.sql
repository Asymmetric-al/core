-- AL-1081 (Phase 20, P20-41): the key that lets a payout's snapshot name a revision of
-- private.processor_payouts together with its organization. The primary key has no
-- organization, and a foreign key between two tenant tables carries it.
--
-- Alone in its file without a transaction, because a concurrent build commits by
-- itself (supabase/AGENTS.md, "Locks on large tables"). A run that failed runs again as
-- it is: the drop clears an index the failed build left.
-- Down: rollback_20270357420000_al1081_payout_tenant_key.sql
DROP INDEX CONCURRENTLY IF EXISTS private.processor_payouts_tenant_key;
CREATE UNIQUE INDEX CONCURRENTLY processor_payouts_tenant_key
  ON private.processor_payouts (settlement_account_id, payout_id, revision, tenant_id);

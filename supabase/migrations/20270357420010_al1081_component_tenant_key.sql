-- AL-1081 (Phase 20, P20-41): the key that lets a payout's snapshot name a revision of
-- private.settlement_components together with its organization. The primary key has no
-- organization, and a foreign key between two tenant tables carries it.
--
-- Alone in its file without a transaction, because a concurrent build commits by
-- itself (supabase/AGENTS.md, "Locks on large tables"). A run that failed runs again as
-- it is: the drop clears an index the failed build left.
-- Down: rollback_20270357420010_al1081_component_tenant_key.sql
DROP INDEX CONCURRENTLY IF EXISTS private.settlement_components_tenant_key;
CREATE UNIQUE INDEX CONCURRENTLY settlement_components_tenant_key
  ON private.settlement_components (settlement_account_id, component_id, revision, tenant_id);

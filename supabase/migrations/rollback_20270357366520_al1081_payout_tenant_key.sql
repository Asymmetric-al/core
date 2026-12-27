-- Rollback of 20270357366520_al1081_payout_tenant_key.sql. Operator use only; the migration
-- runner never applies it. Run it after the rollback of
-- 20270357366523_al1081_payout_composition.sql, whose foreign keys need this index.
DROP INDEX CONCURRENTLY IF EXISTS private.processor_payouts_tenant_key;

-- Rollback of 20270357420010_al1081_component_tenant_key.sql. Operator use only; the migration
-- runner never applies it. Run it after the rollback of
-- 20270357420020_al1081_payout_composition.sql, whose foreign keys need this index.
DROP INDEX CONCURRENTLY IF EXISTS private.settlement_components_tenant_key;

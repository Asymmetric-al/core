-- Rollback of 20270357366522_al1081_component_payment_index.sql. Operator use only; the
-- migration runner never applies it. Run it after the rollback of
-- 20270357366523_al1081_payout_composition.sql, whose reads use this index.
DROP INDEX CONCURRENTLY IF EXISTS private.settlement_components_payment_idx;

-- Rollback of 20270357366932_al3702_component_source_index.sql. Operator use only; the
-- migration runner never applies it. Roll back the dependent read first, when present, in
-- 20270357366928_al1148_support_cycle_close.sql.
DROP INDEX CONCURRENTLY IF EXISTS private.settlement_components_source_idx;

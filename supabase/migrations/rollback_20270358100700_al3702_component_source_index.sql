-- Rollback of 20270358100700_al3702_component_source_index.sql. Operator use only; the
-- migration runner never applies it. Roll back both dependent reads first, when present, in
-- 20270357366815_al1148_support_cycle_close.sql and
-- 20270357491000_al3702_gifts_from_before_the_opening.sql.
DROP INDEX CONCURRENTLY IF EXISTS private.settlement_components_source_idx;

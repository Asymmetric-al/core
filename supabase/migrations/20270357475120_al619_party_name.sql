-- AL-619. Recovery. Retrying clears an interrupted build. Until the index is
-- valid the same lookup can scan instead.
-- Down: rollback_20270357475120_al619_party_name.sql

DROP INDEX CONCURRENTLY IF EXISTS public.crm_search_party_name_idx;
CREATE INDEX CONCURRENTLY crm_search_party_name_idx ON public.parties
  USING gin (tenant_id,
             authz.crm_search_fold(pg_catalog.left(authz.staff_party_name(display_name, public_alias, security_level), 200)) extensions.gin_trgm_ops,
             authz.crm_search_name_keys(authz.crm_search_fold(pg_catalog.left(authz.staff_party_name(display_name, public_alias, security_level), 200))),
             authz.crm_search_pairs(authz.crm_search_fold(pg_catalog.left(authz.staff_party_name(display_name, public_alias, security_level), 200))));

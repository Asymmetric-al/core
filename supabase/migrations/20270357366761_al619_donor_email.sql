-- AL-619. Recovery. Retrying clears an interrupted build. Until the index is
-- valid the same lookup can scan instead.
-- Down: rollback_20270357366761_al619_donor_email.sql

DROP INDEX CONCURRENTLY IF EXISTS public.crm_search_donor_email_idx;
CREATE INDEX CONCURRENTLY crm_search_donor_email_idx ON public.donors
  USING gin (tenant_id,
             authz.crm_search_fold(pg_catalog.left(email, 320)) extensions.gin_trgm_ops,
             authz.crm_search_pairs(authz.crm_search_fold(pg_catalog.left(email, 320))));

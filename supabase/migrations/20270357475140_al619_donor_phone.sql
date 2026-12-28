-- AL-619. Recovery. Retrying clears an interrupted build. Until the index is
-- valid the same lookup can scan instead.
-- Down: rollback_20270357475140_al619_donor_phone.sql

DROP INDEX CONCURRENTLY IF EXISTS public.crm_search_donor_phone_idx;
CREATE INDEX CONCURRENTLY crm_search_donor_phone_idx ON public.donors
  USING gin (tenant_id,
             (pg_catalog.regexp_replace(pg_catalog.left(authz.staff_party_phone(phone, mobile, work_phone), 60), '[^0-9]', '', 'g')) extensions.gin_trgm_ops,
             authz.crm_search_pairs(pg_catalog.regexp_replace(pg_catalog.left(authz.staff_party_phone(phone, mobile, work_phone), 60), '[^0-9]', '', 'g')));

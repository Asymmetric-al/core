-- Rollback for 20270156010000_donors_party_key.sql
-- Dropping a constraint drops its index. Build a replacement first to keep
-- uniqueness in force and restore the standalone index from 20270155010000.

DROP INDEX CONCURRENTLY IF EXISTS public.donors_party_key_rollback_idx;
CREATE UNIQUE INDEX CONCURRENTLY donors_party_key_rollback_idx
  ON public.donors (tenant_id, party_id);

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.donors DROP CONSTRAINT donors_tenant_id_party_id_key;
ALTER INDEX public.donors_party_key_rollback_idx RENAME TO donors_tenant_id_party_id_key;

COMMIT;

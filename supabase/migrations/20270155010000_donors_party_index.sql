-- AL-2671: enforce one donor per Party in each organization without blocking
-- writes for the build. Clear any invalid index left by an interrupted build.
-- Down: rollback_20270155010000_donors_party_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.donors_tenant_id_party_id_key;
CREATE UNIQUE INDEX CONCURRENTLY donors_tenant_id_party_id_key
  ON public.donors (tenant_id, party_id);

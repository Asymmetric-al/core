-- AL-570. Dropping an attached constraint also removes its index.
DROP INDEX CONCURRENTLY IF EXISTS public.parties_tenant_id_id_kind_key;

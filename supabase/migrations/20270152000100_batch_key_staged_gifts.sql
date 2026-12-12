-- AL-2671: rebuild an interrupted concurrent index before the constraint swap.
DROP INDEX CONCURRENTLY IF EXISTS public.staged_gifts_tenant_id_id_key;
CREATE UNIQUE INDEX CONCURRENTLY staged_gifts_tenant_id_id_key
  ON public.staged_gifts (tenant_id, id);

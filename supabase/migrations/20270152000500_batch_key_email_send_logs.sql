-- AL-2671: rebuild an interrupted concurrent index before the constraint swap.
DROP INDEX CONCURRENTLY IF EXISTS public.email_send_logs_tenant_id_id_key;
CREATE UNIQUE INDEX CONCURRENTLY email_send_logs_tenant_id_id_key
  ON public.email_send_logs (tenant_id, id);

-- AL-2671: rebuild an interrupted concurrent index before the constraint swap.
DROP INDEX CONCURRENTLY IF EXISTS public.mission_control_tasks_tenant_id_id_key;
CREATE UNIQUE INDEX CONCURRENTLY mission_control_tasks_tenant_id_id_key
  ON public.mission_control_tasks (tenant_id, id);

-- Down for 20270231010000_wp12_ops.sql. Revert monthly application callers first.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
LOCK TABLE public.recurring_groups, public.recurring_provider_ops IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.recurring_groups) OR EXISTS (SELECT FROM public.recurring_provider_ops) THEN
    RAISE EXCEPTION 'monthly commitments require forward repair';
  END IF;
END;
$$;

DROP TRIGGER park_disconnected_recurring_ops ON public.payment_account_bindings;
DROP FUNCTION private.park_disconnected_recurring_ops();

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.claim_recurring_op(p_tenant_id uuid, p_op uuid, p_lease integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.record_recurring_op_result(p_tenant_id uuid, p_op uuid, p_attempt integer, p_res jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.claim_recurring_op(p_op uuid, p_lease integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.recurring_provider_ops AS t WHERE t.id = p_op;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.claim_recurring_op(v_tenant, p_op, p_lease);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_recurring_op_result(p_op uuid, p_attempt integer, p_res jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.recurring_provider_ops AS t WHERE t.id = p_op;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.record_recurring_op_result(v_tenant, p_op, p_attempt, p_res);
END;
$$;

CREATE OR REPLACE FUNCTION public.recurring_due_work(p_limit integer)
RETURNS TABLE(kind text, id uuid, tenant_id uuid, detail jsonb) LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;

DO $patch$
DECLARE
 definition text:=pg_get_functiondef('public.money_due_work(integer)'::regprocedure);
 old_text constant text:=$old$(e.tenant_id IS NOT NULL) AND (NOT ((NOT e.livemode) AND (e.event_type = ANY (public.recurring_event_types())))) AND (((e.processing_status = 'received'::text)$old$;
 new_text constant text:=$new$(e.tenant_id IS NOT NULL) AND (((e.processing_status = 'received'::text)$new$;
BEGIN
 IF (length(definition)-length(replace(definition,old_text,'')))<>length(old_text) THEN
   RAISE EXCEPTION 'Unexpected monthly event filter in public.money_due_work';
 END IF;
 EXECUTE replace(replace(definition,old_text,new_text),'LANGUAGE sql','LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER');
END $patch$;
DROP FUNCTION public.recurring_event_types();
DROP FUNCTION private.recurring_require_sendable(uuid, uuid, uuid);
DROP FUNCTION private.recurring_resend_cancel(uuid, uuid);

COMMIT;

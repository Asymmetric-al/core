-- Local giving reconciliation uses the staff session and reads one page of payment
-- evidence. The previous build keeps using its old reconciliation route until deploy.
-- CREATE INDEX takes SHARE on donations for its scan and build, blocking writers
-- until commit. The other DDL locks only new routines/catalogs. Calls lock the tenant and the
-- selected membership FOR SHARE. No money, case, or run rows are written.
-- Recovery probe: SELECT to_regprocedure('public.run_local_giving_reconciliation(uuid)') IS NOT NULL;
-- Down, after rolling back the application: in one transaction with a 5s lock
-- timeout, DROP FUNCTION public.run_local_giving_reconciliation(uuid), then
-- DROP FUNCTION tenant_guard.run_local_giving_reconciliation(uuid,uuid), then
-- DROP INDEX public.donations_local_reconciliation_page_idx.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX donations_local_reconciliation_page_idx ON public.donations (tenant_id, id)
  WHERE intake_format = 'line_based';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.run_local_giving_reconciliation(p_tenant_id uuid, p_after uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_ctx tenant_guard.command_context;
  v_result jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.gifts.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.gifts.manage');

  IF p_after IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.donations AS d
     WHERE d.tenant_id = v_ctx.tenant_id AND d.intake_format = 'line_based' AND d.id = p_after
  ) THEN
    RAISE EXCEPTION 'Reconciliation cursor not found.' USING ERRCODE = 'P0002';
  END IF;

  -- Limit intake keys before probing the three evidence indexes. The inclusive
  -- lower bound remains an index condition even in a cached generic plan.
  WITH candidates AS MATERIALIZED (
    SELECT d.id, d.status, d.provider_account_ref, d.livemode, d.stripe_payment_intent_id
      FROM public.donations AS d
     WHERE d.tenant_id = v_ctx.tenant_id AND d.intake_format = 'line_based'
       AND d.id >= COALESCE(p_after, '00000000-0000-0000-0000-000000000000'::uuid)
       AND (p_after IS NULL OR d.id > p_after)
     ORDER BY d.id
     LIMIT 51
  ), page AS MATERIALIZED (
    SELECT c.* FROM candidates AS c ORDER BY c.id LIMIT 50
  ), paid AS (
    SELECT p.id, s.id AS stage_id, g.id AS posted_id,
           CASE WHEN s.id IS NULL THEN 'paid_not_staged'
                WHEN s.status = 'posted' AND g.id IS NULL THEN 'posted_stage_without_posted_gift'
                WHEN g.id IS NOT NULL AND (g.staged_gift_id IS DISTINCT FROM s.id OR s.status <> 'posted')
                  THEN 'posted_gift_stage_mismatch'
           END AS reason
      FROM page AS p
      LEFT JOIN public.staged_gifts AS s
        ON s.tenant_id = v_ctx.tenant_id AND s.donation_id = p.id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = v_ctx.tenant_id AND g.donation_id = p.id
     WHERE p.status <> 'abandoned' AND EXISTS (
       SELECT 1 FROM public.payment_observations AS o
        WHERE o.tenant_id = v_ctx.tenant_id AND o.donation_id = p.id AND o.effect_kind = 'succeeded'
          AND o.provider_account_ref = p.provider_account_ref AND o.livemode = p.livemode
          AND o.payment_object_id = p.stripe_payment_intent_id
     )
  )
  SELECT pg_catalog.jsonb_build_object(
    'runId', NULL,
    'status', CASE WHEN count(reason) = 0 THEN 'succeeded' ELSE 'failed' END,
    'nextCursor', CASE WHEN (SELECT count(*) FROM candidates) > 50
                       THEN (SELECT id FROM page ORDER BY id DESC LIMIT 1) END,
    'checkedCounts', pg_catalog.jsonb_build_object(
      'intakes', (SELECT count(*) FROM page), 'paid', count(*),
      'staged', count(stage_id), 'posted', count(posted_id)),
    'findings', COALESCE(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('donationId', id, 'reason', reason) ORDER BY id
    ) FILTER (WHERE reason IS NOT NULL), '[]'::jsonb)
  ) INTO v_result FROM paid;
  RETURN v_result;
END;
$fn$;
REVOKE ALL ON FUNCTION tenant_guard.run_local_giving_reconciliation(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.run_local_giving_reconciliation(uuid,uuid) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.run_local_giving_reconciliation(p_after uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $fn$
  SELECT tenant_guard.run_local_giving_reconciliation(authz.current_tenant_id(), p_after);
$fn$;
ALTER FUNCTION public.run_local_giving_reconciliation(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.run_local_giving_reconciliation(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.run_local_giving_reconciliation(uuid) TO authenticated;
COMMIT;

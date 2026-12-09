-- Local giving reconciliation uses the staff session and reads one page of payment
-- evidence. The previous build keeps using its old reconciliation route until deploy.
-- The two index builds take SHARE on donations and payment_event_cases, blocking writers
-- until commit. The other DDL locks only new routines/catalogs. Calls lock the tenant and the
-- selected membership FOR SHARE. No money, case, or run rows are written.
-- Recovery probe: SELECT to_regprocedure('public.run_local_giving_reconciliation(uuid)') IS NOT NULL;
-- Down, after rolling back the application: in one transaction with a 5s lock
-- timeout, DROP FUNCTION public.run_local_giving_reconciliation(uuid);
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION tenant_guard.run_local_giving_reconciliation(uuid,uuid);
-- RESET ROLE;
-- DROP INDEX public.donations_local_reconciliation_page_idx, public.payment_event_cases_paid_intake_idx;
-- COMMIT; then SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX donations_local_reconciliation_page_idx ON public.donations (tenant_id, id)
  WHERE intake_format = 'line_based';

CREATE INDEX payment_event_cases_paid_intake_idx
  ON public.payment_event_cases (tenant_id, donation_id, payment_object_id)
  WHERE kind IN ('paid_after_abandon','paid_while_parked');

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.run_local_giving_reconciliation(p_tenant_id uuid, p_after uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_ctx tenant_guard.command_context;
  v_keys uuid[];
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

  -- The extra key signals another page. Only the first fifty reach the evidence query.
  v_keys := ARRAY(
    SELECT d.id FROM public.donations AS d
     WHERE d.tenant_id = v_ctx.tenant_id AND d.intake_format = 'line_based'
       AND d.id >= COALESCE(p_after, '00000000-0000-0000-0000-000000000000'::uuid)
       AND (p_after IS NULL OR d.id > p_after)
     ORDER BY d.id LIMIT 51
  );

  SELECT pg_catalog.jsonb_build_object(
    'runId', NULL,
    'status', CASE WHEN count(paid.reason) = 0 THEN 'succeeded' ELSE 'failed' END,
    'nextCursor', CASE WHEN cardinality(v_keys) = 51 THEN v_keys[50] END,
    'checkedCounts', pg_catalog.jsonb_build_object(
      'intakes', least(cardinality(v_keys), 50), 'paid', count(*),
      'staged', count(paid.stage_id), 'posted', count(paid.posted_id)),
    'findings', COALESCE(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('donationId', paid.id, 'reason', paid.reason) ORDER BY paid.id
    ) FILTER (WHERE paid.reason IS NOT NULL), '[]'::jsonb)
  ) INTO v_result
  FROM (
    SELECT p.id, s.id AS stage_id, g.id AS posted_id,
           CASE WHEN s.id IS NULL THEN 'paid_not_staged'
                WHEN s.status = 'posted' AND g.id IS NULL THEN 'posted_stage_without_posted_gift'
                WHEN g.id IS NOT NULL AND (g.staged_gift_id IS DISTINCT FROM s.id OR s.status <> 'posted')
                  THEN 'posted_gift_stage_mismatch'
           END AS reason
      FROM public.donations AS p
      LEFT JOIN public.staged_gifts AS s
        ON s.tenant_id = p.tenant_id AND s.donation_id = p.id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = p.tenant_id AND g.donation_id = p.id
     WHERE p.tenant_id = v_ctx.tenant_id AND p.id = ANY(v_keys[1:50])
       AND (EXISTS (
         SELECT 1 FROM public.payment_observations AS o
          WHERE o.tenant_id = p.tenant_id AND o.donation_id = p.id AND o.effect_kind = 'succeeded'
            AND o.provider_account_ref = p.provider_account_ref AND o.livemode = p.livemode
            AND o.payment_object_id = p.stripe_payment_intent_id
       ) OR EXISTS (
         -- These matched successes leave a case before the applier writes an observation.
         SELECT 1 FROM public.payment_event_cases AS c
         JOIN public.stripe_connect_events AS e ON e.tenant_id = c.tenant_id AND e.id = c.event_id
          WHERE c.tenant_id = p.tenant_id AND c.donation_id = p.id
            AND c.kind IN ('paid_after_abandon','paid_while_parked')
            AND (p.stripe_payment_intent_id IS NULL OR c.payment_object_id = p.stripe_payment_intent_id)
            AND e.provider_account_id = p.provider_account_ref AND e.livemode = p.livemode
            AND e.event_type = 'payment_intent.succeeded'
       ))
  ) AS paid;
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
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE
  v_requested_tenant uuid := authz.request_tenant_id();
BEGIN
  IF v_requested_tenant IS NULL OR authz.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE = '42501';
  END IF;
  -- Let the human-command gate authenticate the selection and report session expiry.
  RETURN tenant_guard.run_local_giving_reconciliation(v_requested_tenant, p_after);
END;
$fn$;
ALTER FUNCTION public.run_local_giving_reconciliation(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.run_local_giving_reconciliation(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.run_local_giving_reconciliation(uuid) TO authenticated;
COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');

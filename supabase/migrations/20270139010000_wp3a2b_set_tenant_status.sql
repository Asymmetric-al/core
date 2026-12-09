-- AL-2676, WP3a part 2b (plan 12 WP3 + Audit 4 H5): platform tenant lifecycle
-- status command.
--   platform.set_tenant_status(uuid, text, text)   platform command owned by
--     postgres (SECURITY DEFINER, SET search_path = ''): transitions a tenant
--     across active <-> suspended and active/suspended -> closed after
--     verifying active operator + aal2 MFA, locking the tenant row FOR UPDATE,
--     enforcing terminal closure and zero active commitments/financial
--     obligations before closing, and writing an immutable audit_logs row.
--   public.set_tenant_status(uuid, text, text)     Data API wrapper owned by
--     postgres (SECURITY INVOKER, SET search_path = ''), EXECUTE for
--     authenticated only.
-- Expand-only: replaces or drops no existing object.
--
-- Locks: catalog DDL locks on the two new routines only; no table locks.
--
-- Down (in one transaction):
--   DROP FUNCTION public.set_tenant_status(uuid,text,text),
--     platform.set_tenant_status(uuid,text,text);
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION platform.set_tenant_status(
  p_tenant_id uuid,
  p_status text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_reason text;
  v_previous_status text;
  v_updated_at timestamptz;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant id is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_status IS NULL OR p_status NOT IN ('active', 'suspended', 'closed') THEN
    RAISE EXCEPTION 'platform: status must be active, suspended, or closed'
      USING ERRCODE = '22023';
  END IF;

  v_reason := pg_catalog.btrim(
    p_reason,
    E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF p_reason IS NULL OR (pg_catalog.char_length(v_reason) BETWEEN 1 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: a reason of 1 to 500 characters is required'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  SELECT t.status, t.updated_at
    INTO v_previous_status, v_updated_at
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform: organization not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_previous_status = p_status THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenantId', p_tenant_id,
      'previousStatus', v_previous_status,
      'status', v_previous_status,
      'changed', false,
      'updatedAt', v_updated_at
    );
  END IF;

  IF v_previous_status = 'closed' THEN
    RAISE EXCEPTION 'tenant_closed_is_terminal'
      USING ERRCODE = '40001';
  END IF;

  IF p_status = 'closed' THEN
    IF EXISTS (
         SELECT 1
           FROM public.donor_pledges AS dp
          WHERE dp.tenant_id = p_tenant_id
            AND dp.status IN ('active', 'past_due', 'paused')
       )
       OR EXISTS (
         SELECT 1 FROM public.donations AS d
          WHERE d.tenant_id = p_tenant_id AND d.status IN ('pending', 'processing')
       )
       OR EXISTS (
         SELECT 1 FROM public.donation_saga_outbox AS dso
          WHERE dso.tenant_id = p_tenant_id
            AND ((dso.kind = 'legacy_saga' AND dso.status <> 'completed')
              OR (dso.kind = 'provider_request' AND (dso.outcome_unknown OR
                  dso.status IN ('queued', 'sending', 'retry_wait', 'parked', 'dead_letter'))))
       )
       OR EXISTS (
         SELECT 1 FROM public.stripe_connect_events AS e
          WHERE e.tenant_id = p_tenant_id
            AND e.processing_status IN ('received', 'processing', 'failed', 'dead_letter', 'deferred')
       )
       OR EXISTS (
         SELECT 1 FROM public.stripe_raw_events AS e
          WHERE e.tenant_id = p_tenant_id
            AND e.processing_status IN ('received', 'processing', 'failed', 'dead_letter')
       )
       OR EXISTS (
         SELECT 1
           FROM public.staged_gifts AS sg
          WHERE sg.tenant_id = p_tenant_id
            AND sg.status IN ('received', 'needs_review', 'ready_to_post')
       )
       OR EXISTS (
         SELECT 1
           FROM public.contribution_correction_requests AS ccr
          WHERE ccr.tenant_id = p_tenant_id
            AND ccr.status IN ('pending', 'decision_pending')
       )
       OR EXISTS (
         SELECT 1
           FROM public.contribution_refund_attempts AS cra
          WHERE cra.tenant_id = p_tenant_id
            AND (
              cra.state = 'claimed'
              OR cra.provider_outcome ->> 'status' IN ('pending', 'requires_action')
              OR (cra.provider_outcome ->> 'status' = 'local_update_failed' AND NOT EXISTS (
                SELECT 1 FROM public.donations AS d
                 WHERE d.tenant_id = cra.tenant_id AND d.id = cra.donation_id
                   AND ((d.intake_format = 'legacy_header' AND d.status = 'refunded'
                         AND d.refund_amount = d.amount AND cra.provider_reference_id = ANY(d.stripe_refund_ids))
                     OR EXISTS (
                       SELECT 1 FROM private.gift_refunds AS f
                        WHERE f.tenant_id = d.tenant_id AND f.donation_id = d.id
                          AND f.account = d.provider_account_ref AND f.livemode = d.livemode
                          AND f.currency = d.currency AND f.refund_id = cra.provider_reference_id
                          AND f.amount = cra.requested_amount AND f.state = 'confirmed'
                     ))
              ))
            )
       )
       OR EXISTS (
         SELECT 1
           FROM private.gift_refunds AS gr
          WHERE gr.tenant_id = p_tenant_id
            AND (gr.state = 'pending' OR (gr.state = 'confirmed' AND NOT gr.posted AND NOT EXISTS (
              SELECT 1 FROM public.staged_gifts AS sg
                JOIN public.donations AS d ON d.tenant_id = sg.tenant_id AND d.id = sg.donation_id
               WHERE sg.tenant_id = gr.tenant_id AND sg.donation_id = gr.donation_id
                 AND d.intake_format = 'line_based' AND sg.status = 'refunded' AND NOT EXISTS (
                   SELECT 1 FROM public.posted_gifts AS pg
                    WHERE pg.tenant_id = sg.tenant_id AND pg.donation_id = sg.donation_id
                 )
            )))
       )
       OR EXISTS (
         SELECT 1
           FROM private.posted_refund_reservations AS prr
          WHERE prr.tenant_id = p_tenant_id
            AND prr.state = 'held'
       )
       OR EXISTS (
         SELECT 1
           FROM public.gift_disputes AS gd
          WHERE gd.tenant_id = p_tenant_id
            AND (gd.status IN ('warning', 'open') OR (gd.status = 'lost' AND NOT gd.loss_posted))
       )
       OR EXISTS (
         SELECT 1
           FROM public.payment_repair_cases AS prc
          WHERE prc.tenant_id = p_tenant_id
            AND prc.resolved_at IS NULL
       )
       OR EXISTS (
         SELECT 1
           FROM public.payment_event_cases AS pec
          WHERE pec.tenant_id = p_tenant_id
            AND pec.resolved_at IS NULL
       ) THEN
      RAISE EXCEPTION 'tenant_has_active_obligations'
        USING ERRCODE = '40001';
    END IF;
  END IF;

  UPDATE public.tenants
     SET status = p_status,
         updated_at = pg_catalog.now()
   WHERE id = p_tenant_id
  RETURNING updated_at INTO v_updated_at;

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    p_tenant_id,
    v_operator,
    'tenant_status_changed',
    'tenant',
    p_tenant_id::text,
    pg_catalog.jsonb_build_object(
      'operator_user_id', v_operator,
      'tenant_id', p_tenant_id,
      'previous_status', v_previous_status,
      'new_status', p_status,
      'reason', v_reason
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenantId', p_tenant_id,
    'previousStatus', v_previous_status,
    'status', p_status,
    'changed', true,
    'updatedAt', v_updated_at
  );
END;
$$;

COMMENT ON FUNCTION platform.set_tenant_status(uuid, text, text) IS
  'Platform command (plan 12 WP3 + Audit 4 H5; AL-2676 WP3a part 2b): '
  'transitions an organization across active, suspended, and closed under '
  'platform operator aal2 authority, refusing terminal reopen or closure '
  'with active financial obligations, and writing an audit_logs row.';

ALTER FUNCTION platform.set_tenant_status(uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.set_tenant_status(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.set_tenant_status(uuid, text, text) TO authenticated;

CREATE FUNCTION public.set_tenant_status(
  p_tenant_id uuid,
  p_status text,
  p_reason text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.set_tenant_status(p_tenant_id, p_status, p_reason);
$$;

COMMENT ON FUNCTION public.set_tenant_status(uuid, text, text) IS
  'Wrapper of platform.set_tenant_status for the Data API (AL-2676 WP3a part 2b). '
  'Runs as the caller; EXECUTE for authenticated only.';

ALTER FUNCTION public.set_tenant_status(uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_tenant_status(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_tenant_status(uuid, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;

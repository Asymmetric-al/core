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

CREATE OR REPLACE FUNCTION public.money_due_work(p_limit integer)
 RETURNS TABLE(kind text, id uuid, tenant_id uuid, detail text)
 LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
BEGIN ATOMIC
  (SELECT 'dispute_event'::text,e.id,e.tenant_id,e.event_type FROM public.stripe_connect_events e
    WHERE pg_catalog.has_function_privilege('service_role','public.claim_deferred_dispute(uuid)','EXECUTE')
      AND e.processing_status='deferred' AND e.event_type LIKE 'charge.dispute.%'
      AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'needs_review'
      AND (NOT coalesce(e.processing_outcome ? 'dispute_attempt',false) OR e.next_attempt_at<=pg_catalog.clock_timestamp())
    ORDER BY e.next_attempt_at NULLS FIRST,e.received_at,e.id LIMIT p_limit)
  UNION ALL
  (SELECT 'refund_event'::text,e.id,e.tenant_id,e.event_type FROM public.stripe_connect_events e
   WHERE e.processing_status='deferred' AND (e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%')
    AND pg_catalog.has_function_privilege('service_role','public.claim_deferred_refund(uuid)','EXECUTE')
    AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'needs_review'
    AND (NOT COALESCE(e.processing_outcome ? 'refund_attempt',false) OR e.next_attempt_at<=pg_catalog.clock_timestamp())
   ORDER BY e.next_attempt_at NULLS FIRST,e.received_at,e.id LIMIT p_limit)
  UNION ALL
  (SELECT CASE WHEN o.request_kind='refund' THEN 'refund_operation' ELSE 'operation' END, o.id, o.tenant_id, o.request_kind
     FROM public.donation_saga_outbox AS o
    WHERE o.kind = 'provider_request'
      AND ((o.status = 'queued' AND o.next_attempt_at <= pg_catalog.clock_timestamp() - INTERVAL '2 minutes')
           OR (o.status = 'retry_wait' AND o.next_attempt_at <= pg_catalog.clock_timestamp())
           OR (o.status = 'sending' AND o.lease_expires_at < pg_catalog.clock_timestamp()))
      AND (
        o.attempt_count >= o.max_attempts
        OR (o.first_sent_at IS NOT NULL
            AND o.send_deadline <= pg_catalog.clock_timestamp() + INTERVAL '900 seconds')
        OR ((o.request_kind <> 'create_payment'
             OR EXISTS (
               SELECT 1
                 FROM public.tenants AS t
                WHERE t.id = o.tenant_id
                  AND t.status = 'active'
             ))
            AND EXISTS (
              SELECT 1
                FROM public.donations AS d
                JOIN public.payment_account_bindings AS b
                  ON b.tenant_id = d.tenant_id
                 AND b.id = d.payment_account_binding_id
               WHERE d.tenant_id = o.tenant_id
                 AND d.id = o.donation_id
                 AND (b.status='active' OR (o.request_kind='refund' AND b.status='restricted'))
            ))
      )
    ORDER BY o.next_attempt_at, o.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'unpaid'::TEXT, d.id, d.tenant_id, NULL::TEXT
     FROM public.donations AS d
    WHERE d.intake_format = 'line_based'
      AND d.status IN ('pending', 'failed')
      AND d.created_at <= pg_catalog.clock_timestamp() - INTERVAL '7 days'
    ORDER BY d.created_at, d.id
    LIMIT p_limit)
  UNION ALL
  (SELECT CASE WHEN e.event_type LIKE 'v2.core.account%' THEN 'account_event' ELSE 'payment_event' END,
          e.id,
          e.tenant_id,
          CASE WHEN e.event_type LIKE 'v2.core.account%'
               THEN e.event_type || '|' || e.provider_account_id
               ELSE e.event_type END
     FROM public.stripe_connect_events AS e
    WHERE e.tenant_id IS NOT NULL
      AND ((e.processing_status = 'received' AND e.received_at <= pg_catalog.clock_timestamp() - INTERVAL '2 minutes')
           OR (e.processing_status = 'failed' AND e.next_attempt_at <= pg_catalog.clock_timestamp())
           OR (e.processing_status = 'processing' AND e.lease_expires_at < pg_catalog.clock_timestamp()))
    ORDER BY e.received_at, e.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'auto_post'::TEXT, g.id, g.tenant_id, NULL::TEXT
     FROM public.staged_gifts AS g
     JOIN public.contribution_approval_policies AS cp
       ON cp.tenant_id = g.tenant_id
      AND cp.auto_posting_enabled
     JOIN public.donations AS d
       ON d.tenant_id = g.tenant_id
      AND d.id = g.donation_id
    WHERE NOT EXISTS(SELECT 1 FROM public.gift_disputes c WHERE c.tenant_id=g.tenant_id AND c.donation_id=g.donation_id AND c.status='open')
      AND g.intake_format = 'line_based'
      AND g.status NOT IN ('posted', 'refunded', 'voided', 'failed')
      AND g.donor_id IS NOT NULL
      AND d.status = 'completed'
      AND (COALESCE(d.refund_amount,0)=0 OR private.preposted_refund_matches(d.tenant_id,d.id))
      AND EXISTS (
        SELECT 1
          FROM public.tenants AS t
         WHERE t.id = g.tenant_id
           AND t.status = 'active'
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.posted_gifts AS p
         WHERE p.tenant_id = g.tenant_id
           AND (p.staged_gift_id = g.id OR p.donation_id = g.donation_id)
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.staged_gift_holds AS h
         WHERE h.tenant_id = g.tenant_id
           AND h.staged_gift_id = g.id
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.contribution_refund_attempts AS r
         WHERE r.tenant_id = g.tenant_id
           AND r.donation_id = g.donation_id
           AND (
             r.state = 'claimed'
             OR (
               r.state = 'finalized'
               AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled')
               AND NOT (coalesce(r.provider_outcome->>'status','') IN ('local_update_failed','succeeded')
                 AND private.preposted_attempt_matches(r.tenant_id,r.donation_id,r.provider_reference_id,r.requested_amount))
             )
           )
      )
      AND NOT (
        d.stripe_payment_intent_id IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM public.stripe_connect_events AS e
           WHERE e.tenant_id = g.tenant_id
             AND e.processing_status NOT IN ('processed', 'ignored')
             AND e.provider_account_id = d.provider_account_ref
             AND e.livemode = d.livemode
             AND (
               e.event_type LIKE 'charge.refund%'
               OR e.event_type LIKE 'refund.%'
               OR e.event_type LIKE 'charge.dispute.%'
             )
             AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = d.stripe_payment_intent_id
        )
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.mission_control_task_links AS l
          JOIN public.mission_control_tasks AS mt
            ON mt.id = l.task_id
           AND mt.tenant_id = l.tenant_id
         WHERE l.tenant_id = g.tenant_id
           AND l.record_type = 'donation'
           AND l.record_id = g.donation_id::TEXT
           AND mt.issue_type = 'payment_event_deferred'
           AND mt.status NOT IN ('resolved', 'closed', 'completed')
      )
      AND g.amount = (
        SELECT pg_catalog.sum(a.amount)
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = g.tenant_id
           AND a.staged_gift_id = g.id
      )
    ORDER BY g.created_at, g.id
    LIMIT p_limit)
  UNION ALL
  (SELECT w.kind, w.id, w.tenant_id, w.detail
     FROM (
       (SELECT 'account'::text AS kind, a.id, a.tenant_id, a.provider_account_id AS detail, a.reconciled_at AS sort_at
          FROM public.payment_provider_accounts a
          JOIN public.payment_account_bindings b ON b.tenant_id=a.tenant_id AND b.legal_entity_id=a.legal_entity_id
            AND b.provider_account_ref=a.provider_account_id AND b.livemode=a.livemode
         WHERE NOT a.livemode AND b.status IN ('pending','active','restricted')
         ORDER BY a.reconciled_at NULLS FIRST, b.id
         LIMIT p_limit)
       UNION ALL
       (SELECT 'ended_account'::text AS kind, b.id, a.tenant_id, NULL::text AS detail, s.checked_at AS sort_at
          FROM public.payment_provider_accounts a
          JOIN public.payment_account_bindings b ON b.tenant_id=a.tenant_id AND b.legal_entity_id=a.legal_entity_id
            AND b.provider_account_ref=a.provider_account_id AND b.livemode=a.livemode
          LEFT JOIN private.ended_payment_cursors s ON s.tenant_id=b.tenant_id AND s.binding_id=b.id
         WHERE NOT a.livemode AND b.status='disconnected' AND NOT coalesce(s.finished,false)
           AND pg_catalog.has_function_privilege('service_role','public.ended_payment_comparison(uuid,jsonb)','EXECUTE')
           AND ((NOT coalesce(s.access_lost,false) AND (s.lease_until IS NULL OR s.lease_until<=pg_catalog.clock_timestamp()))
             OR b.disconnected_at IS NULL OR b.disconnected_at+
             pg_catalog.make_interval(days=>(SELECT p.tail_days FROM private.ended_payment_policy p WHERE p.singleton))<=pg_catalog.clock_timestamp())
         ORDER BY s.checked_at NULLS FIRST, b.id
         LIMIT p_limit)
     ) AS w
    ORDER BY w.sort_at NULLS FIRST, w.id);
END;
DROP FUNCTION public.recurring_event_types();
DROP FUNCTION private.recurring_require_sendable(uuid, uuid, uuid);
DROP FUNCTION private.recurring_resend_cancel(uuid, uuid);

COMMIT;

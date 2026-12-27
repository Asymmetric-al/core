-- Rollback of 20270315010000_al2671_fair_posting_and_receipt_queues.sql
-- (AL-2671 FR-33). First return the application to a release that calls
-- neither public.auto_post_due_work nor the three-argument
-- public.gift_receipt_file_claim. public.money_due_work returns to its
-- 20270257020000 text and public.gift_receipt_file_claim(integer, integer) to
-- its 20270212010000 text, with owner, marks and grants as they were, and the
-- two added functions are dropped. No row changes: a gift stays due and a
-- file stays claimed, put off or ready as it was. Automatic posting and the
-- receipt claim go back to one platform-wide order by age.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.money_due_work(p_limit integer)
 RETURNS TABLE(kind text, id uuid, tenant_id uuid, detail text)
 LANGUAGE sql
 SET search_path TO ''
BEGIN ATOMIC
( SELECT 'dispute_event'::text AS text,
     e.id,
     e.tenant_id,
     e.event_type
    FROM public.stripe_connect_events e
   WHERE (has_function_privilege('service_role'::name, 'public.claim_deferred_dispute(uuid)'::text, 'EXECUTE'::text) AND (e.processing_status = 'deferred'::text) AND (e.event_type ~~ 'charge.dispute.%'::text) AND ((COALESCE((e.processing_outcome ->> 'outcome'::text), ''::text) <> ALL (ARRAY['needs_review'::text, 'awaiting_stage'::text])) OR (((e.processing_outcome ->> 'awaiting_stage'::text) = 'true'::text) AND (NOT (e.processing_outcome ? 'recovery_attempt'::text)) AND (EXISTS ( SELECT 1
            FROM (public.donations anchor
              JOIN public.staged_gifts stage ON (((stage.tenant_id = anchor.tenant_id) AND (stage.donation_id = anchor.id))))
           WHERE ((anchor.tenant_id = e.tenant_id) AND (anchor.provider_account_ref = e.provider_account_id) AND (anchor.livemode = e.livemode) AND (anchor.stripe_payment_intent_id = (e.raw_payload #>> '{data,object,payment_intent}'::text[]))))))) AND ((NOT COALESCE((e.processing_outcome ? 'dispute_attempt'::text), false)) OR (e.next_attempt_at <= clock_timestamp())))
   ORDER BY e.next_attempt_at NULLS FIRST, e.received_at, e.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT 'refund_event'::text AS text,
     e.id,
     e.tenant_id,
     e.event_type
    FROM public.stripe_connect_events e
   WHERE ((e.processing_status = 'deferred'::text) AND ((e.event_type ~~ 'refund.%'::text) OR (e.event_type ~~ 'charge.refund%'::text)) AND has_function_privilege('service_role'::name, 'public.claim_deferred_refund(uuid)'::text, 'EXECUTE'::text) AND ((COALESCE((e.processing_outcome ->> 'outcome'::text), ''::text) <> ALL (ARRAY['needs_review'::text, 'awaiting_stage'::text])) OR (((e.processing_outcome ->> 'awaiting_stage'::text) = 'true'::text) AND (NOT (e.processing_outcome ? 'recovery_attempt'::text)) AND (EXISTS ( SELECT 1
            FROM (public.donations anchor
              JOIN public.staged_gifts stage ON (((stage.tenant_id = anchor.tenant_id) AND (stage.donation_id = anchor.id))))
           WHERE ((anchor.tenant_id = e.tenant_id) AND (anchor.provider_account_ref = e.provider_account_id) AND (anchor.livemode = e.livemode) AND (anchor.stripe_payment_intent_id = (e.raw_payload #>> '{data,object,payment_intent}'::text[]))))))) AND ((NOT COALESCE((e.processing_outcome ? 'refund_attempt'::text), false)) OR (e.next_attempt_at <= clock_timestamp())))
   ORDER BY e.next_attempt_at NULLS FIRST, e.received_at, e.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT
         CASE
             WHEN (o.request_kind = 'refund'::text) THEN 'refund_operation'::text
             ELSE 'operation'::text
         END AS "case",
     o.id,
     o.tenant_id,
     o.request_kind
    FROM public.donation_saga_outbox o
   WHERE ((o.kind = 'provider_request'::text) AND (((o.status = 'queued'::text) AND (o.next_attempt_at <= (clock_timestamp() - '00:02:00'::interval))) OR ((o.status = 'retry_wait'::text) AND (o.next_attempt_at <= clock_timestamp())) OR ((o.status = 'sending'::text) AND (o.lease_expires_at < clock_timestamp()))) AND ((o.attempt_count >= o.max_attempts) OR ((o.first_sent_at IS NOT NULL) AND (o.send_deadline <= (clock_timestamp() + '00:15:00'::interval))) OR (((o.request_kind <> 'create_payment'::text) OR (EXISTS ( SELECT 1
            FROM public.tenants t
           WHERE ((t.id = o.tenant_id) AND (t.status = 'active'::text))))) AND (EXISTS ( SELECT 1
            FROM (public.donations d
              JOIN public.payment_account_bindings b ON (((b.tenant_id = d.tenant_id) AND (b.id = d.payment_account_binding_id))))
           WHERE ((d.tenant_id = o.tenant_id) AND (d.id = o.donation_id) AND ((b.status = 'active'::text) OR ((o.request_kind = 'refund'::text) AND (b.status = 'restricted'::text)))))))))
   ORDER BY o.next_attempt_at, o.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT 'refund_operation'::text AS text,
     o.id,
     o.tenant_id,
     o.request_kind
    FROM (((public.donation_saga_outbox o
      JOIN private.posted_refund_reservations r ON (((r.tenant_id = o.tenant_id) AND (r.operation_id = o.id))))
      JOIN public.donations d ON (((d.tenant_id = o.tenant_id) AND (d.id = o.donation_id))))
      JOIN public.payment_account_bindings b ON (((b.tenant_id = d.tenant_id) AND (b.id = d.payment_account_binding_id) AND (b.status = 'active'::text) AND (b.provider_account_ref = o.provider_account_ref) AND (b.livemode = o.livemode))))
   WHERE ((o.kind = 'provider_request'::text) AND (o.status = 'parked'::text) AND (o.request_kind = 'refund'::text) AND o.outcome_unknown AND (NOT o.livemode) AND (o.send_deadline <= statement_timestamp()) AND (r.read_failures < 8) AND ((r.read_after IS NULL) OR (r.read_after <= statement_timestamp())))
   ORDER BY COALESCE(r.read_after, o.send_deadline), o.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT 'unpaid'::text AS text,
     d.id,
     d.tenant_id,
     NULL::text AS text
    FROM public.donations d
   WHERE ((d.intake_format = 'line_based'::text) AND (d.status = ANY (ARRAY['pending'::text, 'failed'::text])) AND (d.created_at <= (clock_timestamp() - '7 days'::interval)))
   ORDER BY d.created_at, d.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT
         CASE
             WHEN (e.event_type ~~ 'v2.core.account%'::text) THEN 'account_event'::text
             ELSE 'payment_event'::text
         END AS "case",
     e.id,
     e.tenant_id,
         CASE
             WHEN (e.event_type ~~ 'v2.core.account%'::text) THEN ((e.event_type || '|'::text) || e.provider_account_id)
             ELSE e.event_type
         END AS event_type
    FROM public.stripe_connect_events e
   WHERE ((e.tenant_id IS NOT NULL) AND (NOT ((NOT e.livemode) AND (e.event_type = ANY (public.recurring_event_types())))) AND (((e.processing_status = 'received'::text) AND (e.received_at <= (clock_timestamp() - '00:02:00'::interval))) OR ((e.processing_status = 'failed'::text) AND (e.next_attempt_at <= clock_timestamp())) OR ((e.processing_status = 'processing'::text) AND (e.lease_expires_at < clock_timestamp()))))
   ORDER BY e.received_at, e.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT 'auto_post'::text AS text,
     g.id,
     g.tenant_id,
     NULL::text AS text
    FROM ((public.staged_gifts g
      JOIN public.contribution_approval_policies cp ON (((cp.tenant_id = g.tenant_id) AND cp.auto_posting_enabled)))
      JOIN public.donations d ON (((d.tenant_id = g.tenant_id) AND (d.id = g.donation_id))))
   WHERE ((NOT (EXISTS ( SELECT 1
            FROM public.gift_disputes c
           WHERE ((c.tenant_id = g.tenant_id) AND (c.donation_id = g.donation_id) AND (c.status = 'open'::text))))) AND (g.intake_format = 'line_based'::text) AND (g.status <> ALL (ARRAY['posted'::text, 'refunded'::text, 'voided'::text, 'failed'::text])) AND (g.donor_id IS NOT NULL) AND (g.gift_date IS NOT NULL) AND (d.status = 'completed'::text) AND ((COALESCE(d.refund_amount, (0)::bigint) = 0) OR private.preposted_refund_matches(d.tenant_id, d.id)) AND (EXISTS ( SELECT 1
            FROM public.tenants t
           WHERE ((t.id = g.tenant_id) AND (t.status = 'active'::text)))) AND (NOT (EXISTS ( SELECT 1
            FROM public.posted_gifts p
           WHERE ((p.tenant_id = g.tenant_id) AND ((p.staged_gift_id = g.id) OR (p.donation_id = g.donation_id)))))) AND (NOT (EXISTS ( SELECT 1
            FROM public.staged_gift_holds h
           WHERE ((h.tenant_id = g.tenant_id) AND (h.staged_gift_id = g.id))))) AND (NOT (EXISTS ( SELECT 1
            FROM public.contribution_refund_attempts r
           WHERE ((r.tenant_id = g.tenant_id) AND (r.donation_id = g.donation_id) AND ((r.state = 'claimed'::text) OR ((r.state = 'finalized'::text) AND (COALESCE((r.provider_outcome ->> 'status'::text), ''::text) <> ALL (ARRAY['failed'::text, 'canceled'::text])) AND (NOT ((COALESCE((r.provider_outcome ->> 'status'::text), ''::text) = ANY (ARRAY['local_update_failed'::text, 'succeeded'::text])) AND private.preposted_attempt_matches(r.tenant_id, r.donation_id, r.provider_reference_id, r.requested_amount))))))))) AND (NOT ((d.stripe_payment_intent_id IS NOT NULL) AND (EXISTS ( SELECT 1
            FROM public.stripe_connect_events e
           WHERE ((e.tenant_id = g.tenant_id) AND (e.processing_status <> ALL (ARRAY['processed'::text, 'ignored'::text])) AND (e.provider_account_id = d.provider_account_ref) AND (e.livemode = d.livemode) AND ((e.event_type ~~ 'charge.refund%'::text) OR (e.event_type ~~ 'refund.%'::text) OR (e.event_type ~~ 'charge.dispute.%'::text)) AND ((((e.raw_payload -> 'data'::text) -> 'object'::text) ->> 'payment_intent'::text) = d.stripe_payment_intent_id)))))) AND (NOT (EXISTS ( SELECT 1
            FROM (public.mission_control_task_links l
              JOIN public.mission_control_tasks mt ON (((mt.id = l.task_id) AND (mt.tenant_id = l.tenant_id))))
           WHERE ((l.tenant_id = g.tenant_id) AND (l.record_type = 'donation'::text) AND (l.record_id = (g.donation_id)::text) AND (mt.issue_type = 'payment_event_deferred'::text) AND (mt.status <> ALL (ARRAY['resolved'::text, 'closed'::text, 'completed'::text])))))) AND ((g.amount)::numeric = ( SELECT sum(a.amount) AS sum
            FROM public.staged_gift_allocations a
           WHERE ((a.tenant_id = g.tenant_id) AND (a.staged_gift_id = g.id)))))
   ORDER BY g.created_at, g.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT w.kind,
     w.id,
     w.tenant_id,
     w.detail
    FROM (( SELECT 'account'::text AS kind,
             a.id,
             a.tenant_id,
             a.provider_account_id AS detail,
             a.reconciled_at AS sort_at
            FROM (public.payment_provider_accounts a
              JOIN public.payment_account_bindings b ON (((b.tenant_id = a.tenant_id) AND (b.legal_entity_id = a.legal_entity_id) AND (b.provider_account_ref = a.provider_account_id) AND (b.livemode = a.livemode))))
           WHERE ((NOT a.livemode) AND (b.status = ANY (ARRAY['pending'::text, 'active'::text, 'restricted'::text])))
           ORDER BY a.reconciled_at NULLS FIRST, b.id
          LIMIT money_due_work.p_limit)
         UNION ALL
         ( SELECT 'ended_account'::text AS kind,
             b.id,
             a.tenant_id,
             NULL::text AS detail,
             s.checked_at AS sort_at
            FROM ((public.payment_provider_accounts a
              JOIN public.payment_account_bindings b ON (((b.tenant_id = a.tenant_id) AND (b.legal_entity_id = a.legal_entity_id) AND (b.provider_account_ref = a.provider_account_id) AND (b.livemode = a.livemode))))
              LEFT JOIN private.ended_payment_cursors s ON (((s.tenant_id = b.tenant_id) AND (s.binding_id = b.id))))
           WHERE ((NOT a.livemode) AND (b.status = 'disconnected'::text) AND (NOT COALESCE(s.finished, false)) AND has_function_privilege('service_role'::name, 'public.ended_payment_comparison(uuid,jsonb)'::text, 'EXECUTE'::text) AND (((NOT COALESCE(s.access_lost, false)) AND ((s.lease_until IS NULL) OR (s.lease_until <= clock_timestamp()))) OR (b.disconnected_at IS NULL) OR ((b.disconnected_at + make_interval(days => ( SELECT p.tail_days
                    FROM private.ended_payment_policy p
                   WHERE p.singleton))) <= clock_timestamp())))
           ORDER BY s.checked_at NULLS FIRST, b.id
          LIMIT money_due_work.p_limit)) w
   ORDER BY w.sort_at NULLS FIRST, w.id);
END;

DROP FUNCTION public.auto_post_due_work(integer, uuid[]);

CREATE OR REPLACE FUNCTION public.gift_receipt_file_claim(p_limit integer, p_max_template integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rows JSONB;
  v_row public.gift_receipt_files%ROWTYPE;
  v_ids UUID[] := '{}';
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 25 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_limit must be between 1 and 25'
      USING ERRCODE = '22023';
  END IF;

  IF p_max_template IS NULL OR p_max_template < 1 OR p_max_template > 2 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_max_template must be 1 or 2'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.process_receipt_reissues(p_limit);

  INSERT INTO public.gift_receipt_files (tenant_id, facts_id, template_version)
  SELECT f.tenant_id, f.id, private.receipt_file_template(f.facts_version)
    FROM public.gift_receipt_facts AS f
   WHERE f.fact_reason <> 'void'
     AND NOT EXISTS (
           SELECT 1
             FROM public.gift_receipt_files AS r
            WHERE r.tenant_id = f.tenant_id
              AND r.facts_id = f.id
              AND (r.status = 'ready'
                   OR r.template_version = private.receipt_file_template(f.facts_version))
         )
     AND NOT EXISTS (
           SELECT 1
             FROM public.gift_receipt_facts AS n
            WHERE n.tenant_id = f.tenant_id
              AND n.posted_gift_id = f.posted_gift_id
              AND n.facts_version > f.facts_version
         )
   ORDER BY f.created_at, f.id
   LIMIT 200
  ON CONFLICT ON CONSTRAINT gift_receipt_files_facts_template_key DO NOTHING;

  UPDATE public.gift_receipt_files AS r
     SET status = 'pending',
         pending_reason = 'render_failed',
         claim_token = NULL,
         claimed_at = NULL,
         updated_at = pg_catalog.now()
   WHERE r.status = 'rendering'
     AND r.claimed_at < pg_catalog.now() - INTERVAL '10 minutes'
     AND r.attempts >= 3
     AND (
           r.attempts >= 6
           OR NOT EXISTS (
                SELECT 1
                  FROM storage.objects AS o
                 WHERE o.bucket_id = 'gift-files'
                   AND o.name = r.storage_key
              )
         );

  FOR v_row IN
    SELECT r.*
      FROM public.gift_receipt_files AS r
      JOIN public.gift_receipt_facts AS f
        ON f.tenant_id = r.tenant_id
       AND f.id = r.facts_id
     WHERE r.status <> 'ready'
       AND f.fact_reason <> 'void'
       AND r.template_version = private.receipt_file_template(f.facts_version)
       AND r.template_version <= p_max_template
       AND NOT EXISTS (SELECT 1 FROM private.receipt_reissues q
                        WHERE q.tenant_id=f.tenant_id AND q.previous_facts_id=f.id)
       AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= pg_catalog.clock_timestamp())
       AND (
             r.status = 'pending'
             OR r.claimed_at < pg_catalog.now() - INTERVAL '10 minutes'
           )
       AND (
             (
               r.attempts < 3
               AND (
                     r.status = 'rendering'
                     OR r.pending_reason IN ('awaiting_render', 'renderer_not_configured')
                   )
             )
             OR (
                  r.status = 'rendering'
                  AND r.attempts < 6
                  AND EXISTS (
                        SELECT 1
                          FROM storage.objects AS o
                         WHERE o.bucket_id = 'gift-files'
                           AND o.name = r.storage_key
                      )
                )
           )
       AND NOT EXISTS (
             SELECT 1
               FROM public.gift_receipt_facts AS n
              WHERE n.tenant_id = f.tenant_id
                AND n.posted_gift_id = f.posted_gift_id
                AND n.facts_version > f.facts_version
           )
     ORDER BY (r.attempts = 0 AND r.next_attempt_at IS NOT NULL),
              COALESCE(r.next_attempt_at, r.created_at),
              r.created_at,
              r.id
     LIMIT p_limit + 64
     FOR UPDATE OF r SKIP LOCKED
  LOOP
    EXIT WHEN pg_catalog.cardinality(v_ids) >= p_limit;

    IF private.receipt_file_admitted(v_row) THEN
      v_ids := v_ids || v_row.id;
    ELSE
      UPDATE public.gift_receipt_files AS r
         SET next_attempt_at = pg_catalog.now() + INTERVAL '30 minutes',
             updated_at = pg_catalog.now()
       WHERE r.id = v_row.id;
    END IF;
  END LOOP;

  WITH claimed AS (
    UPDATE public.gift_receipt_files AS r
       SET status = 'rendering',
           pending_reason = NULL,
           claim_token = pg_catalog.gen_random_uuid(),
           claimed_at = pg_catalog.now(),
           attempts = r.attempts + 1,
           updated_at = pg_catalog.now(),
           prior_delivery_event_id = CASE
             WHEN r.template_version >= 2 AND r.prior_delivery_checked_at IS NULL
               THEN private.receipt_prior_delivery_event(r.tenant_id, r.facts_id)
             ELSE r.prior_delivery_event_id
           END,
           prior_delivery_checked_at = CASE
             WHEN r.template_version >= 2 AND r.prior_delivery_checked_at IS NULL
               THEN pg_catalog.clock_timestamp()
             ELSE r.prior_delivery_checked_at
           END
     WHERE r.id = ANY (v_ids)
    RETURNING r.id, r.tenant_id, r.facts_id, r.template_version, r.storage_key,
              r.claim_token, r.attempts, r.created_at, r.prior_delivery_event_id
  )
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', c.id,
               'tenant_id', c.tenant_id,
               'template_version', c.template_version,
               'storage_key', c.storage_key,
               'claim_token', c.claim_token,
               'attempt', c.attempts,
               'stored', EXISTS (
                 SELECT 1
                   FROM storage.objects AS o
                  WHERE o.bucket_id = 'gift-files'
                    AND o.name = c.storage_key
               ),
               'facts', pg_catalog.jsonb_build_object(
                 'receipt_number', f.receipt_number,
                 'facts_version', f.facts_version,
                 'fact_reason', f.fact_reason,
                 'donor_legal_name', f.donor_legal_name,
                 'donor_address', f.donor_address,
                 'issuer_legal_name', f.issuer_legal_name,
                 'issuer_country_code', f.issuer_country_code,
                 'issuer_tax_id', f.issuer_tax_id,
                 'currency', f.currency,
                 'gift_date', f.gift_date,
                 'total_amount_cents', f.total_amount_cents,
                 'tax_deductible_amount_cents', f.tax_deductible_amount_cents,
                 'issued_at', f.issued_at
               ),
               'lines', (
                 SELECT COALESCE(
                          pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object(
                              'line_number', (e.line ->> 'line_number')::INTEGER,
                              'amount_cents', (e.line ->> 'amount_cents')::BIGINT,
                              'kind', CASE
                                        WHEN e.line ->> 'missionary_id' IS NOT NULL
                                          OR fd.missionary_id IS NOT NULL THEN 'worker'
                                        WHEN COALESCE((e.line ->> 'is_fee_cover')::BOOLEAN, false) THEN 'fee'
                                        ELSE 'organization'
                                      END,
                              'name', CASE
                                        WHEN e.line ->> 'missionary_id' IS NOT NULL
                                          THEN private.receipt_worker_label(c.tenant_id,(e.line ->> 'missionary_id')::uuid,e.line ->> 'label')
                                        WHEN fd.missionary_id IS NOT NULL
                                          THEN private.worker_published_name(c.tenant_id, fd.missionary_id)
                                        ELSE e.line ->> 'label'
                                      END,
                              'restriction_class', CASE
                                                     WHEN e.line ->> 'missionary_id' IS NOT NULL
                                                       OR fd.missionary_id IS NOT NULL
                                                       OR COALESCE((e.line ->> 'is_fee_cover')::BOOLEAN, false) THEN NULL
                                                     WHEN e.line ? 'restriction_class' THEN e.line ->> 'restriction_class'
                                                     WHEN fd.fund_kind = 'organization' THEN fd.restriction_class
                                                     ELSE NULL
                                                   END
                            )
                            ORDER BY (e.line ->> 'line_number')::INTEGER
                          ),
                          '[]'::JSONB
                        )
                   FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) AS e(line)
                   LEFT JOIN public.funds AS fd
                     ON fd.tenant_id = c.tenant_id
                    AND fd.id = NULLIF(e.line ->> 'fund_id', '')::UUID
               )
             ) || CASE
                    WHEN c.template_version >= 2
                      THEN pg_catalog.jsonb_build_object('replaces_prior', c.prior_delivery_event_id IS NOT NULL)
                    ELSE '{}'::JSONB
                  END
             ORDER BY c.created_at, c.id
           ),
           '[]'::JSONB
         )
    INTO v_rows
    FROM claimed AS c
    JOIN public.gift_receipt_facts AS f
      ON f.tenant_id = c.tenant_id
     AND f.id = c.facts_id;

  RETURN pg_catalog.jsonb_build_object('rows', v_rows);
END;
$$;

DROP FUNCTION public.gift_receipt_file_claim(integer, integer, uuid[]);

COMMIT;

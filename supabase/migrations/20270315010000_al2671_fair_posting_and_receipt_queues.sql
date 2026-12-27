-- EXPAND-EXCEPTION: Replaces public.money_due_work(integer) and public.gift_receipt_file_claim(integer, integer) in place, keeping signature, return type, marks, owner and grants; adds two service-only functions. The revokes restate, for the two new functions, that no request role may call them. issue=AL-2671
-- AL-2671 / FR-33: every organization's due gifts and receipt files get a
-- turn, and a run can ask for the next page.
--
-- Before this file, public.money_due_work listed the 25 oldest gifts due for
-- automatic posting on the whole platform, and the receipt claim took the
-- oldest file on the whole platform. While one organization had a backlog,
-- every other organization waited behind all of it.
--
-- 1. New public.auto_post_due_work(p_limit, p_tried): the gifts due for
--    automatic posting, by turn. The rule for "due" is the one
--    public.money_due_work had, moved here, and is now written once. Two of
--    its checks are written another way, with the same answers, because each
--    read an organization's whole history again for every due gift, and a
--    large history made the list miss the schedule's deadline for one database
--    call. Whether a refund or dispute event for the gift's payment is still
--    being handled is now looked up among the open events, read once for the
--    whole list. Whether the gift is already posted is now two lookups, by
--    staged gift and by donation, each on its own unique index, in place of
--    one that joined them with OR. The function turns just-in-time compilation
--    off for itself: compiling this query took several times longer than
--    running it. p_tried names the gifts this run has tried so far, posted or
--    not. Each organization's due gifts are numbered by age, from the count
--    of its own gifts among those, so turns go on from one page of a run to
--    the next: every organization's first gift comes before any second one,
--    whatever page they are on, and gifts with the same number come oldest
--    first. A gift that was tried and is still due comes after all others. As
--    for the claim in item 3, no caller names an organization. Every row also
--    carries how many gifts are due in all and the age in seconds of the
--    oldest.
-- 2. public.money_due_work: only its auto_post part changes. It takes its rows
--    from item 1, in that order, with the same columns. Its other parts are
--    character for character those of 20270257020000.
-- 3. New public.gift_receipt_file_claim(p_limit, p_max_template, p_claimed):
--    the claim of 20270212010000 with these differences:
--    - p_claimed names the files this run has claimed so far. Each
--      organization's claimable files are numbered from the count of its own
--      files among those. Files are claimed by that number, then in the order
--      of 20270212010000, which still decides the order inside one
--      organization. As before, no caller names an organization or a storage
--      key.
--    - A candidate is ranked first and locked after, one at a time. The lock
--      takes the row only in the version that was ranked (its xmin), so a row
--      that another claim changed in between is passed over, as SKIP LOCKED
--      passes over one that is still locked. The rule for "claimable" does
--      not change.
--    - Only a run's first claim, whose p_claimed is empty, looks for receipt
--      facts that have no file row. The insert trigger makes that row; the
--      search is for the few it could not make, and it reads every receipt
--      fact of the platform, too much to repeat for each file of a long run.
--    - The answer adds put_off (how many files this call refused and put off
--      for 30 minutes), and due and oldest_due_seconds as this call found
--      them. A run whose claim is empty but put files off can go on.
--    - p_limit 0 claims, seeds and changes nothing, and only answers those
--      figures.
-- 4. public.gift_receipt_file_claim(integer, integer) calls item 3 with an
--    empty p_claimed and still refuses p_limit below 1. The running release
--    claims one file at a time through it: with no counts, the first turn of
--    the organization whose file is oldest is the file it claimed before.
--
-- No row, table, column, index, trigger or policy changes, and no table is
-- locked. Every call is still made by the service role alone.
--
-- Down: rollback_20270315010000_al2671_fair_posting_and_receipt_queues.sql.
-- First return the application to a release that does not call items 1 and 3.
--
-- Recovery. This file cannot run twice: a run lost between its COMMIT and its
-- ledger row stops on the next run at its first statement, CREATE FUNCTION
-- public.auto_post_due_work (42723), and changes nothing. This file has
-- committed when this read-only check is true: SELECT
-- to_regprocedure('public.auto_post_due_work(integer,uuid[])') IS NOT NULL.
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270315010000, in place of the section's own.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.auto_post_due_work(p_limit integer, p_tried uuid[])
 RETURNS TABLE(id uuid, tenant_id uuid, due bigint, oldest_due_seconds bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
BEGIN ATOMIC
 SELECT q.id,
     q.tenant_id,
     q.due,
     q.oldest_due_seconds
    FROM ( SELECT g.id,
             g.tenant_id,
             g.created_at,
             seen.tried,
             COALESCE(taken.turns, (0)::bigint) + row_number() OVER (PARTITION BY g.tenant_id, seen.tried ORDER BY g.created_at, g.id) AS turn,
             count(*) OVER () AS due,
             floor(EXTRACT(epoch FROM statement_timestamp() - min(g.created_at) OVER ()))::bigint AS oldest_due_seconds
        FROM ((public.staged_gifts g
          JOIN public.contribution_approval_policies cp ON (((cp.tenant_id = g.tenant_id) AND cp.auto_posting_enabled)))
          JOIN public.donations d ON (((d.tenant_id = g.tenant_id) AND (d.id = g.donation_id))))
             LEFT JOIN ( SELECT t.tenant_id, count(*) AS turns
                FROM public.staged_gifts t
               WHERE (t.id = ANY (auto_post_due_work.p_tried))
               GROUP BY t.tenant_id) taken ON ((taken.tenant_id = g.tenant_id))
             CROSS JOIN LATERAL ( SELECT COALESCE((g.id IN ( SELECT t.id
                FROM unnest(auto_post_due_work.p_tried) t(id))), false) AS tried) seen
       WHERE ((NOT (EXISTS ( SELECT 1
                FROM public.gift_disputes c
               WHERE ((c.tenant_id = g.tenant_id) AND (c.donation_id = g.donation_id) AND (c.status = 'open'::text))))) AND (g.intake_format = 'line_based'::text) AND (g.status <> ALL (ARRAY['posted'::text, 'refunded'::text, 'voided'::text, 'failed'::text])) AND (g.donor_id IS NOT NULL) AND (g.gift_date IS NOT NULL) AND (d.status = 'completed'::text) AND ((COALESCE(d.refund_amount, (0)::bigint) = 0) OR private.preposted_refund_matches(d.tenant_id, d.id)) AND (EXISTS ( SELECT 1
                FROM public.tenants t
               WHERE ((t.id = g.tenant_id) AND (t.status = 'active'::text)))) AND (NOT (EXISTS ( SELECT 1
                FROM public.posted_gifts p
               WHERE ((p.tenant_id = g.tenant_id) AND (p.staged_gift_id = g.id))))) AND (NOT (EXISTS ( SELECT 1
                FROM public.posted_gifts p
               WHERE ((p.tenant_id = g.tenant_id) AND (p.donation_id = g.donation_id))))) AND (NOT (EXISTS ( SELECT 1
                FROM public.staged_gift_holds h
               WHERE ((h.tenant_id = g.tenant_id) AND (h.staged_gift_id = g.id))))) AND (NOT (EXISTS ( SELECT 1
                FROM public.contribution_refund_attempts r
               WHERE ((r.tenant_id = g.tenant_id) AND (r.donation_id = g.donation_id) AND ((r.state = 'claimed'::text) OR ((r.state = 'finalized'::text) AND (COALESCE((r.provider_outcome ->> 'status'::text), ''::text) <> ALL (ARRAY['failed'::text, 'canceled'::text])) AND (NOT ((COALESCE((r.provider_outcome ->> 'status'::text), ''::text) = ANY (ARRAY['local_update_failed'::text, 'succeeded'::text])) AND private.preposted_attempt_matches(r.tenant_id, r.donation_id, r.provider_reference_id, r.requested_amount))))))))) AND (NOT COALESCE((ROW(g.tenant_id, d.provider_account_ref, d.livemode, d.stripe_payment_intent_id) IN ( SELECT e.tenant_id,
                  e.provider_account_id,
                  e.livemode,
                  (((e.raw_payload -> 'data'::text) -> 'object'::text) ->> 'payment_intent'::text)
                 FROM public.stripe_connect_events e
                WHERE ((e.processing_status <> ALL (ARRAY['processed'::text, 'ignored'::text])) AND ((e.event_type ~~ 'charge.refund%'::text) OR (e.event_type ~~ 'refund.%'::text) OR (e.event_type ~~ 'charge.dispute.%'::text))))), false)) AND (NOT (EXISTS ( SELECT 1
                FROM (public.mission_control_task_links l
                  JOIN public.mission_control_tasks mt ON (((mt.id = l.task_id) AND (mt.tenant_id = l.tenant_id))))
               WHERE ((l.tenant_id = g.tenant_id) AND (l.record_type = 'donation'::text) AND (l.record_id = (g.donation_id)::text) AND (mt.issue_type = 'payment_event_deferred'::text) AND (mt.status <> ALL (ARRAY['resolved'::text, 'closed'::text, 'completed'::text])))))) AND ((g.amount)::numeric = ( SELECT sum(a.amount) AS sum
                FROM public.staged_gift_allocations a
               WHERE ((a.tenant_id = g.tenant_id) AND (a.staged_gift_id = g.id)))))
         ) q
   ORDER BY q.tried, q.turn, q.created_at, q.id
  LIMIT auto_post_due_work.p_limit;
END;

ALTER FUNCTION public.auto_post_due_work(integer, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.auto_post_due_work(integer, uuid[])
  FROM PUBLIC, anon, authenticated, tenant_guard;
GRANT EXECUTE ON FUNCTION public.auto_post_due_work(integer, uuid[]) TO service_role;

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
     q.id,
     q.tenant_id,
     NULL::text AS text
    FROM public.auto_post_due_work(money_due_work.p_limit, '{}'::uuid[]) WITH ORDINALITY q(id, tenant_id, due, oldest_due_seconds, turn)
   ORDER BY q.turn)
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

CREATE FUNCTION public.gift_receipt_file_claim(p_limit integer, p_max_template integer, p_claimed uuid[])
RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rows JSONB;
  v_next RECORD;
  v_row public.gift_receipt_files%ROWTYPE;
  v_ids UUID[] := '{}';
  v_due BIGINT := 0;
  v_oldest_due_seconds BIGINT;
  v_put_off INTEGER := 0;
  v_examined INTEGER := 0;
BEGIN
  IF p_limit IS NULL OR p_limit < 0 OR p_limit > 25 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_limit must be between 0 and 25'
      USING ERRCODE = '22023';
  END IF;

  IF p_max_template IS NULL OR p_max_template < 1 OR p_max_template > 2 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_max_template must be 1 or 2'
      USING ERRCODE = '22023';
  END IF;

  IF p_limit > 0 THEN
    PERFORM private.process_receipt_reissues(p_limit);

    IF COALESCE(pg_catalog.cardinality(p_claimed), 0) = 0 THEN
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
    END IF;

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
  END IF;

  FOR v_next IN
    SELECT q.id, q.version, q.due, q.oldest_due_seconds
      FROM (
        SELECT r.id,
               r.xmin AS version,
               (r.attempts = 0 AND r.next_attempt_at IS NOT NULL) AS refused,
               COALESCE(r.next_attempt_at, r.created_at) AS claimable_at,
               r.created_at,
               COALESCE(taken.files, 0)
                 + pg_catalog.row_number() OVER (
                     PARTITION BY r.tenant_id
                     ORDER BY (r.attempts = 0 AND r.next_attempt_at IS NOT NULL),
                              COALESCE(r.next_attempt_at, r.created_at),
                              r.created_at,
                              r.id
                   ) AS turn,
               pg_catalog.count(*) OVER () AS due,
               pg_catalog.floor(EXTRACT(EPOCH FROM
                 pg_catalog.statement_timestamp() - pg_catalog.min(r.created_at) OVER ()
               ))::bigint AS oldest_due_seconds
          FROM public.gift_receipt_files AS r
          JOIN public.gift_receipt_facts AS f
            ON f.tenant_id = r.tenant_id
           AND f.id = r.facts_id
          LEFT JOIN (
            SELECT c.tenant_id, pg_catalog.count(*) AS files
              FROM public.gift_receipt_files AS c
             WHERE c.id = ANY (p_claimed)
             GROUP BY c.tenant_id
          ) AS taken
            ON taken.tenant_id = r.tenant_id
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
      ) AS q
     ORDER BY q.turn, q.refused, q.claimable_at, q.created_at, q.id
  LOOP
    v_due := v_next.due;
    v_oldest_due_seconds := v_next.oldest_due_seconds;

    EXIT WHEN pg_catalog.cardinality(v_ids) >= p_limit
           OR v_examined >= p_limit + 64;

    SELECT r.*
      INTO v_row
      FROM public.gift_receipt_files AS r
     WHERE r.id = v_next.id
       AND r.xmin = v_next.version
       FOR UPDATE SKIP LOCKED;

    CONTINUE WHEN NOT FOUND;

    v_examined := v_examined + 1;

    IF private.receipt_file_admitted(v_row) THEN
      v_ids := v_ids || v_row.id;
    ELSE
      UPDATE public.gift_receipt_files AS r
         SET next_attempt_at = pg_catalog.now() + INTERVAL '30 minutes',
             updated_at = pg_catalog.now()
       WHERE r.id = v_row.id;
      v_put_off := v_put_off + 1;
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

  RETURN pg_catalog.jsonb_build_object(
    'rows', v_rows,
    'put_off', v_put_off,
    'due', v_due,
    'oldest_due_seconds', v_oldest_due_seconds
  );
END;
$$;

ALTER FUNCTION public.gift_receipt_file_claim(integer, integer, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.gift_receipt_file_claim(integer, integer, uuid[])
  FROM PUBLIC, anon, authenticated, tenant_guard;
GRANT EXECUTE ON FUNCTION public.gift_receipt_file_claim(integer, integer, uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.gift_receipt_file_claim(p_limit integer, p_max_template integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 25 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_limit must be between 1 and 25'
      USING ERRCODE = '22023';
  END IF;

  RETURN public.gift_receipt_file_claim(p_limit, p_max_template, '{}'::uuid[]);
END;
$$;

COMMIT;

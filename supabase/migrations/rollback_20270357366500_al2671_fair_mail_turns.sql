-- Rollback of 20270357366500_al2671_fair_mail_turns.sql (AL-2671 FR-33).
-- The four functions return to the text they had before it, with owner, marks
-- and grants as they were. No row changes: a mail stays due, listed or settled
-- as it was. The mail schedule goes back to one platform-wide order. It can
-- run at any time and more than once.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.due_receipt_reissues(p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  task record;
  decision text;
  admission record;
  due jsonb := '[]'::jsonb;
BEGIN
  UPDATE private.receipt_reissues q
     SET mail_disposition = 'ineligible'
   WHERE q.id IN (
     SELECT o.id
       FROM private.receipt_reissues o
      WHERE o.previous_facts_id IS NOT NULL
        AND o.successor_facts_id IS NOT NULL
        AND o.primary_delivery_id IS NULL
        AND (o.mail_disposition IS NULL OR o.mail_disposition = 'uncertain')
        AND EXISTS (
          SELECT 1
            FROM public.gift_receipt_facts s
            JOIN public.gift_receipt_facts n
              ON (n.tenant_id, n.posted_gift_id) = (s.tenant_id, s.posted_gift_id)
             AND n.facts_version > s.facts_version
           WHERE (s.tenant_id, s.id) = (o.tenant_id, o.successor_facts_id)
        )
        AND NOT EXISTS (
          SELECT 1
            FROM private.receipt_reissues w
           WHERE (w.tenant_id, w.posted_gift_id) = (o.tenant_id, o.posted_gift_id)
             AND w.previous_facts_id = o.successor_facts_id
             AND w.completed_at IS NULL
        )
      ORDER BY o.id
      LIMIT GREATEST(COALESCE(p_limit, 0), 0)
        FOR UPDATE SKIP LOCKED
   );
  FOR task IN
    SELECT q.id, q.tenant_id, q.posted_gift_id, q.successor_facts_id, q.mail_reason, g.staged_gift_id, f.donor_id
      FROM private.receipt_reissues q
      JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
      JOIN public.gift_receipt_facts f ON (f.tenant_id, f.id) = (q.tenant_id, q.successor_facts_id)
     WHERE q.previous_facts_id IS NOT NULL
       AND (q.mail_disposition IS NULL OR q.mail_disposition = 'uncertain')
       AND q.active_dispatch_id IS NULL
       AND (q.mail_disposition IS NULL OR
            private.unresolved_prior_receipt(q.tenant_id,g.staged_gift_id,q.successor_facts_id) IS NULL)
       AND EXISTS (
         SELECT 1
           FROM public.gift_receipt_files r
          WHERE (r.tenant_id, r.facts_id) = (f.tenant_id, f.id)
            AND r.status = 'ready'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM private.receipt_reissues w
          WHERE (w.tenant_id, w.posted_gift_id) = (q.tenant_id, q.posted_gift_id)
            AND w.previous_facts_id = q.successor_facts_id
            AND w.completed_at IS NULL
       )
     ORDER BY (q.mail_disposition IS NOT DISTINCT FROM 'uncertain'), q.requested_at, q.previous_facts_id, q.id
     LIMIT p_limit
     FOR UPDATE OF q SKIP LOCKED
  LOOP
    IF authz.receipt_version_obsolete(task.tenant_id, task.staged_gift_id, task.successor_facts_id::text) THEN
      IF EXISTS (
        SELECT 1
          FROM private.receipt_reissues w
         WHERE (w.tenant_id, w.posted_gift_id) = (task.tenant_id, task.posted_gift_id)
           AND w.previous_facts_id = task.successor_facts_id
           AND w.completed_at IS NULL
      ) THEN
        CONTINUE;
      END IF;
      decision := 'ineligible';
    ELSIF private.unresolved_prior_receipt(task.tenant_id,task.staged_gift_id,task.successor_facts_id) IS NOT NULL THEN
      decision := 'uncertain';
    ELSIF task.mail_reason IN ('first', 'money') THEN
      decision := NULL;
      IF task.mail_reason = 'first' THEN
        decision := private.reissue_delivery_disposition(task.tenant_id, task.staged_gift_id, task.donor_id);
        IF decision NOT IN ('staff', 'uncertain') THEN
          decision := NULL;
        END IF;
      END IF;
      IF decision IS NULL THEN
        SELECT a.* INTO admission
          FROM private.receipt_target_admission(task.tenant_id, task.successor_facts_id) a;
        IF admission.is_current IS NOT TRUE
           OR admission.file_id IS NULL
           OR admission.staged_gift_id IS DISTINCT FROM task.staged_gift_id THEN
          CONTINUE;
        END IF;
        decision := 'automatic';
      END IF;
    ELSE
      decision := private.reissue_delivery_disposition(task.tenant_id, task.staged_gift_id, task.donor_id);
    END IF;
    IF decision = 'automatic' THEN
      due := due || pg_catalog.jsonb_build_object(
        'tenant_id', task.tenant_id,
        'staged_gift_id', task.staged_gift_id,
        'facts_id', task.successor_facts_id
      );
      UPDATE private.receipt_reissues
         SET mail_disposition = NULL,
             requested_at = pg_catalog.clock_timestamp()
       WHERE id = task.id;
    ELSIF decision = 'uncertain' THEN
      UPDATE private.receipt_reissues
         SET mail_disposition = 'uncertain',
             requested_at = pg_catalog.clock_timestamp()
       WHERE id = task.id;
    ELSE
      UPDATE private.receipt_reissues
         SET mail_disposition = COALESCE(decision, 'ineligible')
       WHERE id = task.id;
    END IF;
  END LOOP;
  RETURN due;
END $function$;

CREATE OR REPLACE FUNCTION private.due_receipt_targets(p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  task record;
  admission record;
  wanted integer := GREATEST(COALESCE(p_limit, 0), 0);
  due jsonb := '[]'::jsonb;
BEGIN
  UPDATE private.receipt_reissues q
     SET mail_disposition = CASE
       WHEN EXISTS (
         SELECT 1
           FROM public.gift_receipt_facts h
          WHERE (h.tenant_id, h.posted_gift_id) = (q.tenant_id, q.posted_gift_id)
            AND h.fact_reason = 'void'
            AND NOT EXISTS (
              SELECT 1
                FROM public.gift_receipt_facts n
               WHERE (n.tenant_id, n.posted_gift_id) = (h.tenant_id, h.posted_gift_id)
                 AND n.facts_version > h.facts_version
            )
       ) THEN 'not_due'
       ELSE 'superseded'
     END
   WHERE q.id IN (
     SELECT o.id
       FROM private.receipt_reissues o
      WHERE o.previous_facts_id IS NULL
        AND o.successor_facts_id IS NOT NULL
        AND o.primary_delivery_id IS NULL
        AND (o.mail_disposition IS NULL
             OR o.mail_disposition IN ('held', 'automatic', 'uncertain', 'staff', 'review'))
        AND EXISTS (
          SELECT 1
            FROM public.gift_receipt_facts s
            JOIN public.gift_receipt_facts n
              ON (n.tenant_id, n.posted_gift_id) = (s.tenant_id, s.posted_gift_id)
             AND n.facts_version > s.facts_version
           WHERE (s.tenant_id, s.id) = (o.tenant_id, o.successor_facts_id)
        )
      ORDER BY o.id
      LIMIT wanted
        FOR UPDATE SKIP LOCKED
   );
  IF wanted = 0 THEN
    RETURN due;
  END IF;
  FOR task IN
    SELECT q.id, q.tenant_id, q.successor_facts_id, q.mail_reason
      FROM private.receipt_reissues q
     WHERE q.previous_facts_id IS NULL
       AND q.successor_facts_id IS NOT NULL
       AND q.primary_delivery_id IS NULL
       AND q.mail_disposition IS NULL AND q.active_dispatch_id IS NULL
       AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= pg_catalog.clock_timestamp())
     ORDER BY q.next_attempt_at NULLS FIRST, q.id
       FOR UPDATE OF q SKIP LOCKED
  LOOP
    SELECT a.* INTO admission
      FROM private.receipt_target_admission(task.tenant_id, task.successor_facts_id) a;
    IF admission.is_current IS TRUE
       AND admission.file_id IS NOT NULL
       AND admission.staged_gift_id IS NOT NULL
       AND private.receipt_copy_parent(task.tenant_id,admission.staged_gift_id) IS NULL
       AND private.unresolved_prior_receipt(task.tenant_id,admission.staged_gift_id,task.successor_facts_id) IS NULL THEN
      due := due || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'tenant_id', task.tenant_id,
        'staged_gift_id', admission.staged_gift_id,
        'posted_gift_id', admission.posted_gift_id,
        'donor_id', admission.donor_id,
        'mail_reason', task.mail_reason,
        'facts_id', task.successor_facts_id,
        'facts_version', admission.facts_version,
        'file_id', admission.file_id,
        'template_version', admission.template_version,
        'sha256', admission.sha256
      ));
      EXIT WHEN pg_catalog.jsonb_array_length(due) >= wanted;
    END IF;
  END LOOP;
  RETURN due;
END $function$;

CREATE OR REPLACE FUNCTION private.due_receipt_requests(p_limit integer)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  WITH due AS (
    SELECT q.id,q.tenant_id,q.active_dispatch_id,w.subject_id,w.context,
           (q.failure_count >= 3 OR w.status='dead_letter' OR w.created_at <= pg_catalog.clock_timestamp()-interval '23 hours') AS expired
      FROM private.receipt_reissues q
      JOIN public.workflow_dispatch_requests w ON (w.tenant_id,w.id)=(q.tenant_id,q.active_dispatch_id)
     WHERE q.active_dispatch_id IS NOT NULL AND q.dispatch_until <= pg_catalog.clock_timestamp()
       AND w.workflow_name='contributions/receipt-resend.requested' AND w.subject_type='staged_gift'
       AND (w.status IN ('dispatched','dead_letter') OR w.created_at <= pg_catalog.clock_timestamp()-interval '23 hours')
     ORDER BY q.dispatch_until,q.id LIMIT GREATEST(0,LEAST(p_limit,200)) FOR UPDATE OF q SKIP LOCKED
  ), reserved AS (
    UPDATE private.receipt_reissues q
       SET failure_count=LEAST(4,q.failure_count+1),
           active_dispatch_id=CASE WHEN NOT d.expired THEN d.active_dispatch_id END,
           dispatch_until=CASE WHEN NOT d.expired THEN pg_catalog.clock_timestamp()+pg_catalog.make_interval(mins=>30*(1<<q.failure_count)) END,
           dispatch_error=CASE WHEN d.expired THEN 'receipt_request_expired' END,
           failed_dispatch_id=CASE WHEN d.expired THEN d.active_dispatch_id ELSE q.failed_dispatch_id END,
           mail_disposition=CASE WHEN d.expired AND d.context->>'intent' IN ('primary','resolve')
             AND q.mail_disposition IS NULL THEN 'review' ELSE q.mail_disposition END
      FROM due d WHERE (q.tenant_id,q.id,q.active_dispatch_id)=(d.tenant_id,d.id,d.active_dispatch_id)
    RETURNING q.tenant_id,d.subject_id,q.active_dispatch_id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'tenant_id',tenant_id,'staged_gift_id',subject_id,'dispatch_id',active_dispatch_id
  )),'[]'::jsonb) FROM reserved WHERE active_dispatch_id IS NOT NULL
$function$;

CREATE OR REPLACE FUNCTION public.mail_delivery_sweep(p_limit integer, p_purpose text, p_source_kind text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_expired INTEGER;
  v_batch INTEGER;
  v_purged INTEGER := 0;
  v_rows JSONB;
BEGIN
  UPDATE public.email_send_logs AS l
     SET status = CASE WHEN l.status='pending' AND l.metadata ? 'receipt_target'
          AND l.retry_count=0 AND l.claimed_at IS NULL AND l.resend_message_id IS NULL
          THEN 'not_sent' ELSE 'unknown' END,
         error_code = CASE l.status
           WHEN 'submitting' THEN 'outcome_unknown'
           ELSE 'not_taken_up'
         END,
         error_message = NULL
   WHERE l.purpose IS NOT NULL
     AND l.status IN ('pending', 'submitting')
     AND l.requested_at <= v_now - INTERVAL '23 hours';
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  LOOP
    DELETE FROM private.mail_event_holds AS h
     WHERE h.id IN (
       SELECT o.id
         FROM private.mail_event_holds AS o
        WHERE o.received_at < v_now - INTERVAL '90 days'
        ORDER BY o.received_at, o.id
        LIMIT 500
          FOR UPDATE SKIP LOCKED
     );
    GET DIAGNOSTICS v_batch = ROW_COUNT;
    v_purged := v_purged + v_batch;
    EXIT WHEN v_batch < 500
           OR pg_catalog.clock_timestamp() - v_now > INTERVAL '3 seconds';
  END LOOP;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(w) ORDER BY w.requested_at, w.id), '[]'::JSONB)
    INTO v_rows
    FROM (
      SELECT l.id, l.tenant_id, l.purpose, l.source_kind, l.source_id,
             l.staged_gift_id, l.recipient_kind, l.recipient_id,
             l.idempotency_key AS submission_key, l.status, l.requested_at,
             l.resend_of
        FROM public.email_send_logs AS l
       WHERE l.purpose = p_purpose
         AND l.source_kind = p_source_kind
         AND (
           (l.status = 'pending' AND l.requested_at < v_now - INTERVAL '2 minutes')
           OR (l.status = 'submitting' AND l.claimed_at < v_now - INTERVAL '10 minutes')
         )
       ORDER BY l.requested_at, l.id
       LIMIT GREATEST(COALESCE(p_limit, 25), 0)
    ) AS w;

  RETURN pg_catalog.jsonb_build_object(
    'expired', v_expired, 'purged', v_purged, 'rows', v_rows,
    'reissues', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_reissues(GREATEST(0,LEAST(p_limit,200)))
       ELSE '[]'::jsonb END,
    'receipt_requests', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_requests(p_limit) ELSE '[]'::jsonb END,
    'targets', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_targets(GREATEST(0,LEAST(p_limit,200)))
       ELSE '[]'::jsonb END
  );
END;
$function$;

COMMIT;

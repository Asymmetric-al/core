-- AL-2671 / FR-33: every organization's due receipt mail gets a turn.
--
-- public.mail_delivery_sweep hands the mail schedule four lists, each at most
-- p_limit long (25 in a run): mails left unfinished (rows), receipts issued
-- again (reissues), receipts that staff asked for (receipt_requests) and new
-- receipts (targets). Each list was filled in one order for the whole
-- platform, so while one organization had more due mail than a run takes,
-- every other organization waited behind all of it.
--
-- 1. rows: each organization's due mails are numbered by age. Every
--    organization's first mail comes before any second one, and mails with the
--    same number come oldest first, as in 20270315010000 for posting and
--    receipt files.
-- 2. private.due_receipt_requests, private.due_receipt_reissues and
--    private.due_receipt_targets lock a mail before they list it, and the last
--    two look closer at it. They walk through the organizations in turn, the
--    one with the oldest due mail first. A mail that another session holds, or
--    that is left for a later run, hands its turn to the next mail of its own
--    organization. A request that has expired and a reissue that is settled
--    without a mail (for staff, not eligible, uncertain) are that
--    organization's turn, as they counted toward the limit before. Reissues
--    already marked uncertain come after every other one of any organization,
--    as before, and take turns among themselves. In one run the reissues look
--    at no more than p_limit mails of one organization and p_limit of its
--    uncertain ones, so more than that which cannot go out hold back that
--    organization's later reissues, and no other's.
-- 3. New receipts are ordered by when they are due: next_attempt_at, or
--    requested_at while nothing was tried. Before, all untried ones came in
--    the order of their random ids. One whose file is not ready is left out
--    before the closer look, which it could not pass.
--
-- Turns are counted within one run. While more than p_limit organizations have
-- due mail, a run reaches those whose first due mail is oldest, and the others
-- wait for a later run.
--
-- Which mails are due, what each list says about a mail and what a list
-- changes are as before. A row is locked, and its state checked again, only
-- when its turn comes. No caller names an organization.
--
-- The four functions keep their signature, owner, marks and grants. No table,
-- column, index, trigger, policy or row changes, and no table is locked, so
-- the release now running works with this file.
--
-- Recovery. This file can run twice: each statement replaces a function with
-- the same text. If it committed but its ledger row is missing, run it again.
-- It has committed when this read-only check is true: SELECT
-- pg_catalog.pg_get_functiondef('private.due_receipt_targets(integer)'::regprocedure)
-- LIKE '%queue uuid[]%'.
--
-- Down: rollback_20270357366500_al2671_fair_mail_turns.sql, at any time.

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
  wanted integer := GREATEST(COALESCE(p_limit, 0), 0);
  queue uuid[];
  turns integer[];
  place integer[];
  last integer[];
  sure integer;
  settled integer := 0;
  moved boolean;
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
      LIMIT wanted
        FOR UPDATE SKIP LOCKED
   );
  SELECT pg_catalog.array_agg(o.id ORDER BY o.unsure, o.oldest, o.tenant_id, o.turn),
         pg_catalog.array_agg(o.turn ORDER BY o.unsure, o.oldest, o.tenant_id, o.turn),
         pg_catalog.count(*) FILTER (WHERE o.turn = 1 AND NOT o.unsure)
    INTO queue, turns, sure
    FROM (
      SELECT q.id, q.tenant_id, u.unsure,
             pg_catalog.min(q.requested_at) OVER (PARTITION BY q.tenant_id, u.unsure) AS oldest,
             pg_catalog.row_number() OVER (
               PARTITION BY q.tenant_id, u.unsure
               ORDER BY q.requested_at, q.previous_facts_id, q.id
             ) AS turn
        FROM private.receipt_reissues q
        JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
       CROSS JOIN LATERAL (SELECT q.mail_disposition IS NOT DISTINCT FROM 'uncertain' AS unsure) u
       WHERE q.previous_facts_id IS NOT NULL
         AND (q.mail_disposition IS NULL OR q.mail_disposition = 'uncertain')
         AND q.active_dispatch_id IS NULL
         AND (q.mail_disposition IS NULL OR
              private.unresolved_prior_receipt(q.tenant_id,g.staged_gift_id,q.successor_facts_id) IS NULL)
         AND EXISTS (
           SELECT 1
             FROM public.gift_receipt_files r
            WHERE (r.tenant_id, r.facts_id) = (q.tenant_id, q.successor_facts_id)
              AND r.status = 'ready'
         )
         AND NOT EXISTS (
           SELECT 1
             FROM private.receipt_reissues w
            WHERE (w.tenant_id, w.posted_gift_id) = (q.tenant_id, q.posted_gift_id)
              AND w.previous_facts_id = q.successor_facts_id
              AND w.completed_at IS NULL
         )
    ) o
   WHERE o.turn <= wanted;
  IF queue IS NULL THEN
    RETURN due;
  END IF;
  place := ARRAY(
    SELECT t.at::integer - 1
      FROM pg_catalog.unnest(turns) WITH ORDINALITY AS t(turn, at)
     WHERE t.turn = 1
     ORDER BY t.at
  );
  last := place[2:] || pg_catalog.cardinality(queue);
  <<rounds>>
  LOOP
    moved := false;
    FOR org IN 1..pg_catalog.cardinality(place) LOOP
      EXIT WHEN org = sure + 1 AND moved;
      <<organization>>
      WHILE place[org] < last[org] LOOP
        place[org] := place[org] + 1;
        SELECT q.id, q.tenant_id, q.posted_gift_id, q.successor_facts_id, q.mail_reason, g.staged_gift_id, f.donor_id
          INTO task
          FROM private.receipt_reissues q
          JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
          JOIN public.gift_receipt_facts f ON (f.tenant_id, f.id) = (q.tenant_id, q.successor_facts_id)
         WHERE q.id = queue[place[org]]
           AND (q.mail_disposition IS NULL OR q.mail_disposition = 'uncertain')
           AND q.active_dispatch_id IS NULL
           FOR UPDATE OF q SKIP LOCKED;
        CONTINUE organization WHEN NOT FOUND;
        IF authz.receipt_version_obsolete(task.tenant_id, task.staged_gift_id, task.successor_facts_id::text) THEN
          CONTINUE organization WHEN EXISTS (
            SELECT 1
              FROM private.receipt_reissues w
             WHERE (w.tenant_id, w.posted_gift_id) = (task.tenant_id, task.posted_gift_id)
               AND w.previous_facts_id = task.successor_facts_id
               AND w.completed_at IS NULL
          );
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
            CONTINUE organization WHEN admission.is_current IS NOT TRUE
              OR admission.file_id IS NULL
              OR admission.staged_gift_id IS DISTINCT FROM task.staged_gift_id;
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
        moved := true;
        settled := settled + 1;
        EXIT rounds WHEN settled >= wanted;
        EXIT organization;
      END LOOP;
    END LOOP;
    EXIT rounds WHEN NOT moved;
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
  queue uuid[];
  turns integer[];
  place integer[];
  last integer[];
  moved boolean;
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
  SELECT pg_catalog.array_agg(o.id ORDER BY o.oldest, o.tenant_id, o.turn),
         pg_catalog.array_agg(o.turn ORDER BY o.oldest, o.tenant_id, o.turn)
    INTO queue, turns
    FROM (
      SELECT q.id, q.tenant_id,
             pg_catalog.min(COALESCE(q.next_attempt_at, q.requested_at)) OVER (PARTITION BY q.tenant_id) AS oldest,
             pg_catalog.row_number() OVER (
               PARTITION BY q.tenant_id
               ORDER BY COALESCE(q.next_attempt_at, q.requested_at), q.id
             ) AS turn
        FROM private.receipt_reissues q
       WHERE q.previous_facts_id IS NULL
         AND q.successor_facts_id IS NOT NULL
         AND q.primary_delivery_id IS NULL
         AND q.mail_disposition IS NULL AND q.active_dispatch_id IS NULL
         AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= pg_catalog.clock_timestamp())
         AND EXISTS (
           SELECT 1
             FROM public.gift_receipt_files r
            WHERE (r.tenant_id, r.facts_id) = (q.tenant_id, q.successor_facts_id)
              AND r.status = 'ready'
         )
    ) o;
  IF queue IS NULL THEN
    RETURN due;
  END IF;
  place := ARRAY(
    SELECT t.at::integer - 1
      FROM pg_catalog.unnest(turns) WITH ORDINALITY AS t(turn, at)
     WHERE t.turn = 1
     ORDER BY t.at
  );
  last := place[2:] || pg_catalog.cardinality(queue);
  <<rounds>>
  LOOP
    moved := false;
    FOR org IN 1..pg_catalog.cardinality(place) LOOP
      <<organization>>
      WHILE place[org] < last[org] LOOP
        place[org] := place[org] + 1;
        SELECT q.id, q.tenant_id, q.successor_facts_id, q.mail_reason
          INTO task
          FROM private.receipt_reissues q
         WHERE q.id = queue[place[org]]
           AND q.primary_delivery_id IS NULL
           AND q.mail_disposition IS NULL AND q.active_dispatch_id IS NULL
           AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= pg_catalog.clock_timestamp())
           FOR UPDATE SKIP LOCKED;
        CONTINUE organization WHEN NOT FOUND;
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
          moved := true;
          EXIT rounds WHEN pg_catalog.jsonb_array_length(due) >= wanted;
          EXIT organization;
        END IF;
      END LOOP;
    END LOOP;
    EXIT rounds WHEN NOT moved;
  END LOOP;
  RETURN due;
END $function$;

CREATE OR REPLACE FUNCTION private.due_receipt_requests(p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  task record;
  wanted integer := GREATEST(0, LEAST(p_limit, 200));
  queue uuid[];
  turns integer[];
  place integer[];
  last integer[];
  settled integer := 0;
  moved boolean;
  due jsonb := '[]'::jsonb;
BEGIN
  IF wanted = 0 THEN
    RETURN due;
  END IF;
  SELECT pg_catalog.array_agg(o.id ORDER BY o.oldest, o.tenant_id, o.turn),
         pg_catalog.array_agg(o.turn ORDER BY o.oldest, o.tenant_id, o.turn)
    INTO queue, turns
    FROM (
      SELECT q.id, q.tenant_id,
             pg_catalog.min(q.dispatch_until) OVER (PARTITION BY q.tenant_id) AS oldest,
             pg_catalog.row_number() OVER (
               PARTITION BY q.tenant_id
               ORDER BY q.dispatch_until, q.id
             ) AS turn
        FROM private.receipt_reissues q
        JOIN public.workflow_dispatch_requests w ON (w.tenant_id, w.id) = (q.tenant_id, q.active_dispatch_id)
       WHERE q.dispatch_until <= pg_catalog.clock_timestamp()
         AND w.workflow_name = 'contributions/receipt-resend.requested'
         AND w.subject_type = 'staged_gift'
         AND (w.status IN ('dispatched', 'dead_letter')
              OR w.created_at <= pg_catalog.clock_timestamp() - interval '23 hours')
    ) o;
  IF queue IS NULL THEN
    RETURN due;
  END IF;
  place := ARRAY(
    SELECT t.at::integer - 1
      FROM pg_catalog.unnest(turns) WITH ORDINALITY AS t(turn, at)
     WHERE t.turn = 1
     ORDER BY t.at
  );
  last := place[2:] || pg_catalog.cardinality(queue);
  <<rounds>>
  LOOP
    moved := false;
    FOR org IN 1..pg_catalog.cardinality(place) LOOP
      <<organization>>
      WHILE place[org] < last[org] LOOP
        place[org] := place[org] + 1;
        SELECT q.id, q.tenant_id, q.active_dispatch_id, w.subject_id, w.context,
               (q.failure_count >= 3 OR w.status = 'dead_letter'
                OR w.created_at <= pg_catalog.clock_timestamp() - interval '23 hours') AS expired
          INTO task
          FROM private.receipt_reissues q
          JOIN public.workflow_dispatch_requests w ON (w.tenant_id, w.id) = (q.tenant_id, q.active_dispatch_id)
         WHERE q.id = queue[place[org]]
           AND q.dispatch_until <= pg_catalog.clock_timestamp()
           AND w.workflow_name = 'contributions/receipt-resend.requested'
           AND w.subject_type = 'staged_gift'
           AND (w.status IN ('dispatched', 'dead_letter')
                OR w.created_at <= pg_catalog.clock_timestamp() - interval '23 hours')
           FOR UPDATE OF q SKIP LOCKED;
        CONTINUE organization WHEN NOT FOUND;
        IF task.expired THEN
          UPDATE private.receipt_reissues q
             SET failure_count = LEAST(4, q.failure_count + 1),
                 active_dispatch_id = NULL,
                 dispatch_until = NULL,
                 dispatch_error = 'receipt_request_expired',
                 failed_dispatch_id = task.active_dispatch_id,
                 mail_disposition = CASE
                   WHEN task.context ->> 'intent' IN ('primary', 'resolve') AND q.mail_disposition IS NULL THEN 'review'
                   ELSE q.mail_disposition
                 END
           WHERE q.id = task.id;
        ELSE
          UPDATE private.receipt_reissues q
             SET failure_count = LEAST(4, q.failure_count + 1),
                 dispatch_until = pg_catalog.clock_timestamp() + pg_catalog.make_interval(mins => 30 * (1 << q.failure_count)),
                 dispatch_error = NULL
           WHERE q.id = task.id;
          due := due || pg_catalog.jsonb_build_object(
            'tenant_id', task.tenant_id,
            'staged_gift_id', task.subject_id,
            'dispatch_id', task.active_dispatch_id
          );
        END IF;
        moved := true;
        settled := settled + 1;
        EXIT rounds WHEN settled >= wanted;
        EXIT organization;
      END LOOP;
    END LOOP;
    EXIT rounds WHEN NOT moved;
  END LOOP;
  RETURN due;
END $function$;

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

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(w) - 'turn' ORDER BY w.turn, w.requested_at, w.id), '[]'::JSONB)
    INTO v_rows
    FROM (
      SELECT l.id, l.tenant_id, l.purpose, l.source_kind, l.source_id,
             l.staged_gift_id, l.recipient_kind, l.recipient_id,
             l.idempotency_key AS submission_key, l.status, l.requested_at,
             l.resend_of,
             pg_catalog.row_number() OVER (PARTITION BY l.tenant_id ORDER BY l.requested_at, l.id) AS turn
        FROM public.email_send_logs AS l
       WHERE l.purpose = p_purpose
         AND l.source_kind = p_source_kind
         AND (
           (l.status = 'pending' AND l.requested_at < v_now - INTERVAL '2 minutes')
           OR (l.status = 'submitting' AND l.claimed_at < v_now - INTERVAL '10 minutes')
         )
       ORDER BY turn, l.requested_at, l.id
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

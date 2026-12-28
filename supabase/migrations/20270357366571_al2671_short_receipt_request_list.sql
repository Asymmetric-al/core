-- AL-2671 / FR-33: the list of receipts that staff asked for stays short.
--
-- The mail schedule now works until its time is up and asks
-- public.mail_delivery_sweep for up to 100 mails of each kind instead of 25.
-- Being listed changes nothing on an unfinished mail or a new receipt that the
-- run then does not reach. For a request it does: the sweep already
-- counts one of its three tries and puts it off by 30, 60 or 120 minutes. With
-- a list of 100, a slow provider would let requests expire that nobody tried.
--
-- So the function lists at most 25 requests at a time, as many as the schedule
-- asked for until now. Expirations count as turns too. The private list now
-- reports the expirations separately so the schedule can keep going when a
-- whole page expired. The public sweep keeps the four lists intact and adds
-- the count. Only its return block changes, preserving frozen mail expiry.
--
-- A sweep already running still expects an array from due_receipt_requests.
-- Leave that function alone. Only the new sweep calls receipt_request_page.
-- If a rollback removes the page function mid-sweep, use the original list
-- with the same cap. No table, column, index, trigger, policy or row changes.
--
-- Recovery. This file can run twice. Both changes commit together.
-- If it committed but its ledger row is missing, run it again. It has committed
-- when this read-only check is true: SELECT
-- pg_catalog.pg_get_functiondef('public.mail_delivery_sweep(integer,text,text)'::regprocedure)
-- LIKE '%private.receipt_request_page(p_limit)%'.
--
-- Down: rollback_20270357366571_al2671_short_receipt_request_list.sql, after
-- the release that asks for 100 is taken back.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.receipt_request_page(p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  task record;
  -- Being listed is one of a request's three tries, so no more than a run surely reaches.
  wanted integer := GREATEST(0, LEAST(p_limit, 25));
  queue uuid[];
  turns integer[];
  place integer[];
  last integer[];
  settled integer := 0;
  moved boolean;
  due jsonb := '[]'::jsonb;
BEGIN
  IF wanted = 0 THEN
    RETURN pg_catalog.jsonb_build_object('receipt_requests', due, 'expired_receipt_requests', 0);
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
    RETURN pg_catalog.jsonb_build_object('receipt_requests', due, 'expired_receipt_requests', 0);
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
  RETURN pg_catalog.jsonb_build_object(
    'receipt_requests', due,
    'expired_receipt_requests', settled - pg_catalog.jsonb_array_length(due)
  );
END $function$;

ALTER FUNCTION private.receipt_request_page(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_request_page(integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_sweep(integer,text,text)'::regprocedure);
  before_text constant text := $old$  RETURN pg_catalog.jsonb_build_object(
    'expired', v_expired, 'purged', v_purged, 'rows', v_rows,
    'reissues', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_reissues(GREATEST(0,LEAST(p_limit,200)))
       ELSE '[]'::jsonb END,
    'receipt_requests', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_requests(p_limit) ELSE '[]'::jsonb END,
    'targets', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_targets(GREATEST(0,LEAST(p_limit,200)))
       ELSE '[]'::jsonb END
  );$old$;
  after_text constant text := $new$  DECLARE
    reissues jsonb := '[]'::jsonb;
    requests jsonb := '{"receipt_requests":[],"expired_receipt_requests":0}'::jsonb;
    targets jsonb := '[]'::jsonb;
  BEGIN
    IF p_purpose = 'receipt' AND p_source_kind = 'staged_gift' THEN
      reissues := private.due_receipt_reissues(GREATEST(0, LEAST(p_limit, 200)));
      BEGIN
        requests := private.receipt_request_page(p_limit);
      EXCEPTION WHEN undefined_function THEN
        IF pg_catalog.to_regprocedure('private.receipt_request_page(integer)') IS NOT NULL THEN
          RAISE;
        END IF;
        requests := pg_catalog.jsonb_build_object(
          'receipt_requests', private.due_receipt_requests(LEAST(p_limit, 25)),
          'expired_receipt_requests', 0
        );
      END;
      targets := private.due_receipt_targets(GREATEST(0, LEAST(p_limit, 200)));
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'expired', v_expired, 'purged', v_purged, 'rows', v_rows,
      'reissues', reissues, 'targets', targets
    ) || requests;
  END;$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(source, before_text)) = 2
     AND pg_catalog.strpos(source, after_text) = 0 THEN
    EXECUTE pg_catalog.replace(source, before_text, after_text);
  ELSIF pg_catalog.cardinality(pg_catalog.string_to_array(source, after_text)) <> 2
     OR pg_catalog.strpos(source, before_text) <> 0 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_sweep(integer, text, text)';
  END IF;
END $edit$;

COMMIT;

-- Rollback of 20270357366571_al2671_short_receipt_request_list.sql (AL-2671 FR-33).
-- The function returns to the text of 20270357366500, with owner, marks and
-- grants as they were. No row changes. Take back the release that asks for 100
-- mails first: with it, a run could list 100 requests and count a try for those
-- it does not reach. It can run more than once.

BEGIN;
SET LOCAL lock_timeout = '5s';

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

COMMIT;

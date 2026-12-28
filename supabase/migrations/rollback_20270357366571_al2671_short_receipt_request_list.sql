-- Rollback of 20270357366571_al2671_short_receipt_request_list.sql (AL-2671 FR-33).
-- Restore the original sweep before removing its private page function. The
-- original request list stays available. Take back the release that asks for 100
-- mails first: with it, a run could list 100 requests and count a try for those
-- it does not reach. It can run more than once.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_sweep(integer,text,text)'::regprocedure);
  before_text constant text := $old$  DECLARE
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
  END;$old$;
  after_text constant text := $new$  RETURN pg_catalog.jsonb_build_object(
    'expired', v_expired, 'purged', v_purged, 'rows', v_rows,
    'reissues', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_reissues(GREATEST(0,LEAST(p_limit,200)))
       ELSE '[]'::jsonb END,
    'receipt_requests', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_requests(p_limit) ELSE '[]'::jsonb END,
    'targets', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_targets(GREATEST(0,LEAST(p_limit,200)))
       ELSE '[]'::jsonb END
  );$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(source, before_text)) = 2
     AND pg_catalog.strpos(source, after_text) = 0 THEN
    EXECUTE pg_catalog.replace(source, before_text, after_text);
  ELSIF pg_catalog.cardinality(pg_catalog.string_to_array(source, after_text)) <> 2
     OR pg_catalog.strpos(source, before_text) <> 0 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_sweep(integer, text, text)';
  END IF;
END $edit$;

DROP FUNCTION IF EXISTS private.receipt_request_page(integer);

COMMIT;

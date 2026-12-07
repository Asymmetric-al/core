-- AL-2681 WP8b P6a. Apply before deploying the receipt workers.
-- Function edits use the catalog definition, retaining volatility, parallel safety,
-- security mode, search path, ownership and existing grants.
-- ACCESS EXCLUSIVE on gift_receipt_files for the retry timestamp. All locks
-- are bounded by the file's five-second lock timeout.
-- Down (execute only after draining the new workers):
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)'::regprocedure);
--   before_text constant text := $old$  IF p_outcome = 'preflight_failed' THEN
--     IF v_own AND v_row.purpose = 'receipt' AND v_row.retry_count = 0 AND v_row.resend_message_id IS NULL THEN
--       UPDATE public.email_send_logs SET status='pending', claimed_at=NULL
--        WHERE id=v_row.id RETURNING * INTO v_row;
--     END IF;
--     RETURN pg_catalog.jsonb_build_object('id',v_row.id,'status',v_row.status,'current_claim',v_current_claim);
--   END IF;
-- 
--   IF p_outcome = 'sent' THEN$old$;
--   after_text constant text := $new$  IF p_outcome = 'sent' THEN$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;
-- 
-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)'::regprocedure);
--   before_text constant text := $old$p_outcome NOT IN ('sent', 'failed', 'uncertain', 'unknown', 'preflight_failed')$old$;
--   after_text constant text := $new$p_outcome NOT IN ('sent', 'failed', 'uncertain', 'unknown')$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;
-- 
-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure);
--   before_text constant text := $old$SELECT 1 FROM public.contribution_adjustments AS a
--      WHERE a.tenant_id = p_tenant_id AND a.donation_id = v_donation AND a.status = 'applied'
--        AND a.receipt_decision IN ('replace_first','follow_up') AND a.receipt_action IN ('email','pdf')$old$;
--   after_text constant text := $new$SELECT 1 FROM (
--       SELECT a.receipt_decision,a.receipt_action FROM public.contribution_adjustments AS a
--        WHERE a.tenant_id=p_tenant_id AND a.donation_id=v_donation AND a.status='applied'
--        ORDER BY a.created_at DESC,a.id DESC LIMIT 1
--     ) AS latest WHERE latest.receipt_decision IN ('replace_first','follow_up') AND latest.receipt_action IN ('email','pdf')$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;
-- 
-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_fail(uuid,uuid,text)'::regprocedure);
--   before_text constant text := $old$pending_reason = v_reason,
--          next_attempt_at = CASE WHEN v_reason='awaiting_render'
--            THEN pg_catalog.clock_timestamp() + interval '30 minutes' END,$old$;
--   after_text constant text := $new$pending_reason = v_reason,$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_fail(uuid,uuid,text)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;
-- 
-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_claim(integer)'::regprocedure);
--   before_text constant text := $old$WHERE r.status <> 'ready'
--        AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= pg_catalog.clock_timestamp())
--        AND ($old$;
--   after_text constant text := $new$WHERE r.status <> 'ready'
--        AND ($new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_claim(integer)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;
-- 
-- ALTER TABLE public.gift_receipt_files DROP COLUMN next_attempt_at;
-- COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.gift_receipt_files ADD COLUMN next_attempt_at timestamptz;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_claim(integer)'::regprocedure);
  before_text constant text := $old$WHERE r.status <> 'ready'
       AND ($old$;
  after_text constant text := $new$WHERE r.status <> 'ready'
       AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= pg_catalog.clock_timestamp())
       AND ($new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_claim(integer)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_fail(uuid,uuid,text)'::regprocedure);
  before_text constant text := $old$pending_reason = v_reason,$old$;
  after_text constant text := $new$pending_reason = v_reason,
         next_attempt_at = CASE WHEN v_reason='awaiting_render'
           THEN pg_catalog.clock_timestamp() + interval '30 minutes' END,$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_fail(uuid,uuid,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure);
  before_text constant text := $old$SELECT 1 FROM (
      SELECT a.receipt_decision,a.receipt_action FROM public.contribution_adjustments AS a
       WHERE a.tenant_id=p_tenant_id AND a.donation_id=v_donation AND a.status='applied'
       ORDER BY a.created_at DESC,a.id DESC LIMIT 1
    ) AS latest WHERE latest.receipt_decision IN ('replace_first','follow_up') AND latest.receipt_action IN ('email','pdf')$old$;
  after_text constant text := $new$SELECT 1 FROM public.contribution_adjustments AS a
     WHERE a.tenant_id = p_tenant_id AND a.donation_id = v_donation AND a.status = 'applied'
       AND a.receipt_decision IN ('replace_first','follow_up') AND a.receipt_action IN ('email','pdf')$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)'::regprocedure);
  before_text constant text := $old$p_outcome NOT IN ('sent', 'failed', 'uncertain', 'unknown')$old$;
  after_text constant text := $new$p_outcome NOT IN ('sent', 'failed', 'uncertain', 'unknown', 'preflight_failed')$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)'::regprocedure);
  before_text constant text := $old$  IF p_outcome = 'sent' THEN$old$;
  after_text constant text := $new$  IF p_outcome = 'preflight_failed' THEN
    IF v_own AND v_row.purpose = 'receipt' AND v_row.retry_count = 0 AND v_row.resend_message_id IS NULL THEN
      UPDATE public.email_send_logs SET status='pending', claimed_at=NULL
       WHERE id=v_row.id RETURNING * INTO v_row;
    END IF;
    RETURN pg_catalog.jsonb_build_object('id',v_row.id,'status',v_row.status,'current_claim',v_current_claim);
  END IF;

  IF p_outcome = 'sent' THEN$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
COMMIT;

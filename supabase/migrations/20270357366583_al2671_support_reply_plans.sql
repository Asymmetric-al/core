-- AL-2671. Store the result of reading the provider's reply headers with the
-- body. A missing result keeps the existing review behavior for older mail.
-- Down: use the matching rollback after stopping writers of qualified statuses.
-- Recovery. A second run stops at the duplicate column and commits nothing.
-- If the ledger entry is missing, this read-only check proves the
-- whole transaction committed. Follow docs/ops/release-job.md before retrying.
-- Check begins
-- SELECT EXISTS (SELECT FROM pg_catalog.pg_attribute
--   WHERE attrelid = 'public.email_inbound_messages'::regclass
--     AND attname = 'reply_kind' AND NOT attisdropped) AS committed;
-- Check ends
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.email_inbound_messages ADD COLUMN reply_kind TEXT;

DO $patch$
DECLARE
  target regprocedure := 'private.withdraw_sealed_mail(uuid,uuid)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  part record;
BEGIN
  FOR part IN
    SELECT * FROM (VALUES
      ($old$         parsed_text = NULL,$old$,
       $new$         reply_kind = NULL,
         parsed_text = NULL,$new$)
    ) AS changes(original, replacement)
  LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, part.original)) <> 2 THEN
      RAISE EXCEPTION 'Expected one matching section in %', target;
    END IF;
    body := pg_catalog.replace(body, part.original, part.replacement);
  END LOOP;
  EXECUTE body;
END;
$patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target regprocedure := 'tenant_guard.inbound_email_record_body(uuid,uuid,text,integer,text,text,text,text,text[],text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  part record;
BEGIN
  FOR part IN
    SELECT * FROM (VALUES
      ($old$  v_count INTEGER;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);$old$,
       $new$  v_count INTEGER;
  v_kind TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF p_status ~ '^(human|automatic|delivery_report):(available|attempt_failed)$' THEN
    v_kind := pg_catalog.split_part(p_status, ':', 1);
    p_status := pg_catalog.split_part(p_status, ':', 2);
  END IF;$new$),
      ($old$           parsed_html = p_parsed_html,$old$,
       $new$           reply_kind = CASE
             WHEN 'delivery_report' IN (v_kind, m.reply_kind) THEN 'delivery_report'
             WHEN 'human' IN (v_kind, m.reply_kind) THEN 'human'
             WHEN 'automatic' IN (v_kind, m.reply_kind) THEN 'automatic'
             ELSE COALESCE(v_kind, m.reply_kind)
           END,
           parsed_html = p_parsed_html,$new$),
      ($old$           in_reply_to_header = COALESCE(p_in_reply_to_header, m.in_reply_to_header),$old$,
       $new$           reply_kind = CASE
             WHEN 'delivery_report' IN (v_kind, m.reply_kind) THEN 'delivery_report'
             WHEN 'human' IN (v_kind, m.reply_kind) THEN 'human'
             WHEN 'automatic' IN (v_kind, m.reply_kind) THEN 'automatic'
             ELSE COALESCE(v_kind, m.reply_kind)
           END,
           in_reply_to_header = COALESCE(p_in_reply_to_header, m.in_reply_to_header),$new$)
    ) AS changes(original, replacement)
  LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, part.original)) <> 2 THEN
      RAISE EXCEPTION 'Expected one matching section in %', target;
    END IF;
    body := pg_catalog.replace(body, part.original, part.replacement);
  END LOOP;
  EXECUTE body;
END;
$patch$;

DO $patch$
DECLARE
  target regprocedure := 'tenant_guard.inbound_email_route_to_support_hub(uuid,uuid,text,text,text,text[],text[],text[],text,text,text,text[],text,text,timestamptz)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  part record;
BEGIN
  FOR part IN
    SELECT * FROM (VALUES
      ($old$  v_existing_conv_id TEXT;$old$,
       $new$  v_kind TEXT;
  v_existing_conv_id TEXT;$new$),
      ($old$  PERFORM 1
    FROM public.email_inbound_messages AS m$old$,
       $new$  SELECT m.reply_kind INTO v_kind
    FROM public.email_inbound_messages AS m$new$),
      ($old$      v_received, 'inbound', 0,$old$,
       $new$      CASE WHEN v_kind IN ('automatic', 'delivery_report') THEN NULL ELSE v_received END,
      CASE WHEN v_kind IN ('automatic', 'delivery_report') THEN 'outbound' ELSE 'inbound' END, 0,$new$),
      ($old$  UPDATE public.support_conversations AS c
     SET message_count = c.message_count + 1,
         unread_count = c.unread_count + 1,
         last_message_at = v_received,
         last_customer_message_at = v_received,
         last_message_direction = 'inbound',
         status = 'open',
         snoozed_until = NULL,
         resolved_at = NULL,
         updated_at = pg_catalog.now()
   WHERE c.tenant_id = p_tenant_id
     AND c.id = v_conv.id;$old$,
       $new$  IF v_found AND v_kind = 'automatic' THEN
    UPDATE public.support_conversations AS c
       SET message_count = c.message_count + 1,
           unread_count = c.unread_count + 1,
           last_message_at = v_received,
           updated_at = pg_catalog.now()
     WHERE c.tenant_id = p_tenant_id
       AND c.id = v_conv.id;
  ELSE
    UPDATE public.support_conversations AS c
       SET message_count = c.message_count + 1,
           unread_count = c.unread_count + 1,
           last_message_at = v_received,
           last_customer_message_at = CASE WHEN v_kind IN ('automatic', 'delivery_report')
             THEN c.last_customer_message_at ELSE v_received END,
           last_message_direction = CASE WHEN v_kind IN ('automatic', 'delivery_report')
             THEN c.last_message_direction ELSE 'inbound' END,
           status = 'open',
           snoozed_until = NULL,
           resolved_at = NULL,
           updated_at = pg_catalog.now()
     WHERE c.tenant_id = p_tenant_id
       AND c.id = v_conv.id;
  END IF;$new$)
    ) AS changes(original, replacement)
  LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, part.original)) <> 2 THEN
      RAISE EXCEPTION 'Expected one matching section in %', target;
    END IF;
    body := pg_catalog.replace(body, part.original, part.replacement);
  END LOOP;
  EXECUTE body;
END;
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;

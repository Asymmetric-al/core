-- Rollback of 20270357366574_al2899_support_handover.sql.
-- Refuses while a receiving carer, a handed over conversation, held mail
-- or withdrawn mail is on record. Ordinary routing cannot preserve a hold.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.sealed_care_receivers, private.sealed_care_intakes, public.email_inbound_messages
  IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF pg_catalog.row_security_active('public.email_inbound_messages'::regclass)
     OR EXISTS (SELECT 1 FROM public.email_inbound_messages WHERE thread_review_required OR withdrawn_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Held or withdrawn mail cannot be returned to ordinary routing'
      USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM private.sealed_care_receivers)
     OR EXISTS (SELECT 1 FROM private.sealed_care_intakes) THEN
    RAISE EXCEPTION 'Handed over conversations or receiving carers exist: this migration cannot be rolled back'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.transfer_support_conversation(TEXT);
DROP FUNCTION public.support_conversation_was_transferred(TEXT);
DROP FUNCTION public.sealed_care_receiving();
DROP FUNCTION public.set_sealed_care_receiver(UUID, BOOLEAN);
DROP FUNCTION public.sealed_care_intakes(BOOLEAN, TIMESTAMPTZ, UUID);
DROP FUNCTION public.sealed_care_case_intakes(UUID);
DROP FUNCTION public.sealed_care_intake(UUID, INTEGER);
DROP FUNCTION public.set_sealed_care_intake_closed(UUID, BOOLEAN);
DROP FUNCTION public.start_sealed_care_case_from_intake(UUID, UUID, UUID, TEXT);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $human_retries$
DECLARE
  target REGPROCEDURE;
  definition TEXT;
  previous TEXT := 'AND m.id = p_inbound_email_id AND NOT m.thread_review_required';
  replacement TEXT := 'AND m.id = p_inbound_email_id';
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'tenant_guard.support_request_inbound_retry(uuid,uuid,text)'::REGPROCEDURE,
    'tenant_guard.support_retry_inbound_routing(uuid,uuid,uuid)'::REGPROCEDURE
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, previous)) <> 2 THEN
      RAISE EXCEPTION 'AL-2899: unexpected inbound retry definition for %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, previous, replacement);
  END LOOP;
END;
$human_retries$;

DO $save_route$
DECLARE
  definition TEXT := pg_catalog.pg_get_functiondef(
    'tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure);
  primary_before TEXT := $primary$  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, TRUE);

  PERFORM 1
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_inbound_email_id
     AND NOT m.thread_review_required;$primary$;
  primary_after TEXT := $primary$  PERFORM 1
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_inbound_email_id;$primary$;
  siblings_before TEXT := $siblings$       AND rev.inbound_email_id <> p_inbound_email_id
       AND NOT m.thread_review_required$siblings$;
  siblings_after TEXT := $siblings$       AND rev.inbound_email_id <> p_inbound_email_id$siblings$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, primary_before)) <> 2
     OR pg_catalog.cardinality(pg_catalog.string_to_array(definition, siblings_before)) <> 2 THEN
    RAISE EXCEPTION 'AL-2899: unexpected Support route save definition';
  END IF;
  EXECUTE pg_catalog.replace(
    pg_catalog.replace(definition, primary_before, primary_after),
    siblings_before, siblings_after
  );
END;
$save_route$;

DO $retry$
DECLARE
  definition TEXT := pg_catalog.pg_get_functiondef(
    'tenant_guard.support_retry_bulk_move(uuid,uuid,boolean)'::regprocedure);
  previous TEXT := $before$  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, FALSE);

  SELECT b.*
    INTO v_batch
    FROM public.support_bulk_move_operations AS b$before$;
  replacement TEXT := $after$  SELECT b.*
    INTO v_batch
    FROM public.support_bulk_move_operations AS b$after$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, previous)) <> 2 THEN
    RAISE EXCEPTION 'AL-2899: unexpected Support bulk retry definition';
  END IF;
  EXECUTE pg_catalog.replace(definition, previous, replacement);
END;
$retry$;

DROP FUNCTION tenant_guard.start_sealed_care_case_from_intake(UUID, UUID, UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.set_sealed_care_intake_closed(UUID, UUID, BOOLEAN);
DROP FUNCTION tenant_guard.sealed_care_intake(UUID, UUID, INTEGER);
DROP FUNCTION tenant_guard.sealed_care_case_intakes(UUID, UUID);
DROP FUNCTION tenant_guard.sealed_care_intakes(UUID, BOOLEAN, TIMESTAMPTZ, UUID);
DROP FUNCTION tenant_guard.set_sealed_care_receiver(UUID, UUID, BOOLEAN);
DROP FUNCTION tenant_guard.sealed_care_receiving(UUID);
DROP FUNCTION tenant_guard.support_conversation_was_transferred(UUID, TEXT);
DROP FUNCTION tenant_guard.transfer_support_conversation(UUID, TEXT);

CREATE OR REPLACE FUNCTION tenant_guard.set_sealed_care_case_closed(
  p_tenant_id UUID,
  p_case_id UUID,
  p_closed BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_standing TEXT;
  v_closed BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  IF p_closed IS NULL THEN
    RAISE EXCEPTION 'Say whether the case is closed or reopened' USING ERRCODE = '22023';
  END IF;

  v_standing := tenant_guard.lock_sealed_care_case(v_ctx.tenant_id, p_case_id, v_ctx.actor_id);
  IF v_standing <> 'lead' THEN
    RAISE EXCEPTION 'Only a lead of this case can do this'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_LEAD_ONLY';
  END IF;

  IF p_closed AND tenant_guard.sealed_care_awaits_review(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) THEN
    RAISE EXCEPTION 'Your emergency access to this case waits for its review'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_REVIEW_FIRST';
  END IF;

  SELECT c.closed_at IS NOT NULL INTO v_closed
    FROM private.sealed_care_cases AS c
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_case_id;
  IF v_closed = p_closed THEN
    RETURN pg_catalog.jsonb_build_object('changed', false);
  END IF;

  UPDATE private.sealed_care_cases AS c
     SET closed_at = CASE WHEN p_closed THEN pg_catalog.clock_timestamp() END
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_case_id;

  INSERT INTO private.sealed_care_log (tenant_id, case_id, actor_user_id, action)
  VALUES (
    v_ctx.tenant_id, p_case_id, v_ctx.actor_id,
    CASE WHEN p_closed THEN 'case_closed' ELSE 'case_reopened' END
  );

  RETURN pg_catalog.jsonb_build_object('changed', true);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.sealed_care_case_log(
  p_tenant_id UUID,
  p_case_id UUID,
  p_before TIMESTAMPTZ,
  p_before_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_items JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) IS DISTINCT FROM 'lead' THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', page.id,
             'action', page.action,
             'actor_name', private.profile_display_name(page.actor_user_id),
             'person_name', CASE
               WHEN page.person_user_id IS NOT NULL
               THEN private.profile_display_name(page.person_user_id)
             END,
             'care_role', page.care_role,
             'logged_at', page.logged_at
           ) ORDER BY page.logged_at DESC, page.id DESC
         ), '[]'::JSONB)
    INTO v_items
    FROM (
      SELECT l.id, l.action, l.actor_user_id, l.person_user_id, l.care_role, l.logged_at
        FROM private.sealed_care_log AS l
       WHERE l.tenant_id = v_ctx.tenant_id
         AND l.case_id = p_case_id
         AND (p_before IS NULL OR p_before_id IS NULL OR (l.logged_at, l.id) < (p_before, p_before_id))
       ORDER BY l.logged_at DESC, l.id DESC
       LIMIT 51
    ) AS page;

  RETURN pg_catalog.jsonb_build_object(
    'items', CASE WHEN pg_catalog.jsonb_array_length(v_items) > 50 THEN v_items - 50 ELSE v_items END,
    'has_more', pg_catalog.jsonb_array_length(v_items) > 50
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.inbound_email_record_body(p_tenant_id uuid, p_inbound_email_id uuid, p_status text, p_attempts integer, p_parsed_text text, p_parsed_html text, p_message_id_header text, p_in_reply_to_header text, p_references_headers text[], p_error text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_status = 'available' THEN
    UPDATE public.email_inbound_messages AS m
       SET parsed_text = p_parsed_text,
           parsed_html = p_parsed_html,
           message_id_header = p_message_id_header,
           in_reply_to_header = p_in_reply_to_header,
           references_headers = COALESCE(p_references_headers, m.references_headers),
           body_retrieval_status = 'available',
           body_retrieval_attempts = COALESCE(p_attempts, m.body_retrieval_attempts),
           body_retrieved_at = pg_catalog.now(),
           body_retrieval_error = NULL
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id;
  ELSIF p_status = 'attempt_failed' THEN
    UPDATE public.email_inbound_messages AS m
       SET body_retrieval_attempts = COALESCE(p_attempts, m.body_retrieval_attempts),
           body_retrieval_error = p_error
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id;
  ELSIF p_status = 'failed' AND p_attempts IS NULL THEN
    UPDATE public.email_inbound_messages AS m
       SET body_retrieval_status = 'failed'
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id
       AND m.body_retrieval_status IN ('pending', 'processing');
  ELSIF p_status = 'failed' THEN
    UPDATE public.email_inbound_messages AS m
       SET body_retrieval_status = 'failed',
           body_retrieval_attempts = p_attempts,
           body_retrieval_error = p_error
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id;
  ELSE
    RAISE EXCEPTION 'Invalid body retrieval status.' USING ERRCODE = '22023';
  END IF;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN pg_catalog.jsonb_build_object('status', p_status, 'updated', v_count > 0);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.inbound_email_record_attachments(p_tenant_id uuid, p_inbound_email_id uuid, p_status text, p_attempts integer, p_count integer, p_error text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_count INTEGER;
  v_status TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  -- Non-retry workers opt out of consuming a concurrent staff claim. Plain
  -- statuses remain valid for the matching retry worker and older callers.
  v_status := pg_catalog.regexp_replace(p_status, '^unless_retrying:', '');

  IF v_status IN ('available', 'none') THEN
    UPDATE public.email_inbound_messages AS m
       SET attachment_count = GREATEST(0, COALESCE(p_count, 0)),
           attachment_retrieval_status = v_status,
           attachment_retrieval_attempts = p_attempts,
           attachments_retrieved_at = pg_catalog.now(),
           attachment_retrieval_error = NULL
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id
       AND m.attachment_retrieval_attempts::BIGINT + 1 = p_attempts
       AND (p_status = v_status OR m.attachment_retrieval_status <> 'retrying');
  ELSIF v_status = 'failed' THEN
    UPDATE public.email_inbound_messages AS m
       SET attachment_retrieval_status = 'failed',
           attachment_retrieval_attempts = p_attempts,
           attachment_retrieval_error = p_error
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id
       AND m.attachment_retrieval_attempts::BIGINT + 1 = p_attempts
       AND (p_status = v_status OR m.attachment_retrieval_status <> 'retrying');
  ELSE
    RAISE EXCEPTION 'Invalid attachment retrieval status.' USING ERRCODE = '22023';
  END IF;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN pg_catalog.jsonb_build_object('status', v_status, 'updated', v_count > 0);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.inbound_email_ensure_routing_review(p_tenant_id uuid, p_inbound_email_id uuid, p_reason text, p_candidate_inbox_ids text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_created BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_reason IS NULL OR p_reason NOT IN ('no_route', 'ambiguous') THEN
    RAISE EXCEPTION 'Invalid routing review reason.' USING ERRCODE = '22023';
  END IF;

  v_created := TRUE;
  BEGIN
    INSERT INTO public.support_inbound_routing_reviews (
      tenant_id, inbound_email_id, status, reason, candidate_inbox_ids
    )
    VALUES (
      p_tenant_id, p_inbound_email_id, 'pending', p_reason, COALESCE(p_candidate_inbox_ids, '{}'::TEXT[])
    );
  EXCEPTION WHEN unique_violation THEN
    v_created := FALSE;
  END;

  RETURN pg_catalog.jsonb_build_object('created', v_created);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.inbound_email_route_to_support_hub(p_tenant_id uuid, p_inbound_email_id uuid, p_inbox_id text, p_from_address text, p_from_name text, p_to_addresses text[], p_cc_addresses text[], p_bcc_addresses text[], p_subject text, p_message_id_header text, p_in_reply_to_header text, p_references_headers text[], p_body_text text, p_body_html text, p_received_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_status TEXT;
  v_inbox_exists BOOLEAN;
  v_existing_conv_id TEXT;
  v_existing_msg_id TEXT;
  v_header_candidates TEXT[];
  v_conv public.support_conversations%ROWTYPE;
  v_found BOOLEAN;
  v_created BOOLEAN;
  v_norm_subject TEXT;
  v_received TIMESTAMPTZ;
  v_conv_id TEXT;
  v_msg_id TEXT;
  v_subject TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT EXISTS(
    SELECT 1 FROM public.support_inboxes AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.id = p_inbox_id
  ) INTO v_inbox_exists;
  IF NOT v_inbox_exists THEN
    RAISE EXCEPTION 'Unknown support inbox: %', p_inbox_id USING ERRCODE = 'P0002';
  END IF;

  v_tenant_status := private.share_lock_tenant(p_tenant_id);
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'tenant_inactive',
      'conversation_id', NULL,
      'message_id', NULL,
      'created', FALSE
    );
  END IF;

  PERFORM 1
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_inbound_email_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;

  SELECT m.conversation_id, m.id
    INTO v_existing_conv_id, v_existing_msg_id
    FROM public.support_messages AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.inbound_email_id = p_inbound_email_id
   ORDER BY m.created_at ASC, m.id ASC
   LIMIT 1;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'routed',
      'conversation_id', v_existing_conv_id,
      'message_id', v_existing_msg_id,
      'created', FALSE
    );
  END IF;

  v_found := FALSE;
  v_header_candidates := ARRAY(
    SELECT candidate
      FROM pg_catalog.unnest(
        CASE WHEN p_in_reply_to_header IS NOT NULL AND pg_catalog.btrim(p_in_reply_to_header) <> ''
             THEN ARRAY[p_in_reply_to_header] || COALESCE(p_references_headers, '{}'::TEXT[])
             ELSE COALESCE(p_references_headers, '{}'::TEXT[])
        END
      ) AS candidate
     WHERE candidate IS NOT NULL AND pg_catalog.btrim(candidate) <> ''
  );

  IF pg_catalog.cardinality(v_header_candidates) > 0 THEN
    SELECT c.*
      INTO v_conv
      FROM public.support_messages AS m
      JOIN public.support_conversations AS c
        ON c.tenant_id = m.tenant_id AND c.id = m.conversation_id
     WHERE m.tenant_id = p_tenant_id
       AND (m.email_headers->>'messageId') = ANY (v_header_candidates)
     LIMIT 1;
    v_found := FOUND;
  END IF;

  IF NOT v_found THEN
    v_norm_subject := pg_catalog.lower(
      pg_catalog.btrim(
        pg_catalog.regexp_replace(COALESCE(p_subject, ''), '^\s*(re|fw|fwd):\s*', '', 'i')
      )
    );
    SELECT c.*
      INTO v_conv
      FROM public.support_conversations AS c
     WHERE c.tenant_id = p_tenant_id
       AND pg_catalog.lower(c.external_contact_email) = pg_catalog.lower(p_from_address)
       AND c.status <> 'resolved'
       AND pg_catalog.lower(
             pg_catalog.btrim(
               pg_catalog.regexp_replace(COALESCE(c.subject, ''), '^\s*(re|fw|fwd):\s*', '', 'i')
             )
           ) = v_norm_subject
     ORDER BY c.updated_at DESC
     LIMIT 1;
    v_found := FOUND;
  END IF;

  v_tenant_status := private.share_lock_tenant(p_tenant_id);
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'tenant_inactive',
      'conversation_id', NULL,
      'message_id', NULL,
      'created', FALSE
    );
  END IF;

  v_received := COALESCE(p_received_at, pg_catalog.now());
  v_created := NOT v_found;

  IF NOT v_found THEN
    v_conv_id := 'conv-' || pg_catalog.gen_random_uuid()::TEXT;
    v_subject := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_subject, '')), ''), '(no subject)');
    INSERT INTO public.support_conversations (
      tenant_id, id, inbox_id, subject, status, priority, channel,
      external_contact_email, external_contact_name, contact_ref,
      unread_count, message_count, first_message_at, last_message_at,
      last_customer_message_at, last_message_direction, board_order,
      created_at, updated_at
    )
    VALUES (
      p_tenant_id, v_conv_id, p_inbox_id, v_subject, 'open', 'normal', 'email',
      p_from_address, p_from_name, NULL,
      0, 0, v_received, v_received,
      v_received, 'inbound', 0,
      v_received, v_received
    )
    RETURNING * INTO v_conv;

    v_tenant_status := private.share_lock_tenant(p_tenant_id);
    IF v_tenant_status IS DISTINCT FROM 'active' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'tenant_inactive',
        'conversation_id', v_conv.id,
        'message_id', NULL,
        'created', TRUE
      );
    END IF;
  END IF;

  v_msg_id := 'msg-inbound-' || pg_catalog.gen_random_uuid()::TEXT;
  INSERT INTO public.support_messages (
    tenant_id, id, conversation_id, type, direction, is_private, delivery_state,
    author, body, email_headers, outbound_send_log_id, inbound_email_id, posted_at
  )
  VALUES (
    p_tenant_id,
    v_msg_id,
    v_conv.id,
    'email',
    'inbound',
    FALSE,
    'delivered',
    pg_catalog.jsonb_build_object(
      'id', 'donor:' || pg_catalog.lower(p_from_address),
      'role', 'donor',
      'name', COALESCE(p_from_name, p_from_address),
      'email', p_from_address,
      'avatarUrl', NULL
    ),
    pg_catalog.jsonb_build_object(
      'json', NULL,
      'html', COALESCE(p_body_html, '<p>' || COALESCE(p_body_text, '') || '</p>'),
      'text', COALESCE(p_body_text, '')
    ),
    pg_catalog.jsonb_build_object(
      'messageId', p_message_id_header,
      'inReplyTo', p_in_reply_to_header,
      'references', COALESCE(pg_catalog.to_jsonb(p_references_headers), '[]'::jsonb),
      'subject', p_subject,
      'from', p_from_address,
      'to', COALESCE(pg_catalog.to_jsonb(p_to_addresses), '[]'::jsonb),
      'cc', COALESCE(pg_catalog.to_jsonb(p_cc_addresses), '[]'::jsonb),
      'bcc', COALESCE(pg_catalog.to_jsonb(p_bcc_addresses), '[]'::jsonb)
    ),
    NULL,
    p_inbound_email_id,
    v_received
  );

  UPDATE public.support_conversations AS c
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
     AND c.id = v_conv.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'routed',
    'conversation_id', v_conv.id,
    'message_id', v_msg_id,
    'created', v_created
  );
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION tenant_guard.seal_later_reply(UUID, UUID, TEXT, UUID);
DROP FUNCTION tenant_guard.collect_waiting_replies(UUID, UUID, BOOLEAN);
DROP FUNCTION tenant_guard.hold_support_thread(UUID, UUID, TEXT[], BOOLEAN);
DROP FUNCTION tenant_guard.seal_received_mail(UUID, UUID, UUID, BOOLEAN);
DROP FUNCTION tenant_guard.sealed_care_intake_of_mail(UUID, TEXT[], TEXT);
DROP FUNCTION tenant_guard.mail_reply_ids(TEXT[]);
DROP FUNCTION tenant_guard.mail_thread_key(TEXT, TEXT);
DROP FUNCTION tenant_guard.lock_sealed_care_intake(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.sealed_care_intake_standing(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.sealed_care_live_receivers(UUID);
DROP FUNCTION tenant_guard.holds_care_access(UUID, UUID);

DROP FUNCTION tenant_guard.lock_support_handover(UUID, BOOLEAN);
DROP FUNCTION private.record_withdrawn_mail_files(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT);
DROP FUNCTION private.withdraw_support_conversation(UUID, UUID);
DROP FUNCTION private.withdraw_sealed_mail(UUID, UUID);
DROP FUNCTION private.inbound_email_is_withdrawn(UUID, UUID);

-- Undo only the changes to the Mission Control workflow reader.
DO $patch$
DECLARE
  definition TEXT := pg_catalog.pg_get_functiondef('public.admin_workflow_run_summaries()'::regprocedure);
  change RECORD;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ($before$         AND r.subject_type NOT IN ('import_sweep', 'import_legal_hold')
         AND NOT EXISTS (
           SELECT 1 FROM public.email_inbound_messages AS held
            WHERE r.subject_type = 'email_inbound_message'
              AND held.tenant_id = r.tenant_id
              AND held.thread_review_required
              AND held.id = CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid')
                                 THEN r.subject_id::UUID END
         )$before$,
     $after$         AND r.subject_type NOT IN ('import_sweep', 'import_legal_hold')$after$),
    ($before$             WHEN inbound.routing_outcome = 'failed' THEN 'failed'
             WHEN inbound.routing_outcome = 'unconfirmed' THEN 'processing'
             WHEN inbound.routing_outcome = 'completed' THEN 'completed'
             WHEN r.invitation_key IS NOT NULL OR r.receipt_facts_id IS NOT NULL$before$,
     $after$             WHEN r.invitation_key IS NOT NULL OR r.receipt_facts_id IS NOT NULL$after$),
    ($before$             WHEN invitation.status IN ('sent', 'delivered') THEN NULL
             WHEN inbound.routing_outcome = 'failed' THEN 'inbound_routing_failed'
             WHEN inbound.routing_outcome = 'unconfirmed' THEN 'inbound_routing_unconfirmed'
             WHEN inbound.routing_outcome = 'completed' THEN NULL$before$,
     $after$             WHEN invitation.status IN ('sent', 'delivered') THEN NULL$after$),
    ($before$               i.support_message_id,
               CASE WHEN i.withdrawn_at IS NOT NULL AND r.status <> 'dead_letter'
                          AND r.product_area = 'email' AND r.workflow_name = 'email/inbound-email.process.requested'
                          AND mail.outcome IS DISTINCT FROM 'attachments_failed'
                    THEN (
                      SELECT m.routing_outcomes ->> r.id::TEXT
                        FROM private.sealed_care_intake_messages AS m
                       WHERE m.tenant_id = i.tenant_id AND m.inbound_email_id = i.id
                    )
               END AS routing_outcome,
               i.body_retrieval_status,$before$,
     $after$               i.support_message_id,
               i.body_retrieval_status,$after$)
  ) AS changes(before_text, after_text) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, change.before_text)) <> 2 THEN
      RAISE EXCEPTION 'AL-2899: unexpected workflow summary definition';
    END IF;
    definition := pg_catalog.replace(definition, change.before_text, change.after_text);
  END LOOP;
  EXECUTE definition;
END;
$patch$;

DROP POLICY withdrawn_mail_is_closed ON public.email_inbound_messages;
DROP POLICY hold_uncertain_history ON public.support_audit_log;
DROP POLICY hold_uncertain_reviews ON public.support_inbound_routing_reviews;
ALTER TABLE public.support_inbound_routing_reviews DROP COLUMN awaiting_thread;
DROP POLICY hold_uncertain_mail ON public.email_inbound_messages;
ALTER TABLE public.email_inbound_messages
  DROP COLUMN thread_review_required,
  DROP COLUMN withdrawn_at;

DROP INDEX private.sealed_care_log_intake_opened_once_a_day_key;
ALTER TABLE private.sealed_care_log
  DROP CONSTRAINT sealed_care_log_intake_same_tenant_fk,
  DROP CONSTRAINT sealed_care_log_opened_check,
  ADD CONSTRAINT sealed_care_log_opened_check
    CHECK ((action = 'case_opened') = (opened_on IS NOT NULL)),
  DROP CONSTRAINT sealed_care_log_subject_check,
  ADD CONSTRAINT sealed_care_log_subject_check
    CHECK (case_id IS NOT NULL OR emergency_id IS NOT NULL),
  DROP CONSTRAINT sealed_care_log_action_check,
  ADD CONSTRAINT sealed_care_log_action_check CHECK (action IN (
    'case_started', 'case_closed', 'case_reopened',
    'participant_added', 'participant_removed', 'participant_changed',
    'entry_added', 'case_opened', 'case_opened_in_emergency',
    'emergency_started', 'emergency_ended', 'case_taken_over',
    'emergency_reviewed'
  )),
  DROP COLUMN intake_id;

DROP TABLE private.sealed_care_intake_messages;
DROP TABLE private.sealed_care_intakes;
DROP TABLE private.sealed_care_receivers;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');

-- AL-3339 ISM-35. Record reply stores a local timeline entry. As with
-- an internal note, only activity advances. No delivery took place.
-- Keep the queued value for older readers, and preserve the original
-- caller checks, locking, author, attachments, audit, owner and grants.
-- No historical timestamps or reminders are inferred from old messages.
-- Down: replace this function with the definition in 20270135010000,
-- using the same transaction and role change. Leave recorded rows intact.
-- EXPAND-EXCEPTION: Only the temporary transaction-local CREATE grant on tenant_guard is removed. issue=AL-3339

BEGIN;
SET LOCAL lock_timeout = '5s';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.support_send_reply(
  p_tenant_id UUID,
  p_conversation_id TEXT,
  p_mode TEXT,
  p_body_json JSONB,
  p_body_html TEXT,
  p_body_text TEXT,
  p_attachments JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_agent public.support_agents%ROWTYPE;
  v_conv public.support_conversations%ROWTYPE;
  v_msg public.support_messages%ROWTYPE;
  v_msg_id TEXT;
  v_now TIMESTAMPTZ;
  v_is_draft BOOLEAN;
  v_author JSONB;
  v_att JSONB;
  v_att_id TEXT;
  v_att_row public.support_message_attachments%ROWTYPE;
  v_attachments JSONB;
  v_actor_profile UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  IF p_mode IS NULL OR p_mode NOT IN ('send', 'draft') THEN
    RAISE EXCEPTION 'Invalid reply mode.' USING ERRCODE = '22023';
  END IF;

  SELECT a.*
    INTO v_agent
    FROM public.support_agents AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.user_id = v_ctx.actor_id
     AND a.is_active IS TRUE
   ORDER BY a.id ASC
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_active_agent_required' USING ERRCODE = '42501';
  END IF;

  SELECT c.*
    INTO v_conv
    FROM public.support_conversations AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = p_conversation_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown conversation: %', p_conversation_id USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.now();
  v_is_draft := (p_mode = 'draft');
  v_msg_id := 'msg-reply-' || pg_catalog.gen_random_uuid()::TEXT;
  v_author := pg_catalog.jsonb_build_object(
    'id', v_agent.id,
    'role', 'agent',
    'name', v_agent.name,
    'email', v_agent.email,
    'avatarUrl', v_agent.avatar_url
  );

  INSERT INTO public.support_messages (
    tenant_id, id, conversation_id, type, direction, is_private, delivery_state,
    author, body, email_headers, outbound_send_log_id, inbound_email_id, posted_at
  )
  VALUES (
    v_ctx.tenant_id,
    v_msg_id,
    v_conv.id,
    'email',
    'outbound',
    FALSE,
    CASE WHEN v_is_draft THEN 'draft' ELSE 'queued' END,
    v_author,
    pg_catalog.jsonb_build_object(
      'json', p_body_json,
      'html', COALESCE(p_body_html, ''),
      'text', COALESCE(p_body_text, '')
    ),
    pg_catalog.jsonb_build_object(
      'messageId', '<support-reply-' || pg_catalog.gen_random_uuid()::TEXT || '@support.asymmetric.al>',
      'inReplyTo', NULL,
      'references', '[]'::jsonb,
      'subject', 'Re: ' || v_conv.subject,
      'from', v_agent.email,
      'to', pg_catalog.jsonb_build_array(v_conv.external_contact_email),
      'cc', '[]'::jsonb,
      'bcc', '[]'::jsonb
    ),
    NULL,
    NULL,
    v_now
  )
  RETURNING * INTO v_msg;

  v_attachments := '[]'::jsonb;
  IF p_attachments IS NOT NULL AND pg_catalog.jsonb_typeof(p_attachments) = 'array' THEN
    FOR v_att IN SELECT value FROM pg_catalog.jsonb_array_elements(p_attachments) LOOP
      v_att_id := 'att-' || pg_catalog.gen_random_uuid()::TEXT;
      INSERT INTO public.support_message_attachments (
        tenant_id, id, message_id, filename, content_type, size_bytes, url
      )
      VALUES (
        v_ctx.tenant_id,
        v_att_id,
        v_msg_id,
        COALESCE(v_att->>'filename', 'attachment'),
        COALESCE(v_att->>'contentType', 'application/octet-stream'),
        GREATEST(0, COALESCE((v_att->>'sizeBytes')::INTEGER, 0)),
        v_att->>'url'
      )
      RETURNING * INTO v_att_row;
      v_attachments := v_attachments || pg_catalog.jsonb_build_array(pg_catalog.to_jsonb(v_att_row));
    END LOOP;
  END IF;

  IF NOT v_is_draft THEN
    UPDATE public.support_conversations AS c
       SET message_count = c.message_count + 1,
           last_message_at = v_now,
           updated_at = v_now
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.id = v_conv.id;
  END IF;

  v_actor_profile := private.caller_profile_id();
  INSERT INTO public.support_audit_log (
    tenant_id, conversation_id, actor_profile_id, actor_agent_id, verb, body, metadata
  )
  VALUES (
    v_ctx.tenant_id,
    v_conv.id,
    v_actor_profile,
    v_agent.id,
    CASE WHEN v_is_draft THEN 'reply_draft_saved' ELSE 'reply_recorded' END,
    CASE WHEN v_is_draft THEN 'Saved reply draft.' ELSE 'Recorded reply in Support Hub.' END,
    pg_catalog.jsonb_build_object(
      'messageId', v_msg.id,
      'mode', p_mode,
      'deliveryState', v_msg.delivery_state,
      'attachmentCount', pg_catalog.jsonb_array_length(v_attachments)
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'message', pg_catalog.to_jsonb(v_msg),
    'attachments', v_attachments
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;

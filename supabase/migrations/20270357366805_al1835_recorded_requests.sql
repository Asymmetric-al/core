-- AL-1835. A Support inbox without an email address, and a request that somebody made by phone or in
-- person (REQ26-D26-R01, R08, R09, R10, R24).
-- Until now an inbox needed an address and every conversation was an email. Staff who took a call had
-- nowhere to put it, and nobody could add an inbox without access to the database.
--
-- Adds:
-- 1. public.support_conversations: request_callback, request_received_at and request_received_on.
--    They hold what the person said about how to reach them, and when the request was made: the exact
--    time, only the day, or neither. created_at stays the time Core recorded it.
-- 2. create_support_inbox, tenant administrators: an inbox with a name and the people who cover it. It
--    has no address, so it can receive and send no email.
-- 3. record_support_request, active Support agents: one conversation, open and assigned to nobody,
--    with the account of the request as its first internal note, and its history line, in one
--    transaction. It writes no email, no time of a message, no reply target and no person in the CRM.
--    The conversation has the ID of the request, so a request that arrives again gives the same
--    conversation, and one with other details changes nothing. The inbox needs somebody who covers it.
--    The note names the agent the way private.support_staff does.
-- 4. private.recorded_request_has_no_mail() and private.keep_request_without_mail(), with a trigger
--    each: no email can be stored in such a conversation, and an internal note in it does not count
--    as a message.
-- 5. private.support_route_needs_address(), with a trigger: no saved route for incoming email leads to
--    an inbox without an address.
--
-- Changes: the three address columns of public.support_inboxes may be empty together. In
-- public.support_conversations the address of the other person and the times and the direction of the
-- messages may be empty, for a recorded request only. private.sealed_care_intakes.sender_email may be
-- empty, and tenant_guard.sealed_care_intake answers how the request was made, so that a request handed
-- to Member Care still says how to reach the person. public.support_inboxes gets INSERT for
-- tenant_guard, on the three columns that 2 writes, with a policy for the organization entered.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on public.support_inboxes, public.support_conversations and
-- private.sealed_care_intakes, SHARE ROW EXCLUSIVE on public.support_messages and
-- public.support_inbound_routes. Nothing is scanned: 20270357366806 validates the new checks. Each
-- wait is at most five seconds.
--
-- The running release can't read an inbox without an address or a conversation without an email. It
-- creates neither, and the new pages create none while SUPPORT_REQUESTS_ENABLED is off. Turn it on
-- once no older release is running.
--
-- Recovery. This file runs in one transaction. A second run fails at ADD COLUMN (42701) and
-- changes nothing. The check is true only once this file has committed. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT EXISTS (
--   SELECT FROM pg_catalog.pg_attribute
--    WHERE attrelid = 'public.support_conversations'::regclass AND attname = 'request_received_on'
--      AND NOT attisdropped) AS committed;
-- Check ends
-- Version: 20270357366805.
--
-- Grants: docs/security/function-execute-grants/al-1835-recorded-requests.md.
-- Down: rollback_20270357366805_al1835_recorded_requests.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.support_inboxes
  ALTER COLUMN inbound_address DROP NOT NULL,
  ALTER COLUMN from_address DROP NOT NULL,
  ALTER COLUMN from_name DROP NOT NULL,
  ADD CONSTRAINT support_inboxes_addresses_together_chk CHECK (
    pg_catalog.num_nulls(inbound_address, from_address, from_name) = 0
    OR pg_catalog.num_nonnulls(inbound_address, from_address, from_name, reply_to_address) = 0) NOT VALID;

ALTER TABLE public.support_conversations
  ADD COLUMN request_callback text,
  ADD COLUMN request_received_at timestamptz,
  ADD COLUMN request_received_on date,
  ALTER COLUMN external_contact_email DROP NOT NULL,
  ALTER COLUMN first_message_at DROP NOT NULL,
  ALTER COLUMN last_message_at DROP NOT NULL,
  ALTER COLUMN last_message_direction DROP NOT NULL,
  DROP CONSTRAINT support_conversations_channel_chk,
  ADD CONSTRAINT support_conversations_channel_chk
    CHECK (channel IN ('email', 'phone', 'in_person')) NOT VALID,
  ADD CONSTRAINT support_conversations_origin_chk CHECK (
    CASE WHEN channel = 'email' THEN
      pg_catalog.num_nulls(external_contact_email, first_message_at, last_message_at, last_message_direction) = 0
      AND pg_catalog.num_nonnulls(request_callback, request_received_at, request_received_on) = 0
    ELSE
      message_count = 0 AND unread_count = 0
      AND pg_catalog.num_nonnulls(
        external_contact_email, first_message_at, last_message_at, last_customer_message_at,
        last_message_direction, first_responded_at, first_response_due_at, next_response_due_at) = 0
      AND pg_catalog.num_nonnulls(request_received_at, request_received_on) <= 1
      AND (request_callback IS NULL OR pg_catalog.length(request_callback) BETWEEN 1 AND 200)
    END) NOT VALID;
COMMENT ON COLUMN public.support_conversations.request_callback IS
  'AL-1835: how to reach the person, as they said it to staff. Nobody checked it, and Core never writes to it.';
COMMENT ON COLUMN public.support_conversations.request_received_at IS
  'AL-1835: when the request was made, as staff reported it. created_at is when Core recorded it.';
COMMENT ON COLUMN public.support_conversations.request_received_on IS
  'AL-1835: the day the request was made, when staff know no time.';

GRANT INSERT (tenant_id, id, name) ON public.support_inboxes TO tenant_guard;
CREATE POLICY tenant_guard_isolation_insert ON public.support_inboxes FOR INSERT TO tenant_guard
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE FUNCTION private.keep_request_without_mail()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  NEW.message_count := 0;
  NEW.last_message_at := NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.keep_request_without_mail() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER keep_request_without_mail
  BEFORE UPDATE OF message_count, last_message_at ON public.support_conversations
  FOR EACH ROW WHEN (NEW.channel <> 'email')
  EXECUTE FUNCTION private.keep_request_without_mail();

CREATE FUNCTION private.recorded_request_has_no_mail()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT FROM public.support_conversations AS c
       WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.conversation_id AND c.channel <> 'email') THEN
    RAISE EXCEPTION 'support_request_has_no_email' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.recorded_request_has_no_mail() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER recorded_request_has_no_mail
  BEFORE INSERT ON public.support_messages
  FOR EACH ROW WHEN (NEW.type = 'email')
  EXECUTE FUNCTION private.recorded_request_has_no_mail();

CREATE FUNCTION private.support_route_needs_address()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT FROM public.support_inboxes AS i
       WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.inbox_id AND i.inbound_address IS NULL) THEN
    RAISE EXCEPTION 'support_inbox_has_no_address' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.support_route_needs_address() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER support_route_needs_address
  BEFORE INSERT OR UPDATE OF inbox_id ON public.support_inbound_routes
  FOR EACH ROW EXECUTE FUNCTION private.support_route_needs_address();

ALTER TABLE private.sealed_care_intakes ALTER COLUMN sender_email DROP NOT NULL;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.sealed_care_intake(uuid, uuid, integer)'::regprocedure);
  before_text constant text := $old$           'sender_email', i.sender_email,
$old$;
  after_text constant text := $new$           'sender_email', i.sender_email,
           'request', CASE WHEN i.support_record #>> '{conversation,channel}' <> 'email' THEN
             pg_catalog.jsonb_build_object(
               'channel', i.support_record #> '{conversation,channel}',
               'callback', i.support_record #> '{conversation,request_callback}',
               'received_at', i.support_record #> '{conversation,request_received_at}',
               'received_on', i.support_record #> '{conversation,request_received_on}',
               'recorded_at', i.support_record #> '{conversation,created_at}')
           END,
$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.sealed_care_intake(uuid, uuid, integer)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

CREATE FUNCTION tenant_guard.create_support_inbox(
  p_tenant_id uuid,
  p_request_id uuid,
  p_name text,
  p_user_ids uuid[]
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_admin boolean;
  v_id text;
  v_name text;
  v_people uuid[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  v_id := 'inbox-' || p_request_id::text;
  v_name := pg_catalog.btrim(p_name);
  IF p_request_id IS NULL OR v_name IS NULL OR pg_catalog.length(v_name) NOT BETWEEN 1 AND 80
     OR p_user_ids IS NULL OR pg_catalog.array_position(p_user_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_user_ids) > 200 THEN
    RAISE EXCEPTION 'support_inbox_invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM private.hold_support_people(v_ctx.tenant_id, v_ctx.assignment_id, p_user_ids);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');
  SELECT m.is_tenant_admin INTO v_admin FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id AND m.id = v_ctx.assignment_id;
  IF v_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'support_settings_need_tenant_administrator' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('support_settings:' || v_ctx.tenant_id::text, 0));

  v_people := ARRAY(SELECT DISTINCT u FROM pg_catalog.unnest(p_user_ids) AS u ORDER BY u);
  IF EXISTS (SELECT FROM public.support_inboxes AS i
       WHERE i.tenant_id = v_ctx.tenant_id AND i.id = v_id) THEN
    RETURN private.support_cover(v_ctx.tenant_id, true) || pg_catalog.jsonb_build_object('outcome', 'saved');
  ELSIF pg_catalog.cardinality(v_people) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'empty');
  ELSIF EXISTS (SELECT FROM public.support_inboxes AS i
       WHERE i.tenant_id = v_ctx.tenant_id AND pg_catalog.lower(i.name) = pg_catalog.lower(v_name)) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'name_taken');
  ELSIF NOT v_people <@ ARRAY(
    SELECT s.user_id FROM private.support_staff(v_ctx.tenant_id, NULL) AS s WHERE s.is_agent) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unavailable');
  END IF;

  INSERT INTO public.support_inboxes (tenant_id, id, name) VALUES (v_ctx.tenant_id, v_id, v_name);
  INSERT INTO private.support_inbox_cover (tenant_id, inbox_id, user_id)
  SELECT v_ctx.tenant_id, v_id, u FROM pg_catalog.unnest(v_people) AS u;
  INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, verb, body, metadata)
  VALUES (v_ctx.tenant_id, p_request_id, private.caller_profile_id(), 'inbox_created',
          'The inbox ' || v_name || ' was added.',
          pg_catalog.jsonb_build_object('inboxId', v_id, 'after', v_people));
  RETURN private.support_cover(v_ctx.tenant_id, true) || pg_catalog.jsonb_build_object('outcome', 'saved');
END;
$$;
COMMENT ON FUNCTION tenant_guard.create_support_inbox(uuid, uuid, text, uuid[]) IS
  'Human command (AL-1835): a tenant administrator adds a Support inbox with a name and the people who cover it. It has no email address.';
REVOKE ALL ON FUNCTION tenant_guard.create_support_inbox(uuid, uuid, text, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_support_inbox(uuid, uuid, text, uuid[]) TO authenticated;

CREATE FUNCTION tenant_guard.record_support_request(
  p_tenant_id uuid,
  p_request_id uuid,
  p_inbox_id text,
  p_channel text,
  p_title text,
  p_details text,
  p_person_name text,
  p_callback text,
  p_received_at timestamptz,
  p_received_on date
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_agent record;
  v_author jsonb;
  v_id text;
  v_title text;
  v_details text;
  v_person text;
  v_callback text;
  v_same boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');
  -- Held to the end: nobody ends the person's work as an agent while the request is recorded.
  SELECT a.id, a.avatar_url INTO v_agent
    FROM public.support_agents AS a
   WHERE a.tenant_id = v_ctx.tenant_id AND a.user_id = v_ctx.actor_id AND a.is_active
   ORDER BY a.id LIMIT 1
     FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_active_agent_required' USING ERRCODE = '42501';
  END IF;

  v_id := 'request-' || p_request_id::text;
  v_title := pg_catalog.btrim(p_title);
  v_details := pg_catalog.btrim(p_details);
  v_person := NULLIF(pg_catalog.btrim(p_person_name), '');
  v_callback := NULLIF(pg_catalog.btrim(p_callback), '');
  IF p_request_id IS NULL OR p_channel IS NULL OR p_channel NOT IN ('phone', 'in_person')
     OR v_title IS NULL OR pg_catalog.length(v_title) NOT BETWEEN 1 AND 200
     OR v_details IS NULL OR pg_catalog.length(v_details) NOT BETWEEN 1 AND 5000
     OR pg_catalog.length(v_person) > 200 OR pg_catalog.length(v_callback) > 200
     OR pg_catalog.num_nonnulls(p_received_at, p_received_on) > 1
     OR NOT COALESCE(pg_catalog.isfinite(p_received_at), true)
     OR NOT COALESCE(pg_catalog.isfinite(p_received_on), true) THEN
    RAISE EXCEPTION 'support_request_invalid' USING ERRCODE = '22023';
  END IF;

  -- A handover to Member Care takes the conversation away. A request that arrives again must not
  -- bring it back.
  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, false);
  IF EXISTS (SELECT FROM private.sealed_care_intakes AS i
       WHERE i.tenant_id = v_ctx.tenant_id AND i.conversation_id = v_id) THEN
    RAISE EXCEPTION 'support_conversation_not_found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('support_request:' || v_ctx.tenant_id::text || ':' || p_request_id::text, 0));
  SELECT (c.channel, c.subject, c.external_contact_name, c.request_callback, c.request_received_at,
          c.request_received_on, m.body ->> 'text', g.metadata ->> 'inboxId')
         IS NOT DISTINCT FROM
         (p_channel, v_title, v_person, v_callback, p_received_at, p_received_on, v_details, p_inbox_id)
    INTO v_same
    FROM public.support_conversations AS c
    LEFT JOIN public.support_messages AS m ON m.tenant_id = c.tenant_id AND m.id = 'msg-' || c.id
    LEFT JOIN public.support_audit_log AS g ON g.tenant_id = c.tenant_id AND g.id = p_request_id
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = v_id;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE WHEN v_same THEN 'recorded' ELSE 'changed' END, 'conversationId', v_id);
  END IF;

  -- The day is still today somewhere on earth.
  IF p_received_at > pg_catalog.clock_timestamp()
     OR p_received_on > (pg_catalog.clock_timestamp() AT TIME ZONE 'Pacific/Kiritimati')::date THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'future');
  ELSIF NOT EXISTS (SELECT FROM public.support_inboxes AS i
       WHERE i.tenant_id = v_ctx.tenant_id AND i.id = p_inbox_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'inbox_gone');
  ELSIF NOT EXISTS (
    SELECT FROM private.support_inbox_cover AS c
      JOIN private.support_staff(v_ctx.tenant_id, NULL) AS s ON s.user_id = c.user_id AND s.is_agent
     WHERE c.tenant_id = v_ctx.tenant_id AND c.inbox_id = p_inbox_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'inbox_uncovered');
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'id', v_agent.id, 'role', 'agent', 'name', COALESCE(s.name, 'Name not set'), 'email', s.email,
           'avatarUrl', CASE WHEN s.email IS NOT NULL THEN v_agent.avatar_url END)
    INTO v_author
    FROM private.support_staff(v_ctx.tenant_id, v_ctx.actor_id) AS s;
  INSERT INTO public.support_conversations (
    tenant_id, id, inbox_id, subject, channel, external_contact_name, request_callback,
    request_received_at, request_received_on, first_message_at, last_message_at, last_message_direction)
  VALUES (v_ctx.tenant_id, v_id, p_inbox_id, v_title, p_channel, v_person, v_callback,
          p_received_at, p_received_on, NULL, NULL, NULL);
  INSERT INTO public.support_messages (
    tenant_id, id, conversation_id, type, direction, is_private, delivery_state, author, body, posted_at)
  VALUES (
    v_ctx.tenant_id, 'msg-' || v_id, v_id, 'note', 'outbound', true, 'delivered', v_author,
    pg_catalog.jsonb_build_object('json', NULL, 'text', v_details, 'html',
      '<p>' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(
        v_details, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), E'\n', '<br>') || '</p>'),
    pg_catalog.now());
  INSERT INTO public.support_audit_log (
    tenant_id, id, conversation_id, actor_profile_id, actor_agent_id, verb, body, metadata)
  VALUES (v_ctx.tenant_id, p_request_id, v_id, private.caller_profile_id(), v_agent.id, 'request_recorded',
          CASE p_channel WHEN 'phone' THEN 'Recorded a request made by phone.'
               ELSE 'Recorded a request made in person.' END,
          pg_catalog.jsonb_build_object('messageId', 'msg-' || v_id, 'inboxId', p_inbox_id));
  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'conversationId', v_id);
END;
$$;
COMMENT ON FUNCTION tenant_guard.record_support_request(uuid, uuid, text, text, text, text, text, text, timestamptz, date) IS
  'Human command (AL-1835): a Support agent records a request that somebody made by phone or in person. No email is written or sent.';
REVOKE ALL ON FUNCTION tenant_guard.record_support_request(uuid, uuid, text, text, text, text, text, text, timestamptz, date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_support_request(uuid, uuid, text, text, text, text, text, text, timestamptz, date)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.create_support_inbox(
  p_tenant_id uuid,
  p_request_id uuid,
  p_name text,
  p_user_ids uuid[]
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.create_support_inbox(p_tenant_id, p_request_id, p_name, p_user_ids);
$$;
REVOKE ALL ON FUNCTION public.create_support_inbox(uuid, uuid, text, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_support_inbox(uuid, uuid, text, uuid[]) TO authenticated;

CREATE FUNCTION public.record_support_request(
  p_tenant_id uuid,
  p_request_id uuid,
  p_inbox_id text,
  p_channel text,
  p_title text,
  p_details text,
  p_person_name text DEFAULT NULL,
  p_callback text DEFAULT NULL,
  p_received_at timestamptz DEFAULT NULL,
  p_received_on date DEFAULT NULL
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.record_support_request(p_tenant_id, p_request_id, p_inbox_id, p_channel, p_title,
    p_details, p_person_name, p_callback, p_received_at, p_received_on);
$$;
REVOKE ALL ON FUNCTION public.record_support_request(uuid, uuid, text, text, text, text, text, text, timestamptz, date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_support_request(uuid, uuid, text, text, text, text, text, text, timestamptz, date)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Down for 20270357366796_al1835_recorded_requests.sql and 20270357366797 (AL-1835). Run it as the
-- migrating role, after every application that records requests or adds inboxes is rolled back.
--
-- It refuses (55000) while one recorded request, one inbox without an address, or one request handed
-- to Member Care without an email address exists. Somebody asked for help there, and the older pages
-- can't show it. Turn SUPPORT_REQUESTS_ENABLED off and repair forward instead.
--
-- It drops the two commands, the three triggers with their functions, the policy and the three empty
-- columns, and puts the older rules and the older text of tenant_guard.sealed_care_intake back. The
-- lines in public.support_audit_log stay.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on public.support_inboxes, public.support_conversations,
-- public.support_messages, private.sealed_care_intakes and public.support_inbound_routes. The first,
-- second and fourth are scanned
-- for the older rules. Each wait ends after five seconds (55P03) and changes nothing: run the file
-- again.
--
-- Undo 20270357366798 first: the search of the Unassigned view reads request_callback. This file
-- refuses (55000) while that view's function is there.
--
-- 20270357366796 and 20270357366797 can run again after this file.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.support_inboxes, public.support_conversations, public.support_messages,
  private.sealed_care_intakes IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('public.unassigned_support_conversations(uuid, text, text, text[], text, timestamptz, text, integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'al1835: roll back 20270357366798 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT FROM public.support_conversations WHERE channel <> 'email')
     OR EXISTS (SELECT FROM public.support_inboxes WHERE inbound_address IS NULL)
     OR EXISTS (SELECT FROM private.sealed_care_intakes WHERE sender_email IS NULL) THEN
    RAISE EXCEPTION 'support_requests_still_exist' USING ERRCODE = '55000',
      HINT = 'Turn SUPPORT_REQUESTS_ENABLED off and repair forward instead.';
  END IF;
END;
$$;

DROP FUNCTION public.record_support_request(uuid, uuid, text, text, text, text, text, text, timestamptz, date);
DROP FUNCTION public.create_support_inbox(uuid, uuid, text, uuid[]);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.record_support_request(uuid, uuid, text, text, text, text, text, text, timestamptz, date);
DROP FUNCTION tenant_guard.create_support_inbox(uuid, uuid, text, uuid[]);

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.sealed_care_intake(uuid, uuid, integer)'::regprocedure);
  before_text constant text := $old$           'sender_email', i.sender_email,
           'request', CASE WHEN i.support_record #>> '{conversation,channel}' <> 'email' THEN
             pg_catalog.jsonb_build_object(
               'channel', i.support_record #> '{conversation,channel}',
               'callback', i.support_record #> '{conversation,request_callback}',
               'received_at', i.support_record #> '{conversation,request_received_at}',
               'received_on', i.support_record #> '{conversation,request_received_on}',
               'recorded_at', i.support_record #> '{conversation,created_at}')
           END,
$old$;
  after_text constant text := $new$           'sender_email', i.sender_email,
$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.sealed_care_intake(uuid, uuid, integer)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP TRIGGER support_route_needs_address ON public.support_inbound_routes;
DROP FUNCTION private.support_route_needs_address();
DROP TRIGGER recorded_request_has_no_mail ON public.support_messages;
DROP FUNCTION private.recorded_request_has_no_mail();
DROP TRIGGER keep_request_without_mail ON public.support_conversations;
DROP FUNCTION private.keep_request_without_mail();

DROP POLICY tenant_guard_isolation_insert ON public.support_inboxes;
REVOKE INSERT (tenant_id, id, name) ON public.support_inboxes FROM tenant_guard;

ALTER TABLE private.sealed_care_intakes ALTER COLUMN sender_email SET NOT NULL;
ALTER TABLE public.support_conversations
  DROP CONSTRAINT support_conversations_origin_chk,
  DROP CONSTRAINT support_conversations_channel_chk,
  ADD CONSTRAINT support_conversations_channel_chk CHECK (channel = 'email'),
  ALTER COLUMN last_message_direction SET NOT NULL,
  ALTER COLUMN last_message_at SET NOT NULL,
  ALTER COLUMN first_message_at SET NOT NULL,
  ALTER COLUMN external_contact_email SET NOT NULL,
  DROP COLUMN request_received_on,
  DROP COLUMN request_received_at,
  DROP COLUMN request_callback;
ALTER TABLE public.support_inboxes
  DROP CONSTRAINT support_inboxes_addresses_together_chk,
  ALTER COLUMN from_name SET NOT NULL,
  ALTER COLUMN from_address SET NOT NULL,
  ALTER COLUMN inbound_address SET NOT NULL;

NOTIFY pgrst, 'reload schema';
COMMIT;

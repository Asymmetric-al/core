-- Down for 20270357366831 (AL-1806). It refuses until the down file of 20270357366845 has run, because that one
-- reads what this one removes. It refuses too while an address is live, because nothing would route its mail or
-- send its answers any more. Ending a live address is work of its own: go forward instead. Replies by email get
-- their older checks back.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.support_address_setups IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('private.support_place_inbound_mail(uuid, uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'al1806: roll back 20270357366845 first' USING ERRCODE = '55000';
  ELSIF EXISTS (SELECT FROM private.support_address_setups WHERE state = 'active') THEN
    RAISE EXCEPTION 'support_address_is_live' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.let_in_older_support_mail(uuid, uuid, uuid, integer, timestamptz, integer);
DROP FUNCTION public.activate_support_address_setup(uuid, uuid, uuid, integer);
DROP FUNCTION public.read_support_address_review(uuid, uuid);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_support_address_review(uuid, uuid);
DROP FUNCTION tenant_guard.let_in_older_support_mail(uuid, uuid, uuid, integer, timestamptz, integer);
DROP FUNCTION tenant_guard.activate_support_address_setup(uuid, uuid, uuid, integer);
RESET ROLE;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.support_reply_target(uuid, text)'::regprocedure);
  before_text constant text := $old$ = pg_catalog.lower(private.mail_bare_address(o.value)))
         AND NOT private.support_address_reserved(p_tenant_id, private.mail_bare_address(o.value))),
$old$;
  after_text constant text := $new$ = pg_catalog.lower(private.mail_bare_address(o.value)))),
$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.support_reply_target(uuid, text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.support_response_address(uuid, uuid)'::regprocedure);
  before_text constant text := $old$pg_catalog.lower(private.mail_bare_address(ours.address)) = pg_catalog.lower(email))
      OR private.support_address_reserved(p_tenant_id, email) THEN
      problem := 'reply_address_ours';
$old$;
  after_text constant text := $new$pg_catalog.lower(private.mail_bare_address(ours.address)) = pg_catalog.lower(email)) THEN
      problem := 'reply_address_ours';
$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.support_response_address(uuid, uuid)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

CREATE OR REPLACE FUNCTION private.support_return_address(p_tenant_id uuid, p_conversation_id text)
RETURNS TABLE(address text, ref text)
LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT b.address,
         'inbox_' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           pg_catalog.concat_ws(E'\x1f', i.id, b.address), 'UTF8')), 'hex')
    FROM public.support_conversations AS c
    JOIN public.support_inboxes AS i ON i.tenant_id = c.tenant_id AND i.id = c.inbox_id
    CROSS JOIN LATERAL (SELECT private.mail_bare_address(i.inbound_address) AS address) AS b
   WHERE c.tenant_id = p_tenant_id AND c.id = p_conversation_id
     AND private.mail_return_address_proved(p_tenant_id, b.address);
$$;
COMMENT ON FUNCTION private.support_return_address(uuid, text) IS NULL;

DROP TRIGGER keep_live_support_address ON public.support_inboxes;
DROP FUNCTION private.keep_live_support_address();
REVOKE UPDATE (inbound_address, from_address, from_name) ON public.support_inboxes FROM tenant_guard;
DROP POLICY tenant_guard_isolation_update ON public.support_inboxes;
DROP FUNCTION private.support_older_mail(private.support_address_setups, timestamptz);
DROP FUNCTION private.support_address_unmet(private.support_address_setups);
DROP FUNCTION private.support_route_proof_problem(uuid, uuid, text);
DROP FUNCTION private.support_default_sender(uuid);

NOTIFY pgrst, 'reload schema';
COMMIT;

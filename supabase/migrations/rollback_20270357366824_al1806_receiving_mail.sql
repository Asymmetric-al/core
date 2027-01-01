-- Down for 20270357366824_al1806_receiving_mail.sql (AL-1806). Restore the application release from
-- before AL-1806 first: the one with AL-1806 asks these functions every half hour. Then run this as the
-- migrating role, after the down files of the later AL-1806 migrations and before those of
-- 20270357366823 and 20270357366822.
--
-- It refuses (55000) while 20270357366825 is installed: a proof there asks the functions that this file
-- takes away. It also refuses once mail has come in through an organization's own address: without these tables nobody
-- knows which key reads that mail or which mailbox it was sent to. Roll forward instead.
--
-- public.mail_inbound_store, private.mail_return_address_proved and tenant_guard.mail_receiving_status
-- get back exactly the text they had.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on public.tenants, because the dropped tables point to it, then
-- on public.email_inbound_messages, and at the end on private.mail_event_holds, for its index. Every
-- request that reads an organization waits that long: run it in a quiet period. Each wait ends after
-- five seconds (55P03). A request that already holds one of the three can also make it a deadlock
-- (40P01). Both change nothing: run the file again.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.tenants, public.email_inbound_messages IN ACCESS EXCLUSIVE MODE;

DO $arrived$
BEGIN
  IF pg_catalog.to_regclass('private.reply_mailbox_checks') IS NOT NULL THEN
    RAISE EXCEPTION 'receiving_mail: roll back 20270357366825 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT 1 FROM private.mail_receiving_arrivals) THEN
    RAISE EXCEPTION 'Mail has come in through an organization''s own address. Roll forward instead.'
      USING ERRCODE = '55000';
  END IF;
END $arrived$;

DO $edit$
DECLARE
  edit record;
  source text;
BEGIN
  FOR edit IN
    SELECT * FROM (VALUES
      ('public.mail_inbound_store(jsonb)',
       $old$       WHERE s.is_connected AND NOT private.mail_domain_moved(s.tenant_id, d.domain);$old$,
       $new$       WHERE s.is_connected;$new$),
      ('private.mail_return_address_proved(uuid, text)',
       $old$     WHERE s.is_connected
       AND (NOT private.mail_domain_moved(s.tenant_id, private.mail_inbound_domain(p_address))
            OR private.mail_domain_comes_in(s.tenant_id, private.mail_inbound_domain(p_address)))
$old$,
       $new$     WHERE s.is_connected
$new$)
    ) AS e(signature, before_text, after_text)
  LOOP
    source := pg_catalog.pg_get_functiondef(edit.signature::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(source, edit.before_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.signature;
    END IF;
    EXECUTE pg_catalog.replace(source, edit.before_text, edit.after_text);
  END LOOP;
END $edit$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.mail_receiving_status(uuid, uuid, uuid, text)'::regprocedure);
  before_text constant text := $old$             'last_message_at', (SELECT pg_catalog.max(a.recorded_at) FROM private.mail_receiving_arrivals AS a
                                  WHERE a.tenant_id = p_tenant_id AND a.generation = n.generation),
             'last_refused_at', ($old$;
  after_text constant text := $new$             'last_refused_at', ($new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.mail_receiving_status(uuid, uuid, uuid, text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;
DROP FUNCTION
  tenant_guard.admin_unread_mail_reasons(uuid, uuid[]), tenant_guard.mail_receiving_read_key(uuid, uuid, text),
  tenant_guard.mail_receiving_record_origin(uuid, uuid, uuid, jsonb);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION
  public.admin_unread_mail_reasons(uuid, uuid[]), public.mail_receiving_door(uuid, text), public.mail_receiving_refused(uuid, text),
  public.mail_receiving_store(uuid, uuid, text, jsonb), public.mail_receiving_apply_event(uuid, uuid, text, jsonb),
  public.mail_receiving_due(text, integer),
  public.mail_receiving_note_lookup(uuid, integer, timestamptz, text, boolean),
  public.mail_receiving_key_refused(uuid, uuid, text, text, timestamptz),
  public.mail_receiving_read_key(uuid, uuid, text),
  public.mail_receiving_record_origin(uuid, uuid, uuid, jsonb);
DROP TRIGGER lock_mail_waiting_change ON public.email_inbound_messages;
DROP TRIGGER forget_mail_origin ON public.email_inbound_messages;
DROP FUNCTION
  private.lock_mail_waiting_change(), private.forget_mail_origin(), private.end_receiving_overlap(uuid, uuid),
  private.mail_names_other_organization(uuid, integer, text[]), private.mail_domain_comes_in(uuid, text),
  private.mail_domain_moved(uuid, text), private.mail_delivery_evidence(uuid, uuid),
  private.mail_receiving_evidence(uuid, uuid),
  private.arrived_mail_keys(uuid, text, uuid[]), private.usable_receiving_secrets(uuid, text);
DROP TABLE private.mail_receiving_origins, private.mail_receiving_arrivals;
DROP INDEX private.mail_event_hold_arriving;

NOTIFY pgrst, 'reload schema';
COMMIT;

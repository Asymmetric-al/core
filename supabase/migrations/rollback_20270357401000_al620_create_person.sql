-- Rollback of 20270357401000_al620_create_person.sql. Only while no person was made by the command:
-- it stops when a receipt or an audit event exists. The code that calls the two entries goes first.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.crm_person_receipts, public.crm_audit_events IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT FROM public.crm_person_receipts) OR EXISTS (SELECT FROM public.crm_audit_events) THEN
    RAISE EXCEPTION 'al620: the command has made people; repair forward' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]);
DROP FUNCTION public.create_crm_person(uuid, uuid, jsonb);
DROP FUNCTION tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]);
DROP FUNCTION tenant_guard.create_crm_person(uuid, uuid, jsonb);
DROP FUNCTION tenant_guard.create_person(uuid, text, uuid, text, jsonb, uuid[]);
DROP FUNCTION tenant_guard.person_receipt_answer(uuid, text, jsonb);
DROP FUNCTION tenant_guard.person_values(jsonb);
DROP FUNCTION private.crm_person_state(uuid, uuid);
DROP FUNCTION private.crm_email_key(text);
DROP FUNCTION private.crm_phone_text(text);
DROP FUNCTION private.crm_name_text(text);
REVOKE INSERT (email) ON TABLE public.donors FROM tenant_guard;
DELETE FROM public.field_policies WHERE record_type IN ('crm_audit_events', 'crm_person_receipts');
DROP TABLE public.crm_person_receipts;
DROP TABLE public.crm_audit_events;
DROP FUNCTION private.guard_crm_person_receipt();

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback of 20270357365575_al620_create_person.sql. Only while no person was made by the command:
-- it stops when a receipt or an audit event exists. The code that calls the
-- entry goes first, and rollback_20270357401001_al620_create_imported_person.sql before this file.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.crm_person_receipts, public.crm_audit_events IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF pg_catalog.to_regprocedure(
       'public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[])') IS NOT NULL THEN
    RAISE EXCEPTION 'al620: roll back 20270357401001 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT FROM public.crm_person_receipts) OR EXISTS (SELECT FROM public.crm_audit_events) THEN
    RAISE EXCEPTION 'al620: the command has made people; repair forward' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.create_crm_person(uuid, uuid, jsonb);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.create_crm_person(uuid, uuid, jsonb);
RESET ROLE;

DROP FUNCTION tenant_guard.create_person(uuid, text, uuid, text, jsonb, uuid[]);
DROP FUNCTION tenant_guard.person_receipt_answer(uuid, text, jsonb);
DROP FUNCTION tenant_guard.person_values(jsonb);
DROP FUNCTION private.insert_crm_donor(uuid, uuid, text, text, text, jsonb);
DROP FUNCTION private.crm_person_state(uuid, uuid);
DROP FUNCTION private.crm_email_key(text);
DROP FUNCTION private.crm_phone_text(text);
DROP FUNCTION private.crm_name_text(text);
DELETE FROM public.field_policies WHERE record_type IN ('crm_audit_events', 'crm_person_receipts');
DROP TABLE public.crm_person_receipts;
DROP TABLE public.crm_audit_events;
DROP FUNCTION private.guard_crm_person_receipt();

NOTIFY pgrst, 'reload schema';

COMMIT;

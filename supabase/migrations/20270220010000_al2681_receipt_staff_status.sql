-- AL-2681 / AL-2671. Show Mission Control the current receipt state of a gift
-- after money went back, read through the caller's own session.
--
-- 1. private.staff_receipt_delivery_state(p_tenant uuid, p_donation uuid): the
--    one decision behind the Contributions list, its receipt status filter and
--    the gift detail. For a posted gift it reads the highest receipt facts
--    version (the head) and answers for that version only:
--    - a void head: not_due;
--    - the newest receipt delivery of the gift pinned to the head (its
--      queue row's primary delivery, metadata receipt_target or
--      receipt_facts_id): sending (pending, submitting), sent, failed,
--      unknown, or withheld (suppressed as contact_blocked, not_sent with
--      its error code);
--    - version 1 with no pinned delivery: the staged gift's own receipt
--      status when it is sent, failed, suppressed or not_required;
--    - otherwise the head's queue row: held, queued (released or automatic,
--      with its next attempt), owed (staff), unknown (uncertain), withheld
--      (review, ineligible, superseded, not_due, satisfied), or owed when the
--      head has no queue row.
--    A gift that is not posted, or a posted gift with no receipt facts, keeps
--    the staged gift's normalized status and no state. Every answer also carries the coarse status the list and its
--    filter use (sent, pending, failed, not_sent).
-- 2. public.staff_receipt_delivery_states(p_contribution_ids uuid[]): a
--    caller-checked reader of that decision for at most 500 gifts. It takes
--    the organization from authz.current_tenant_id(), never from an argument,
--    and raises 42501 unless the request's one assignment is active staff of
--    that organization holding admin.gifts.manage. A gift of another
--    organization or one that does not exist answers no row. The receipt
--    number, version, mail outcome and attempt time go only to a caller who
--    also holds the organization's receipt PDF permission
--    (contribution_receipt_delivery_policies.pdf_capability, by default
--    contributions.manage_receipts), the check the receipt file reader makes;
--    every other caller gets the state and status with those fields empty.
--    It returns no address, key, provider identifier, metadata or private
--    queue row.
--
-- The mail lookup reads email_send_logs_receipt_stage_idx (organization,
-- staged gift, newest first, receipt mail only), built concurrently by
-- 20270220005000 before this file runs.
--
-- Expand only: two new functions, no table, policy, row or existing grant
-- changed, nothing dropped or renamed.
--
-- Locks: CREATE FUNCTION, ALTER FUNCTION OWNER, REVOKE and GRANT on the two
-- new functions take no lock on any table: pg_locks shows only
-- AccessShareLock on system catalogs and object locks on the new functions.
-- Reads and writes of donations, staged_gifts, posted_gifts,
-- gift_receipt_facts, private.receipt_reissues and email_send_logs are not
-- blocked.
--
-- Read-only check:
-- Check begins
-- SELECT to_regprocedure('private.staff_receipt_delivery_state(uuid,uuid)') IS NOT NULL
--    AND to_regprocedure('public.staff_receipt_delivery_states(uuid[])') IS NOT NULL
--    AND has_function_privilege('authenticated', 'public.staff_receipt_delivery_states(uuid[])', 'EXECUTE')
--    AND NOT has_function_privilege('anon', 'public.staff_receipt_delivery_states(uuid[])', 'EXECUTE')
--    AND NOT has_function_privilege('authenticated', 'private.staff_receipt_delivery_state(uuid,uuid)', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: after it, the new release's Contributions list and gift detail answer
-- 500, because they call public.staff_receipt_delivery_states(uuid[]), and
-- the receipt status filter of 20270222010000 fails. Roll back that
-- migration and the application first, then run as the migrating postgres
-- role:
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- DROP FUNCTION IF EXISTS public.staff_receipt_delivery_states(uuid[]);
-- DROP FUNCTION IF EXISTS private.staff_receipt_delivery_state(uuid, uuid);
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.staff_receipt_delivery_state(p_tenant uuid, p_donation uuid)
RETURNS TABLE(
  state text,
  receipt_status text,
  facts_version integer,
  receipt_number bigint,
  reason text,
  attempted_at timestamp with time zone,
  next_attempt_at timestamp with time zone
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_stage_id uuid;
  v_stage_status text;
  v_gift_id uuid;
  v_head record;
  v_target record;
  v_mail record;
  v_has_target boolean;
BEGIN
  SELECT s.id, s.receipt_status
    INTO v_stage_id, v_stage_status
    FROM public.staged_gifts AS s
   WHERE (s.tenant_id, s.donation_id) = (p_tenant, p_donation);

  receipt_status := CASE v_stage_status
    WHEN 'sent' THEN 'sent'
    WHEN 'failed' THEN 'failed'
    WHEN 'not_required' THEN 'not_sent'
    WHEN 'suppressed' THEN 'not_sent'
    ELSE 'pending'
  END;

  SELECT g.id
    INTO v_gift_id
    FROM public.posted_gifts AS g
   WHERE (g.tenant_id, g.donation_id) = (p_tenant, p_donation);

  IF v_gift_id IS NULL THEN
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT f.id, f.facts_version, f.fact_reason, f.receipt_number
    INTO v_head
    FROM public.gift_receipt_facts AS f
   WHERE (f.tenant_id, f.posted_gift_id) = (p_tenant, v_gift_id)
   ORDER BY f.facts_version DESC
   LIMIT 1;

  IF v_head.id IS NULL THEN
    RETURN NEXT;
    RETURN;
  END IF;

  facts_version := v_head.facts_version;
  receipt_number := v_head.receipt_number;

  IF v_head.fact_reason = 'void' THEN
    state := 'not_due';
    receipt_status := 'not_sent';
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT q.mail_disposition, q.next_attempt_at, q.primary_delivery_id
    INTO v_target
    FROM private.receipt_reissues AS q
   WHERE q.tenant_id = p_tenant
     AND q.posted_gift_id = v_gift_id
     AND q.successor_facts_id = v_head.id;
  v_has_target := FOUND;

  SELECT l.status, l.error_code, l.requested_at
    INTO v_mail
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_tenant
     AND l.staged_gift_id = v_stage_id
     AND l.purpose = 'receipt'
     AND (
       l.id = v_target.primary_delivery_id
       OR l.metadata->>'receipt_target' = v_head.id::text
       OR l.metadata->>'receipt_facts_id' = v_head.id::text
     )
   ORDER BY l.requested_at DESC, l.id DESC
   LIMIT 1;

  IF v_mail.status IS NOT NULL THEN
    attempted_at := v_mail.requested_at;
    state := CASE v_mail.status
      WHEN 'pending' THEN 'sending'
      WHEN 'submitting' THEN 'sending'
      WHEN 'sent' THEN 'sent'
      WHEN 'failed' THEN 'failed'
      WHEN 'unknown' THEN 'unknown'
      ELSE 'withheld'
    END;
    reason := CASE
      WHEN v_mail.status = 'suppressed' THEN 'contact_blocked'
      WHEN v_mail.status IN ('failed', 'unknown', 'not_sent')
       AND v_mail.error_code ~ '^[a-z][a-z0-9_]{0,63}$' THEN v_mail.error_code
    END;
  ELSIF v_head.facts_version = 1
    AND v_stage_status IN ('sent', 'failed', 'suppressed', 'not_required') THEN
    state := CASE v_stage_status
      WHEN 'sent' THEN 'sent'
      WHEN 'failed' THEN 'failed'
      WHEN 'suppressed' THEN 'withheld'
      ELSE 'not_due'
    END;
    reason := CASE WHEN v_stage_status = 'suppressed' THEN 'contact_blocked' END;
  ELSIF NOT v_has_target THEN
    state := 'owed';
  ELSE
    state := CASE
      WHEN v_target.mail_disposition IS NULL THEN 'queued'
      WHEN v_target.mail_disposition = 'automatic' THEN 'queued'
      WHEN v_target.mail_disposition = 'held' THEN 'held'
      WHEN v_target.mail_disposition = 'staff' THEN 'owed'
      WHEN v_target.mail_disposition = 'uncertain' THEN 'unknown'
      WHEN v_target.mail_disposition = 'opened' THEN 'sending'
      ELSE 'withheld'
    END;
    reason := CASE
      WHEN v_target.mail_disposition IN ('review', 'ineligible', 'superseded', 'not_due', 'satisfied')
      THEN 'needs_review'
    END;
    next_attempt_at := CASE
      WHEN v_target.mail_disposition IS NULL OR v_target.mail_disposition = 'automatic'
      THEN v_target.next_attempt_at
    END;
  END IF;

  receipt_status := CASE state
    WHEN 'sent' THEN 'sent'
    WHEN 'failed' THEN 'failed'
    WHEN 'unknown' THEN 'failed'
    WHEN 'withheld' THEN 'not_sent'
    WHEN 'not_due' THEN 'not_sent'
    ELSE 'pending'
  END;

  RETURN NEXT;
END;
$function$;

ALTER FUNCTION private.staff_receipt_delivery_state(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staff_receipt_delivery_state(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.staff_receipt_delivery_states(p_contribution_ids uuid[])
RETURNS TABLE(
  contribution_id uuid,
  state text,
  receipt_status text,
  facts_version integer,
  receipt_number bigint,
  reason text,
  attempted_at timestamp with time zone,
  next_attempt_at timestamp with time zone
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_pdf_capability text;
  v_sees_receipt boolean;
BEGIN
  v_tenant_id := authz.current_tenant_id();

  IF v_tenant_id IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.cardinality(p_contribution_ids) > 500 THEN
    RAISE EXCEPTION 'At most 500 contributions per read.'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(pol.pdf_capability, 'contributions.manage_receipts')
    INTO v_pdf_capability
    FROM public.contribution_receipt_delivery_policies AS pol
   WHERE pol.tenant_id = v_tenant_id;

  v_pdf_capability := COALESCE(v_pdf_capability, 'contributions.manage_receipts');
  v_sees_receipt := authz.assignment_holds(v_pdf_capability) IS TRUE;

  RETURN QUERY
  SELECT d.id,
         s.state,
         s.receipt_status,
         CASE WHEN v_sees_receipt THEN s.facts_version END,
         CASE WHEN v_sees_receipt THEN s.receipt_number END,
         CASE WHEN v_sees_receipt THEN s.reason END,
         CASE WHEN v_sees_receipt THEN s.attempted_at END,
         s.next_attempt_at
    FROM public.donations AS d
   CROSS JOIN LATERAL private.staff_receipt_delivery_state(d.tenant_id, d.id) AS s
   WHERE d.tenant_id = v_tenant_id
     AND d.id = ANY (p_contribution_ids);
END;
$function$;

ALTER FUNCTION public.staff_receipt_delivery_states(uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_receipt_delivery_states(uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_receipt_delivery_states(uuid[])
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;

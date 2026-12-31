-- AL-2671: the state of a receipt comes from its facts and delivery rows.
--
-- private.staff_receipt_delivery_state is the one decision behind the gift
-- list, its receipt filter and the gift detail. It started from the staged
-- gift's stored receipt status, and answered with it when no facts or no mail
-- row was found. The contribution contract and ADR-0206 do not allow that.
--
-- 1. The decision no longer reads staged_gifts:
--    - facts and a mail row or a queue row: unchanged;
--    - facts, but neither a mail row nor a queue row: no state, reason
--      no_delivery_record. It said "owed" or the stored status before;
--    - posted without facts because its posting recorded why (for example no
--      tax id): withheld, with that recorded reason;
--    - posted and eligible without facts, or a gift in the older format, which
--      never had facts: no state, reason no_receipt_facts;
--    - a line-based gift that is not posted yet: no state and no reason. Its
--      facts are written when it is posted;
--    - a queued mail whose PDF failed for good (render_failed or
--      template_unknown): failed, with that reason. The mailer attaches the PDF
--      of the same facts version and sends nothing without it. A PDF that is
--      still being made, or rendering that is off, changes nothing.
-- 2. public.staff_receipt_delivery_states(uuid[]) gives the reason of an answer
--    without a state to every caller it admits. It names no receipt.
-- 3. private.contribution_receipt_status answers "unavailable" for an answer
--    without a state that has a reason, so the list filter can tell it apart.
--
-- The running release keeps working: names, arguments, columns, grants and the
-- state and receipt_status values it knows are the same. It shows "pending"
-- where the next release shows "unavailable". No page sends the filter.
--
-- No table, column, index, trigger, policy, grant or row changes. The stored
-- column stays: the mail commands still write it and check it before a send.
--
-- Recovery. This file can run twice. The three changes commit together. If it
-- committed but its ledger row is missing, run it again. It has committed when
-- this read-only check is true: SELECT
-- pg_catalog.pg_get_functiondef('private.staff_receipt_delivery_state(uuid,uuid)'::regprocedure)
-- LIKE '%no_delivery_record%'.
--
-- Down: rollback_20270357366754_al2671_receipt_state_from_facts.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.staff_receipt_delivery_state(p_tenant uuid, p_donation uuid)
 RETURNS TABLE(state text, receipt_status text, facts_version integer, receipt_number bigint, reason text, attempted_at timestamp with time zone, next_attempt_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_stage_id uuid;
  v_intake_format text;
  v_eligibility text;
  v_gift_id uuid;
  v_head record;
  v_target record;
  v_mail record;
  v_accepted_attempt_at timestamptz;
  v_has_target boolean;
  v_file_failure text;
BEGIN
  receipt_status := 'pending';

  SELECT g.id, g.staged_gift_id, g.receipt_eligibility
    INTO v_gift_id, v_stage_id, v_eligibility
    FROM public.posted_gifts AS g
   WHERE (g.tenant_id, g.donation_id) = (p_tenant, p_donation);

  IF v_gift_id IS NULL THEN
    SELECT d.intake_format
      INTO v_intake_format
      FROM public.donations AS d
     WHERE (d.tenant_id, d.id) = (p_tenant, p_donation);

    IF v_intake_format IS DISTINCT FROM 'line_based' THEN
      reason := 'no_receipt_facts';
    END IF;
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
    IF v_eligibility = 'eligible' THEN
      reason := 'no_receipt_facts';
    ELSE
      state := 'withheld';
      receipt_status := 'not_sent';
      reason := v_eligibility;
    END IF;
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

  SELECT q.mail_disposition, q.next_attempt_at, q.active_dispatch_id, q.dispatch_error, q.reason_code
    INTO v_target
    FROM private.receipt_reissues AS q
   WHERE q.tenant_id = p_tenant
     AND q.posted_gift_id = v_gift_id
     AND q.successor_facts_id = v_head.id;
  v_has_target := FOUND;

  SELECT l.status, l.error_code, l.requested_at, l.resend_of
    INTO v_mail
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_tenant
     AND l.staged_gift_id = v_stage_id
     AND l.purpose = 'receipt'
     AND l.id = private.receipt_copy_parent(p_tenant,v_stage_id);

  IF v_mail.resend_of IS NOT NULL AND v_mail.status IN ('failed','not_sent','suppressed','unknown') THEN
    SELECT a.requested_at INTO v_accepted_attempt_at
      FROM private.receipt_copy_chain(p_tenant,v_stage_id,v_mail.resend_of,v_head.id,v_head.facts_version) a
     WHERE a.status = 'sent' ORDER BY a.requested_at DESC LIMIT 1;
    IF FOUND AND v_mail.status <> 'unknown' THEN
      v_mail.status := 'sent';
      v_mail.requested_at := v_accepted_attempt_at;
    END IF;
  END IF;

  IF v_target.active_dispatch_id IS NOT NULL THEN
    state := 'queued';
  ELSIF v_mail.status IS NULL AND v_head.facts_version > 1
     AND private.unresolved_prior_receipt(p_tenant,v_stage_id,v_head.id) IS NOT NULL THEN
    state := 'unknown';
    reason := 'previous_receipt_unresolved';
  ELSIF v_target.dispatch_error IS NOT NULL AND v_mail.status IS DISTINCT FROM 'unknown' THEN
    state := 'failed';
    reason := v_target.dispatch_error;
  ELSIF v_mail.status IS NOT NULL THEN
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
  ELSIF NOT v_has_target THEN
    reason := 'no_delivery_record';
    RETURN NEXT;
    RETURN;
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
      THEN COALESCE(v_target.reason_code,'needs_review')
    END;
    next_attempt_at := CASE
      WHEN v_target.mail_disposition IS NULL OR v_target.mail_disposition = 'automatic'
      THEN v_target.next_attempt_at
    END;
  END IF;

  -- A queued mail waits for the PDF of these facts. A PDF that failed for good
  -- is not made again by itself, so that mail cannot go out.
  IF state = 'queued' THEN
    SELECT r.pending_reason INTO v_file_failure
      FROM public.gift_receipt_facts AS f
      JOIN public.gift_receipt_files AS r
        ON (r.tenant_id, r.facts_id, r.template_version) = (f.tenant_id, f.id, private.receipt_file_template(f))
     WHERE (f.tenant_id, f.id) = (p_tenant, v_head.id)
       AND r.status = 'pending'
       AND r.pending_reason IN ('render_failed', 'template_unknown');
    IF FOUND THEN
      state := 'failed';
      reason := v_file_failure;
      next_attempt_at := NULL;
    END IF;
  END IF;

  IF (v_mail.status = 'sent' AND state IN ('queued','failed'))
     OR (v_mail.status = 'unknown' AND v_accepted_attempt_at IS NOT NULL) THEN
    receipt_status := 'sent';
    attempted_at := COALESCE(v_accepted_attempt_at,v_mail.requested_at);
    RETURN NEXT;
    RETURN;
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

CREATE OR REPLACE FUNCTION public.staff_receipt_delivery_states(p_contribution_ids uuid[])
 RETURNS TABLE(contribution_id uuid, state text, receipt_status text, facts_version integer, receipt_number bigint, reason text, attempted_at timestamp with time zone, next_attempt_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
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
         CASE WHEN v_sees_receipt OR s.state IS NULL THEN s.reason END,
         CASE WHEN v_sees_receipt THEN s.attempted_at END,
         s.next_attempt_at
    FROM public.donations AS d
   CROSS JOIN LATERAL private.staff_receipt_delivery_state(d.tenant_id, d.id) AS s
   WHERE d.tenant_id = v_tenant_id
     AND d.id = ANY (p_contribution_ids);
END;
$function$;

CREATE OR REPLACE FUNCTION private.contribution_receipt_status(p_tenant_id uuid, p_donation_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'auto'
AS $function$
  SELECT (
    SELECT CASE WHEN rs.state IS NULL AND rs.reason IS NOT NULL THEN 'unavailable' ELSE rs.receipt_status END
      FROM private.staff_receipt_delivery_state(p_tenant_id, p_donation_id) AS rs
  );
$function$;

COMMIT;

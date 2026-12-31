-- LOCK-REVIEWED: issue=AL-2671 Under the same five-second lock timeout, the history edit locks communication_events for a catalog read and a NOT VALID replacement only, without scanning rows. The require_mail_source edit locks no membership rows.
-- AL-2671 (FR-59, FR-87). On the shared donor address a person can ask for the
-- addresses of their donor accounts. Each organization where they have one mails
-- them its own. This migration adds the read behind it and the mail purpose
-- auth_account_address. Nothing calls either before the donor app that ships
-- with it.
--
-- public.donor_account_addresses(text), for service_role only, answers for one
-- email address the live donor accounts at active and suspended organizations
-- and the address of each, with the login's own email address: the mail goes
-- there, not to the text that was typed. It answers nothing for an address
-- without a login, for a platform operator and while no donor account zone is
-- written.
--
-- Replaces, for the new purpose (a login recipient, from an auth request
-- anchored to that login's live donor membership, with no gift):
-- 1. email_send_logs_purpose_check and email_send_logs_gateway_record_check,
--    from 20270357366540. Extend the installed communication_events_reason_check
--    so mail such as support_reply keeps its place in history. New checks are
--    added NOT VALID and validated by 20270357366723.
-- 2. private.record_mail_communication(): its CASE raises for a purpose it does
--    not know. The mail is recorded as account_access, operational, like
--    auth_recovery.
-- 3. tenant_guard.mail_gateway_anchors and private.require_mail_source(uuid,
--    uuid, jsonb), from 20270357365000.
-- The two functions are patched from the definition in the database, so later
-- changes stay. Owners, attributes and grants do not change.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on tenant_guard.mail_gateway_anchors,
-- then on public.email_send_logs, then on public.communication_events. Live
-- mail takes the three in that order. Nothing is scanned. Each wait is at most
-- five seconds.
--
-- The running release calls none of this, and every mail record it writes
-- passes the new checks.
--
-- Recovery. This file runs in one transaction. A second run fails at CREATE
-- FUNCTION (42723) and changes nothing. The check is true only once this file
-- has committed. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.donor_account_addresses(text)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366722.
--
-- Grants: docs/security/function-execute-grants/al-2671-donor-account-links.md.
-- Down: rollback_20270357366722_al2671_donor_account_addresses.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION public.donor_account_addresses(p_email text)
RETURNS TABLE (tenant_id uuid, membership_id uuid, user_id uuid, email text, host text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.tenant_id, m.id, m.user_id, u.email::text, a.host
    FROM authz.memberships AS m
    JOIN auth.users AS u ON u.id = m.user_id
    JOIN public.tenants AS t
      ON t.id = m.tenant_id AND t.status IN ('active', 'suspended')
    JOIN private.core_surface_hosts AS h
      ON h.surface = 'donor_account' AND h.account_zone IS NOT NULL
   CROSS JOIN LATERAL private.protected_link_host(m.tenant_id, 0, 'donor_account') AS a(host)
   WHERE m.user_id = private.login_by_email(p_email)
     AND m.role = 'donor'
     AND m.is_active
     AND m.revoked_at IS NULL
     AND NOT private.is_platform_operator(m.user_id)
     AND a.host <> h.host
   ORDER BY m.id;
$$;
REVOKE ALL ON FUNCTION public.donor_account_addresses(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_account_addresses(text) TO service_role;

-- Live mail reads this view before it writes the mail record, so replace the view first.
CREATE OR REPLACE VIEW tenant_guard.mail_gateway_anchors (tenant_id, id, kind, purpose) AS
  SELECT g.tenant_id, g.id, 'staged_gift'::text, 'receipt'::text FROM public.staged_gifts AS g
  UNION ALL SELECT s.tenant_id,s.id,'receipt_snapshot','updated_receipt' FROM public.contribution_receipt_snapshots AS s
  UNION ALL SELECT e.tenant_id,e.id,'operation_audit_event','correction_notice' FROM public.contribution_operation_audit_events AS e
  UNION ALL SELECT r.tenant_id,r.id,'correction_request','approval_notice' FROM public.contribution_correction_requests AS r
  UNION ALL SELECT n.tenant_id,n.id,'operator_notification','operator_notification' FROM public.eve_notification_records AS n
  UNION ALL SELECT r.tenant_id,r.id,'test_request','test_send' FROM private.mail_test_requests AS r
  UNION ALL SELECT i.tenant_id,i.id,'auth_request','auth_invitation' FROM public.membership_invitations AS i
  UNION ALL SELECT l.tenant_id,l.id,'auth_request','auth_' || l.kind FROM public.protected_action_links AS l
    WHERE l.kind IN ('registration','recovery','account_claim','monthly_gift_proof','address_change_current','address_change_new')
  UNION ALL SELECT c.tenant_id,c.id,'address_change','auth_address_changed' FROM private.login_address_changes AS c
  UNION ALL SELECT m.tenant_id,m.id,'membership',side.purpose FROM authz.memberships AS m
    CROSS JOIN (VALUES ('auth_address_change_current'),('auth_address_change_new'),('auth_account_address')) AS side(purpose);

ALTER TABLE public.email_send_logs
  DROP CONSTRAINT email_send_logs_purpose_check,
  DROP CONSTRAINT email_send_logs_gateway_record_check;

ALTER TABLE public.email_send_logs
  ADD CONSTRAINT email_send_logs_purpose_check
    CHECK (purpose IS NULL OR purpose IN (
      'receipt', 'updated_receipt', 'correction_notice', 'approval_notice',
      'test_send', 'operator_notification',
      'auth_recovery', 'auth_registration', 'auth_invitation',
      'auth_address_change_current', 'auth_address_change_new',
      'auth_address_changed', 'auth_account_claim', 'auth_monthly_gift_proof', 'auth_account_address',
      'newsletter', 'newsletter_test', 'newsletter_confirmation', 'newsletter_reply_check',
      'support_reply'
    )) NOT VALID,
  ADD CONSTRAINT email_send_logs_gateway_record_check
    CHECK (
      purpose IS NULL
      OR (
        source_id IS NOT NULL
        AND source_kind IS NOT NULL
        AND recipient_id IS NOT NULL
        AND recipient_kind IS NOT NULL
        AND pg_catalog.jsonb_typeof(consent) = 'object'
        AND request_digest ~ '^[0-9a-f]{64}$'
        AND pg_catalog.strpos(metadata::TEXT, '@') = 0
        AND pg_catalog.strpos(consent::TEXT, '@') = 0
        AND CASE
          WHEN purpose IN (
            'newsletter', 'newsletter_test', 'newsletter_confirmation', 'newsletter_reply_check',
            'support_reply'
          ) THEN
            (purpose, source_kind, recipient_kind) IN (
              ('newsletter', 'newsletter_recipient', 'membership'),
              ('newsletter_test', 'newsletter_test', 'login'),
              ('newsletter_confirmation', 'newsletter_signup', 'signup'),
              ('newsletter_reply_check', 'newsletter_reply_check', 'typed'),
              ('support_reply', 'support_reply', 'conversation')
            )
            AND staged_gift_id IS NULL AND artifact_id IS NULL AND resend_of IS NULL
          ELSE
            source_kind IN (
              'staged_gift', 'receipt_snapshot', 'operation_audit_event',
              'correction_request', 'test_request', 'operator_notification',
              'auth_request', 'address_change'
            )
            AND recipient_kind IN ('donor', 'profile', 'typed', 'login')
            AND (recipient_kind = 'typed') = (purpose IN (
              'test_send', 'auth_invitation', 'auth_address_change_new'
            ))
            AND (recipient_kind = 'login') = (purpose IN (
              'auth_recovery', 'auth_registration',
              'auth_address_change_current', 'auth_address_changed',
              'auth_account_claim', 'auth_monthly_gift_proof', 'auth_account_address'
            ))
            AND (purpose = 'test_send') = (source_kind = 'test_request')
            AND (purpose = 'operator_notification') = (source_kind = 'operator_notification')
            AND (purpose <> 'operator_notification' OR recipient_kind = 'profile')
            AND (purpose IN (
              'auth_recovery', 'auth_registration', 'auth_invitation',
              'auth_address_change_current', 'auth_address_change_new',
              'auth_account_claim', 'auth_monthly_gift_proof', 'auth_account_address'
            )) = (source_kind = 'auth_request')
            AND (purpose = 'auth_address_changed') = (source_kind = 'address_change')
            AND (purpose NOT IN (
              'auth_recovery', 'auth_registration', 'auth_invitation',
              'auth_address_change_current', 'auth_address_change_new',
              'auth_address_changed', 'auth_account_claim', 'auth_monthly_gift_proof', 'auth_account_address'
            ) OR staged_gift_id IS NULL)
            AND (purpose NOT IN ('receipt', 'updated_receipt') OR staged_gift_id IS NOT NULL)
        END
      )
    ) NOT VALID;

-- Read the installed list under the lock needed to change it. The down
-- migration keeps the reason so existing address mail remains readable.
LOCK TABLE public.communication_events IN ACCESS EXCLUSIVE MODE;

DO $edit$
DECLARE
  source text := (
    SELECT pg_catalog.pg_get_constraintdef(c.oid)
      FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'public.communication_events'::regclass
       AND c.conname = 'communication_events_reason_check'
  );
BEGIN
  IF (source ~ '^CHECK \(\(reason = ANY \(ARRAY\[[^]]+\]\)\)\)( NOT VALID)?$') IS NOT TRUE THEN
    RAISE EXCEPTION 'Unexpected definition of communication_events_reason_check';
  END IF;
  IF pg_catalog.strpos(source, '''auth_account_address''::text') > 0 THEN
    RETURN;
  END IF;
  EXECUTE 'ALTER TABLE public.communication_events DROP CONSTRAINT communication_events_reason_check, '
    || 'ADD CONSTRAINT communication_events_reason_check '
    || pg_catalog.regexp_replace(
         source, '\]\)\)\)( NOT VALID)?$', ', ''auth_account_address''::text]))) NOT VALID');
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.record_mail_communication()'::regprocedure);
  before_text constant text := $old$    WHEN 'auth_recovery', 'auth_monthly_gift_proof', 'auth_address_change_current',$old$;
  after_text constant text := $new$    WHEN 'auth_recovery', 'auth_account_address', 'auth_monthly_gift_proof', 'auth_address_change_current',$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.record_mail_communication()';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.require_mail_source(uuid,uuid,jsonb)'::regprocedure);
  before_text constant text := $old$  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose='auth_monthly_gift_proof' THEN$old$;
  after_text constant text := $new$  ELSIF (v_kind,v_meta->>'anchor_kind',v_purpose,p_request->>'recipient_kind')=('auth_request','membership','auth_account_address','login') THEN
    PERFORM 1 FROM authz.memberships m WHERE m.id=p_id AND m.tenant_id=p_tenant_id AND m.user_id=v_recipient
      AND m.role='donor' AND m.is_active AND m.revoked_at IS NULL FOR SHARE;
  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose='auth_monthly_gift_proof' THEN$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.require_mail_source(uuid,uuid,jsonb)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- LOCK-REVIEWED: issue=AL-2683 The first DO block names authz.memberships only inside the text of a function that it replaces, so it takes no lock on that table. The DO blocks that name public.email_send_logs and public.communication_events read one catalog row each and replace its check NOT VALID, so no row is scanned. Each lock waits at most five seconds and is held until COMMIT, in the order that live mail takes them.
-- AL-2683 (WP10, ADR-0239, decision 3). The mail purpose auth_account_closure: the
-- one-time code that a person enters to close their own account.
--
-- The mail is an auth request to a login. Its source is that login's own live membership
-- at the organization whose sender it goes out from, and it opens only while a closure
-- code of that login is open: not ended, not entered yet and less than ten minutes old
-- (public.issue_closure_code). The record holds neither the address nor the code.
--
-- Changes, each extended from the definition in the database so that what other mail
-- added stays, except the view, which is written out:
-- 1. tenant_guard.mail_gateway_anchors, from 20270357366765: the purpose, for a membership.
-- 2. email_send_logs_purpose_check, email_send_logs_gateway_record_check and
--    communication_events_reason_check allow it. All three are NOT VALID here;
--    20270357366902 validates them. Every row they allowed, they allow.
-- 3. private.record_mail_communication(): account_access, operational, like auth_recovery.
-- 4. private.require_mail_source(uuid, uuid, jsonb): the source above.
-- Owners, attributes and grants do not change.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on tenant_guard.mail_gateway_anchors, then on
-- public.email_send_logs, then on public.communication_events. Live mail takes the three
-- in that order. Nothing is scanned. Each wait is at most five seconds.
--
-- Expand only. The running release never writes this purpose. Ship the database first and
-- turn ACCOUNT_CLOSURE_ENABLED on last: without this file the gateway refuses the mail.
--
-- Recovery. This file runs in one transaction. A second run fails at the first function it
-- extends and changes nothing. The check is true only once this file has committed. Then
-- follow docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'private.require_mail_source(uuid,uuid,jsonb)'::regprocedure), 'auth_account_closure') > 0 AS committed;
-- Check ends
-- Version: 20270357366901.
--
-- Grants: docs/security/function-execute-grants/al-2683-account-closure-mail.md.
-- Down: rollback_20270357366901_al2683_account_closure_mail.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE VIEW tenant_guard.mail_gateway_anchors (tenant_id, id, kind, purpose) AS
  SELECT g.tenant_id, g.id, 'staged_gift'::text, 'receipt'::text FROM public.staged_gifts AS g
  UNION ALL SELECT s.tenant_id,s.id,'receipt_snapshot','updated_receipt' FROM public.contribution_receipt_snapshots AS s
  UNION ALL SELECT e.tenant_id,e.id,'operation_audit_event','correction_notice' FROM public.contribution_operation_audit_events AS e
  UNION ALL SELECT r.tenant_id,r.id,'correction_request','approval_notice' FROM public.contribution_correction_requests AS r
  UNION ALL SELECT n.tenant_id,n.id,'operator_notification','operator_notification' FROM public.eve_notification_records AS n
  UNION ALL SELECT r.tenant_id,r.id,'test_request','test_send' FROM private.mail_test_requests AS r
  UNION ALL SELECT i.tenant_id,i.id,'auth_request','auth_invitation' FROM public.membership_invitations AS i
  UNION ALL SELECT l.tenant_id,l.id,'auth_request','auth_' || l.kind FROM public.protected_action_links AS l
    WHERE l.kind IN ('registration','recovery','account_claim','monthly_gift_proof','sign_in','address_change_current','address_change_new')
  UNION ALL SELECT c.tenant_id,c.id,'address_change','auth_address_changed' FROM private.login_address_changes AS c
  UNION ALL SELECT m.tenant_id,m.id,'membership',side.purpose FROM authz.memberships AS m
    CROSS JOIN (VALUES ('auth_address_change_current'),('auth_address_change_new'),('auth_account_address'),('auth_account_closure')) AS side(purpose);

DO $edit$
DECLARE
  edit record;
  source text;
BEGIN
  IF pg_catalog.to_regclass('private.closure_codes') IS NULL THEN
    RAISE EXCEPTION 'account_closure_mail: run the migration that adds private.closure_codes first'
      USING ERRCODE = '55000';
  END IF;
  FOR edit IN
    SELECT * FROM (VALUES
      ('private.record_mail_communication()',
       $old$    WHEN 'auth_recovery', 'auth_account_address', 'auth_monthly_gift_proof', 'auth_address_change_current',$old$,
       $new$    WHEN 'auth_account_closure' THEN
      v_kind := 'account_access';
      v_retention := 'operational';
$new$),
      ('private.require_mail_source(uuid,uuid,jsonb)',
       $old$  ELSIF (v_kind,v_meta->>'anchor_kind',v_purpose,p_request->>'recipient_kind')=('auth_request','membership','auth_account_address','login') THEN$old$,
       $new$  ELSIF (v_kind,v_meta->>'anchor_kind',v_purpose,p_request->>'recipient_kind')=('auth_request','membership','auth_account_closure','login') THEN
    PERFORM 1 FROM authz.memberships m WHERE m.id=p_id AND m.tenant_id=p_tenant_id AND m.user_id=v_recipient
      AND m.is_active AND m.revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM private.closure_codes c WHERE c.user_id=m.user_id AND c.ended_at IS NULL
        AND c.proved_at IS NULL AND c.created_at>pg_catalog.clock_timestamp()-interval '10 minutes')
      FOR SHARE OF m;
$new$)
    ) AS e(signature, before_text, added)
  LOOP
    source := pg_catalog.pg_get_functiondef(edit.signature::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(source, edit.before_text), 1) IS DISTINCT FROM 2
       OR pg_catalog.strpos(source, 'auth_account_closure') > 0 THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.signature;
    END IF;
    EXECUTE pg_catalog.replace(source, edit.before_text, edit.added || edit.before_text);
  END LOOP;
END $edit$;

-- Read each installed check under the lock needed to change it. The down migration keeps
-- the wider checks, so a check that already names the purpose stays as it is.
LOCK TABLE public.email_send_logs IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.communication_events IN ACCESS EXCLUSIVE MODE;

DO $edit$
DECLARE
  source text;
BEGIN
  source := (
    SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'public.email_send_logs'::regclass AND c.conname = 'email_send_logs_purpose_check');
  IF (source ~ '^CHECK \(\(\(purpose IS NULL\) OR \(purpose = ANY \(ARRAY\[[^]]+\]\)\)\)\)( NOT VALID)?$') IS NOT TRUE THEN
    RAISE EXCEPTION 'Unexpected definition of email_send_logs_purpose_check';
  END IF;
  IF pg_catalog.strpos(source, '''auth_account_closure''::text') = 0 THEN
    EXECUTE 'ALTER TABLE public.email_send_logs DROP CONSTRAINT email_send_logs_purpose_check, '
      || 'ADD CONSTRAINT email_send_logs_purpose_check '
      || pg_catalog.regexp_replace(
           source, '\]\)\)\)\)( NOT VALID)?$', ', ''auth_account_closure''::text])))) NOT VALID');
  END IF;

  source := (
    SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'public.email_send_logs'::regclass AND c.conname = 'email_send_logs_gateway_record_check');
  IF pg_catalog.regexp_count(source, '\mCASE\M') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Unexpected definition of email_send_logs_gateway_record_check';
  END IF;
  IF pg_catalog.strpos(source, '''auth_account_closure''::text') = 0 THEN
    EXECUTE 'ALTER TABLE public.email_send_logs DROP CONSTRAINT email_send_logs_gateway_record_check, '
      || 'ADD CONSTRAINT email_send_logs_gateway_record_check '
      || pg_catalog.regexp_replace(
           pg_catalog.regexp_replace(source, ' NOT VALID$', ''), '\mCASE\M',
           'CASE WHEN purpose = ''auth_account_closure'' THEN'
           || ' source_kind = ''auth_request'' AND recipient_kind = ''login'''
           || ' AND staged_gift_id IS NULL AND artifact_id IS NULL AND resend_of IS NULL')
      || ' NOT VALID';
  END IF;

  source := (
    SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'public.communication_events'::regclass AND c.conname = 'communication_events_reason_check');
  IF (source ~ '^CHECK \(\(reason = ANY \(ARRAY\[[^]]+\]\)\)\)( NOT VALID)?$') IS NOT TRUE THEN
    RAISE EXCEPTION 'Unexpected definition of communication_events_reason_check';
  END IF;
  IF pg_catalog.strpos(source, '''auth_account_closure''::text') = 0 THEN
    EXECUTE 'ALTER TABLE public.communication_events DROP CONSTRAINT communication_events_reason_check, '
      || 'ADD CONSTRAINT communication_events_reason_check '
      || pg_catalog.regexp_replace(
           source, '\]\)\)\)( NOT VALID)?$', ', ''auth_account_closure''::text]))) NOT VALID');
  END IF;
END $edit$;

NOTIFY pgrst, 'reload schema';
COMMIT;

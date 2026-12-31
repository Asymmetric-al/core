-- Down for 20270357366722_al2671_donor_account_addresses.sql (AL-2671). Run it as the
-- migrating role, after the donor app that asks for the addresses is rolled
-- back.
--
-- It drops the read and restores the gateway view and the two mail functions.
-- It keeps the wider checks on public.email_send_logs and
-- public.communication_events, because records with the purpose
-- auth_account_address may exist; every other record passes them as before.
--
-- Lock, until COMMIT: ACCESS EXCLUSIVE on tenant_guard.mail_gateway_anchors,
-- which live mail reads. Nothing is scanned. The wait is at most five seconds.
--
-- 20270357366722 can run again after this file. It leaves the history reason
-- in place and adds the two mail log checks again as NOT VALID. Run
-- 20270357366723 again after it.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.donor_account_addresses(text);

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
    CROSS JOIN (VALUES ('auth_address_change_current'),('auth_address_change_new')) AS side(purpose);

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.record_mail_communication()'::regprocedure);
  before_text constant text := $old$    WHEN 'auth_recovery', 'auth_account_address', 'auth_monthly_gift_proof', 'auth_address_change_current',$old$;
  after_text constant text := $new$    WHEN 'auth_recovery', 'auth_monthly_gift_proof', 'auth_address_change_current',$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.record_mail_communication()';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.require_mail_source(uuid,uuid,jsonb)'::regprocedure);
  before_text constant text := $old$  ELSIF (v_kind,v_meta->>'anchor_kind',v_purpose,p_request->>'recipient_kind')=('auth_request','membership','auth_account_address','login') THEN
    PERFORM 1 FROM authz.memberships m WHERE m.id=p_id AND m.tenant_id=p_tenant_id AND m.user_id=v_recipient
      AND m.role='donor' AND m.is_active AND m.revoked_at IS NULL FOR SHARE;
  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose='auth_monthly_gift_proof' THEN$old$;
  after_text constant text := $new$  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose='auth_monthly_gift_proof' THEN$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.require_mail_source(uuid,uuid,jsonb)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

NOTIFY pgrst, 'reload schema';
COMMIT;

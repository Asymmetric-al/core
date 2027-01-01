-- Down for 20270357366901_al2683_account_closure_mail.sql (AL-2683). Turn
-- ACCOUNT_CLOSURE_ENABLED off first: that alone stops the mail. Run this as the migrating
-- role, before the down file of the migration that adds private.closure_codes.
--
-- It takes the purpose auth_account_closure out of the gateway view and the two mail
-- functions, so the gateway refuses the mail. What other mail added to the functions stays.
-- It keeps the wider checks on public.email_send_logs and public.communication_events,
-- because records with the purpose may exist; every other record passes them as before.
--
-- Lock, until COMMIT: ACCESS EXCLUSIVE on tenant_guard.mail_gateway_anchors, which live mail
-- reads. Nothing is scanned. The wait is at most five seconds.
--
-- 20270357366901 can run again after this file. It leaves the three checks as they are.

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
    CROSS JOIN (VALUES ('auth_address_change_current'),('auth_address_change_new'),('auth_account_address')) AS side(purpose);

DO $edit$
DECLARE
  edit record;
  source text;
BEGIN
  FOR edit IN
    SELECT * FROM (VALUES
      ('private.record_mail_communication()',
       $added$    WHEN 'auth_account_closure' THEN
      v_kind := 'account_access';
      v_retention := 'operational';
$added$),
      ('private.require_mail_source(uuid,uuid,jsonb)',
       $added$  ELSIF (v_kind,v_meta->>'anchor_kind',v_purpose,p_request->>'recipient_kind')=('auth_request','membership','auth_account_closure','login') THEN
    PERFORM 1 FROM authz.memberships m WHERE m.id=p_id AND m.tenant_id=p_tenant_id AND m.user_id=v_recipient
      AND m.is_active AND m.revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM private.closure_codes c WHERE c.user_id=m.user_id AND c.ended_at IS NULL
        AND c.proved_at IS NULL AND c.created_at>pg_catalog.clock_timestamp()-interval '10 minutes')
      FOR SHARE OF m;
$added$)
    ) AS e(signature, added)
  LOOP
    source := pg_catalog.pg_get_functiondef(edit.signature::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(source, edit.added), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.signature;
    END IF;
    EXECUTE pg_catalog.replace(source, edit.added, '');
  END LOOP;
END $edit$;

NOTIFY pgrst, 'reload schema';
COMMIT;

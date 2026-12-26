-- Down for 20270357365000_al3339_monthly_gift_proof.sql (AL-3339 / ISM-29). Run it as the
-- migrating role, after the application that calls the proof commands is rolled back.
--
-- It drops the proof commands, their wrappers, the eligibility check and the proof table, and
-- restores the gateway view and the three mail functions as they were. It keeps the wider
-- checks on public.email_send_logs and public.communication_events, because records with the
-- purpose auth_monthly_gift_proof may exist; every other record passes them as before. A gift
-- already proven stays proven. Links already sent stay in public.protected_action_links; the
-- older application has no page for their kind and refuses them, and they end within 30
-- minutes.
--
-- Locks, in this order, until COMMIT: ACCESS EXCLUSIVE on tenant_guard.mail_gateway_anchors,
-- which live mail reads, then on private.recurring_proofs. Dropping that table removes its
-- foreign keys, so it also takes ACCESS EXCLUSIVE on public.tenants, auth.users and
-- public.recurring_groups: every sign-in and every request waits until this file commits.
-- Nothing is scanned. Run it in a quiet period. Each wait ends after five seconds (55P03), and
-- a deadlock (40P01) also changes nothing: run the file again.
--
-- 20270357365000 can run again after this file. It adds the three wider checks again as NOT
-- VALID, so run 20270357365010 again after it.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.request_recurring_proof(uuid, uuid);
DROP FUNCTION public.issue_recurring_proof_link(uuid, uuid, text, bytea, bytea, bytea, uuid);
DROP FUNCTION public.redeem_recurring_proof(uuid, text, text, bytea);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.request_recurring_proof(uuid, uuid);
DROP FUNCTION tenant_guard.issue_recurring_proof_link(uuid, uuid, uuid, text, bytea, bytea, bytea);
DROP FUNCTION tenant_guard.redeem_recurring_proof(uuid, text, text, bytea);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.record_mail_communication()'::regprocedure);
  before_text constant text := $old$    WHEN 'auth_recovery', 'auth_monthly_gift_proof', 'auth_address_change_current',$old$;
  after_text constant text := $new$    WHEN 'auth_recovery', 'auth_address_change_current',$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.record_mail_communication()';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

CREATE OR REPLACE VIEW tenant_guard.mail_gateway_anchors (tenant_id, id, kind, purpose) AS
  SELECT g.tenant_id, g.id, 'staged_gift'::text, 'receipt'::text FROM public.staged_gifts AS g
  UNION ALL SELECT s.tenant_id,s.id,'receipt_snapshot','updated_receipt' FROM public.contribution_receipt_snapshots AS s
  UNION ALL SELECT e.tenant_id,e.id,'operation_audit_event','correction_notice' FROM public.contribution_operation_audit_events AS e
  UNION ALL SELECT r.tenant_id,r.id,'correction_request','approval_notice' FROM public.contribution_correction_requests AS r
  UNION ALL SELECT n.tenant_id,n.id,'operator_notification','operator_notification' FROM public.eve_notification_records AS n
  UNION ALL SELECT r.tenant_id,r.id,'test_request','test_send' FROM private.mail_test_requests AS r
  UNION ALL SELECT i.tenant_id,i.id,'auth_request','auth_invitation' FROM public.membership_invitations AS i
  UNION ALL SELECT l.tenant_id,l.id,'auth_request','auth_' || l.kind FROM public.protected_action_links AS l
    WHERE l.kind IN ('registration','recovery','account_claim','address_change_current','address_change_new')
  UNION ALL SELECT c.tenant_id,c.id,'address_change','auth_address_changed' FROM private.login_address_changes AS c
  UNION ALL SELECT m.tenant_id,m.id,'membership',side.purpose FROM authz.memberships AS m
    CROSS JOIN (VALUES ('auth_address_change_current'),('auth_address_change_new')) AS side(purpose);

-- Keep the effective receipt follow-up locks installed by 20270121010000.
DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.require_mail_source(uuid,uuid,jsonb)'::regprocedure);
  before_text constant text := $old$  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose='auth_monthly_gift_proof' THEN
    PERFORM 1 FROM public.protected_action_links l
      WHERE l.tenant_id=p_tenant_id AND l.id=p_id AND l.kind='monthly_gift_proof'
        AND l.recipient_user_id=v_recipient AND p_request->>'recipient_kind'='login'
        AND l.status='issued' AND l.expires_at>pg_catalog.clock_timestamp() FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
    PERFORM 1 FROM private.recurring_proofs proof
      WHERE proof.tenant_id=p_tenant_id AND proof.id=p_id AND proof.user_id=v_recipient
        AND proof.status='issued' AND proof.expires_at>pg_catalog.clock_timestamp() FOR SHARE;
  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose IN ('auth_recovery','auth_registration','auth_account_claim','auth_address_change_current','auth_address_change_new') THEN$old$;
  after_text constant text := $new$  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose IN ('auth_recovery','auth_registration','auth_account_claim','auth_address_change_current','auth_address_change_new') THEN$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.require_mail_source(uuid,uuid,jsonb)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

CREATE OR REPLACE FUNCTION public.mail_link_source_id(p_kind text,p_selector text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT i.id FROM public.membership_invitations i WHERE p_kind='invitation' AND i.selector=p_selector
  UNION ALL SELECT l.id FROM public.protected_action_links l WHERE l.kind=p_kind AND l.selector=p_selector
    AND p_kind IN ('registration','recovery','account_claim','address_change_current','address_change_new')
$$;

DROP FUNCTION private.recurring_proof_target(uuid, uuid, uuid);
DROP TABLE private.recurring_proofs;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Apply before switching callers. The deployed build continues to use the four original
-- service-only commands. This file sends nothing and rewrites no delivery history.
-- On a timeout the transaction rolls back. Dispatch Release anew from production.
-- An active organization administrator's staff membership authorizes a test request,
-- and opening the delivery checks the stored request, membership and recipient profile.
-- Receipts and correction notices lock the donation before its gift, correction or snapshot.
-- Down: before caller cutover, run these statements in one transaction. Afterwards
-- restore the prior application first. Keep test requests referenced by production
-- deliveries and repair forward if a drop would erase their proof.
-- Dropping the five public and five tenant_guard worker entries and mail_link_source_id
-- removes their service_role EXECUTE grants. Dropping private.require_mail_source
-- removes tenant_guard EXECUTE. Dropping the view removes service_role SELECT.
-- Dropping the test table removes tenant_guard SELECT and INSERT. The pre-existing
-- posting grant on staged_gifts.updated_at remains in effect.
-- The temporary schema CREATE grant is already revoked at the end of this file.
-- DROP FUNCTION public.mail_link_source_id(text,text);
-- DROP FUNCTION public.mail_prepare_test_request(uuid,uuid,uuid,uuid);
-- DROP FUNCTION public.mail_delivery_open_anchored(uuid,uuid,jsonb);
-- DROP FUNCTION public.mail_delivery_claim_anchored(uuid,uuid,uuid,text,jsonb,text,text,boolean);
-- DROP FUNCTION public.mail_delivery_settle_anchored(uuid,uuid,uuid,text,text,text,text,timestamptz);
-- DROP FUNCTION public.mail_delivery_repair_anchored(uuid,uuid,text,uuid);
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION tenant_guard.mail_prepare_test_request(uuid,uuid,uuid,uuid);
-- DROP FUNCTION tenant_guard.mail_delivery_open_anchored(uuid,uuid,jsonb);
-- DROP FUNCTION tenant_guard.mail_delivery_claim_anchored(uuid,uuid,uuid,text,jsonb,text,text,boolean);
-- DROP FUNCTION tenant_guard.mail_delivery_settle_anchored(uuid,uuid,uuid,text,text,text,text,timestamptz);
-- DROP FUNCTION tenant_guard.mail_delivery_repair_anchored(uuid,uuid,text,uuid);
-- RESET ROLE;
-- DROP TRIGGER mail_receipt_fields ON public.staged_gifts;
-- DROP FUNCTION private.only_legacy_mail_receipt_fields();
-- DROP FUNCTION private.require_mail_source(uuid,uuid,jsonb);
-- DROP POLICY tenant_guard_isolation ON private.mail_test_requests;
-- DROP POLICY tenant_guard_isolation ON public.email_send_logs;
-- DROP POLICY tenant_guard_isolation ON public.contribution_receipt_snapshots;
-- DROP POLICY tenant_guard_isolation ON public.contribution_adjustments;
-- DROP POLICY tenant_guard_isolation ON public.tenant_email_settings;
-- DROP POLICY mail_receipt_read ON public.staged_gifts;
-- DROP POLICY mail_receipt_update ON public.staged_gifts;
-- REVOKE SELECT ON public.email_send_logs FROM tenant_guard;
-- REVOKE INSERT (tenant_id,idempotency_key,correlation_id,status,recipient_count,message_type,template_id,template_version_id,requested_at,error_code,error_message,retry_count,metadata,purpose,source_kind,source_id,staged_gift_id,recipient_kind,recipient_id,artifact_id,consent,resend_of,request_digest) ON public.email_send_logs FROM tenant_guard;
-- REVOKE UPDATE (status,claimed_at,error_code,error_message,consent,retry_count,resend_message_id,sent_at) ON public.email_send_logs FROM tenant_guard;
-- REVOKE SELECT (receipt_status, receipt_send_log_id,last_error_code) ON public.staged_gifts FROM tenant_guard;
-- REVOKE UPDATE (receipt_status, receipt_send_log_id,last_error_code,last_error_message) ON public.staged_gifts FROM tenant_guard;
-- REVOKE SELECT (id,tenant_id,donation_id,adjustment_id,kind,created_at) ON public.contribution_receipt_snapshots FROM tenant_guard;
-- REVOKE SELECT (id,tenant_id,donation_id,status,created_at,effective_values,receipt_decision,receipt_action) ON public.contribution_adjustments FROM tenant_guard;
-- REVOKE SELECT (id,tenant_id) ON public.tenant_email_settings FROM tenant_guard;
-- REVOKE EXECUTE ON FUNCTION private.mail_error_needs_scrub(text) FROM tenant_guard;
-- REVOKE EXECUTE ON FUNCTION public.mail_delivery_open(uuid,jsonb) FROM tenant_guard;
-- REVOKE EXECUTE ON FUNCTION public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean) FROM tenant_guard;
-- REVOKE EXECUTE ON FUNCTION public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz) FROM tenant_guard;
-- REVOKE EXECUTE ON FUNCTION public.mail_delivery_repair(uuid,text,text,uuid) FROM tenant_guard;
-- REVOKE EXECUTE ON FUNCTION public.mail_receipt_donation_refunded(uuid) FROM tenant_guard;
-- REVOKE EXECUTE ON FUNCTION public.receipt_attempt_can_project(uuid,uuid) FROM tenant_guard;
-- REVOKE EXECUTE ON FUNCTION public.check_correction_receipt_claim_current(uuid,uuid,uuid,uuid) FROM tenant_guard;
-- DROP VIEW tenant_guard.mail_gateway_anchors;
-- DROP TABLE private.mail_test_requests;
-- DROP INDEX authz.memberships_mail_request_tenant_id;
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE UNIQUE INDEX memberships_mail_request_tenant_id ON authz.memberships(tenant_id,id);
CREATE TABLE private.mail_test_requests (
  id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL,
  FOREIGN KEY (tenant_id,membership_id) REFERENCES authz.memberships(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX mail_test_requests_membership ON private.mail_test_requests(membership_id);
CREATE INDEX mail_test_requests_tenant ON private.mail_test_requests(tenant_id);
ALTER TABLE private.mail_test_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.mail_test_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.mail_test_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON private.mail_test_requests TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.mail_test_requests FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

-- Service-role workers may list link, invitation, address-change and membership IDs
-- with their organization, kind and purpose. The view contains no verifier,
-- selector, address or sealed credential.
CREATE VIEW tenant_guard.mail_gateway_anchors (tenant_id, id, kind, purpose) AS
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
REVOKE ALL ON tenant_guard.mail_gateway_anchors FROM PUBLIC, anon, authenticated, tenant_guard, service_role;
GRANT SELECT ON tenant_guard.mail_gateway_anchors TO service_role;
-- An issuer with a known selector can resolve the corresponding ID without a
-- new column grant on the underlying link or invitation table.
CREATE FUNCTION public.mail_link_source_id(p_kind text,p_selector text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT i.id FROM public.membership_invitations i WHERE p_kind='invitation' AND i.selector=p_selector
  UNION ALL SELECT l.id FROM public.protected_action_links l WHERE l.kind=p_kind AND l.selector=p_selector
    AND p_kind IN ('registration','recovery','account_claim','address_change_current','address_change_new')
$$;
REVOKE ALL ON FUNCTION public.mail_link_source_id(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mail_link_source_id(text,text) TO service_role;


-- The established delivery state machine runs with the guard's RLS and table
-- privileges. The old service calls retain their own role and result contracts.
GRANT SELECT ON public.email_send_logs TO tenant_guard;
GRANT INSERT (tenant_id,idempotency_key,correlation_id,status,recipient_count,message_type,template_id,template_version_id,requested_at,error_code,error_message,retry_count,metadata,purpose,source_kind,source_id,staged_gift_id,recipient_kind,recipient_id,artifact_id,consent,resend_of,request_digest) ON public.email_send_logs TO tenant_guard;
GRANT UPDATE (status,claimed_at,error_code,error_message,consent,retry_count,resend_message_id,sent_at) ON public.email_send_logs TO tenant_guard;
GRANT SELECT (receipt_status, receipt_send_log_id,last_error_code) ON public.staged_gifts TO tenant_guard;
GRANT UPDATE (receipt_status, receipt_send_log_id,last_error_code,last_error_message) ON public.staged_gifts TO tenant_guard;
GRANT SELECT (id,tenant_id,donation_id,adjustment_id,kind,created_at) ON public.contribution_receipt_snapshots TO tenant_guard;
GRANT SELECT (id,tenant_id,donation_id,status,created_at,effective_values,receipt_decision,receipt_action) ON public.contribution_adjustments TO tenant_guard;
GRANT SELECT (id,tenant_id) ON public.tenant_email_settings TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.email_send_logs FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation ON public.contribution_receipt_snapshots FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation ON public.contribution_adjustments FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation ON public.tenant_email_settings FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

-- Posting has an existing line-based-only guard policy. Expose a legacy gift
-- to the guard only inside a receipt command, identified by a function-local
-- setting. Even inside that scope a trigger limits changes to receipt fields.
CREATE POLICY mail_receipt_read ON public.staged_gifts FOR SELECT TO tenant_guard USING
 (intake_format='legacy_header' AND tenant_id=(SELECT tenant_guard.current_tenant_id())
  AND id=(SELECT NULLIF(pg_catalog.current_setting('app.mail_receipt_gift',true),'')::uuid));
CREATE POLICY mail_receipt_update ON public.staged_gifts FOR UPDATE TO tenant_guard USING
 (intake_format='legacy_header' AND tenant_id=(SELECT tenant_guard.current_tenant_id())
  AND id=(SELECT NULLIF(pg_catalog.current_setting('app.mail_receipt_gift',true),'')::uuid))
 WITH CHECK (intake_format='legacy_header' AND tenant_id=(SELECT tenant_guard.current_tenant_id())
  AND id=(SELECT NULLIF(pg_catalog.current_setting('app.mail_receipt_gift',true),'')::uuid));
CREATE FUNCTION private.only_legacy_mail_receipt_fields() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  receipt_fields CONSTANT text[] := ARRAY['receipt_status','receipt_send_log_id','last_error_code','last_error_message','updated_at'];
BEGIN
  IF (pg_catalog.to_jsonb(NEW)-receipt_fields) IS DISTINCT FROM (pg_catalog.to_jsonb(OLD)-receipt_fields) THEN
    RAISE EXCEPTION 'mail_receipt_fields_only' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.only_legacy_mail_receipt_fields() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER mail_receipt_fields BEFORE UPDATE ON public.staged_gifts FOR EACH ROW
 WHEN (OLD.intake_format='legacy_header' AND CURRENT_USER='tenant_guard')
 EXECUTE FUNCTION private.only_legacy_mail_receipt_fields();

-- A narrow owner read can lock a source without granting the worker access to
-- login material or profile addresses. It can only inspect the entered organization.
CREATE FUNCTION private.require_mail_source(p_tenant_id uuid, p_id uuid, p_request jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_purpose text := p_request->>'purpose';
  v_kind text := p_request->>'source_kind';
  v_recipient uuid;
  v_gift uuid;
  v_template uuid;
  v_version uuid;
  v_parent uuid;
  v_donation uuid;
  v_meta jsonb := p_request->'metadata';
BEGIN
  IF p_tenant_id IS NULL
     OR p_tenant_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_tenant_id',true),'')::uuid
     OR p_id::text IS DISTINCT FROM p_request->>'source_id' OR p_request->>'artifact_id' IS NOT NULL THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501';
  END IF;
  BEGIN
    v_recipient := (p_request->>'recipient_id')::uuid;
    v_gift := (p_request->>'staged_gift_id')::uuid;
    v_template := (p_request->>'template_id')::uuid;
    v_version := (p_request->>'template_version_id')::uuid;
    v_parent := (p_request->>'resend_of')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501';
  END;
  IF v_recipient IS NULL OR (v_gift IS NOT NULL) IS DISTINCT FROM (v_purpose IN ('receipt','updated_receipt')) THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501';
  END IF;

  IF v_parent IS NOT NULL THEN
    PERFORM 1 FROM public.email_send_logs l WHERE (l.tenant_id,l.id,l.purpose,l.source_kind,l.source_id)=
      (p_tenant_id,v_parent,v_purpose,v_kind,p_id) AND l.staged_gift_id IS NOT DISTINCT FROM v_gift
      AND l.recipient_id=v_recipient AND l.recipient_kind=p_request->>'recipient_kind' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  END IF;

  -- Delivery operations can update the gift after reading it. Serialize on its
  -- donation first so that two readers never have to upgrade shared gift locks.
  IF v_gift IS NOT NULL THEN
    SELECT d.id INTO v_donation FROM public.donations d
      JOIN public.staged_gifts g ON (g.tenant_id,g.donation_id)=(d.tenant_id,d.id)
      WHERE g.tenant_id=p_tenant_id AND g.id=v_gift
      FOR NO KEY UPDATE OF d;
    IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  END IF;
  IF (v_purpose,v_kind,p_request->>'recipient_kind') = ('receipt','staged_gift','donor') THEN
    PERFORM 1 FROM public.donations d
      JOIN public.staged_gifts g ON (g.tenant_id,g.donation_id)=(d.tenant_id,d.id)
      JOIN public.donors n ON (n.tenant_id,n.id)=(g.tenant_id,g.donor_id)
      WHERE d.id=v_donation AND g.id=p_id AND g.id=v_gift AND g.tenant_id=p_tenant_id AND n.id=v_recipient
        AND (d.donor_id IS NULL OR d.donor_id=n.id)
        AND (v_meta->>'donationId' IS NULL OR v_meta->>'donationId'=d.id::text)
        AND (v_meta->>'stagedGiftId' IS NULL OR v_meta->>'stagedGiftId'=g.id::text)
      FOR SHARE OF d,g,n;
  ELSIF (v_purpose,v_kind,p_request->>'recipient_kind') = ('updated_receipt','receipt_snapshot','donor') THEN
    PERFORM 1 FROM public.contribution_receipt_snapshots s
      JOIN public.donations d ON (d.tenant_id,d.id)=(s.tenant_id,s.donation_id)
      JOIN public.staged_gifts g ON (g.tenant_id,g.donation_id)=(s.tenant_id,s.donation_id)
      JOIN public.donors n ON (n.tenant_id,n.id)=(g.tenant_id,g.donor_id)
      WHERE d.id=v_donation AND s.id=p_id AND s.tenant_id=p_tenant_id AND s.kind='email' AND g.id=v_gift AND n.id=v_recipient
        AND (d.donor_id IS NULL OR d.donor_id=n.id)
        AND (s.adjustment_id IS NULL OR EXISTS (SELECT 1 FROM public.contribution_adjustments a
          WHERE (a.tenant_id,a.donation_id,a.id)=(s.tenant_id,s.donation_id,s.adjustment_id) FOR SHARE))
        AND (v_meta->>'donationId' IS NULL OR v_meta->>'donationId'=d.id::text)
        AND (v_meta->>'stagedGiftId' IS NULL OR v_meta->>'stagedGiftId'=g.id::text)
        AND (v_meta->>'receiptSnapshotId' IS NULL OR v_meta->>'receiptSnapshotId'=s.id::text)
        AND (v_meta->>'adjustmentId' IS NULL OR v_meta->>'adjustmentId'=s.adjustment_id::text)
      FOR SHARE OF d,g,n,s;
  ELSIF (v_purpose,v_kind,p_request->>'recipient_kind') = ('correction_notice','operation_audit_event','donor') THEN
    SELECT d.id INTO v_donation FROM public.contribution_operation_audit_events e
      JOIN public.donations d ON (d.tenant_id,d.id)=(e.tenant_id,e.donation_id)
      WHERE e.tenant_id=p_tenant_id AND e.id=p_id FOR SHARE OF d;
    IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
    PERFORM 1 FROM public.contribution_operation_audit_events e
      JOIN public.donations d ON (d.tenant_id,d.id)=(e.tenant_id,e.donation_id)
      JOIN public.donors n ON (n.tenant_id,n.id)=(d.tenant_id,d.donor_id)
      WHERE e.id=p_id AND e.tenant_id=p_tenant_id AND d.id=v_donation AND n.id=v_recipient
        AND (e.donor_id IS NULL OR e.donor_id=n.id)
        AND (e.staged_gift_id IS NULL OR EXISTS (SELECT 1 FROM public.staged_gifts g
          WHERE (g.tenant_id,g.donation_id,g.id)=(e.tenant_id,e.donation_id,e.staged_gift_id) FOR SHARE))
        AND (e.correction_id IS NULL OR EXISTS (SELECT 1 FROM public.contribution_corrections c
          WHERE (c.tenant_id,c.donation_id,c.id)=(e.tenant_id,e.donation_id,e.correction_id)
            AND (e.staged_gift_id IS NULL OR c.staged_gift_id IS NULL OR c.staged_gift_id=e.staged_gift_id) FOR SHARE))
        AND (v_meta->>'operationAuditEventId' IS NULL OR v_meta->>'operationAuditEventId'=e.id::text)
        AND (v_meta->>'correctionId' IS NULL OR v_meta->>'correctionId'=e.correction_id::text)
      FOR SHARE OF e,d,n;
  ELSIF (v_purpose,v_kind,p_request->>'recipient_kind') = ('approval_notice','correction_request','profile') THEN
    PERFORM 1 FROM public.contribution_correction_requests r
      JOIN public.contribution_approval_notifications n ON (n.tenant_id,n.correction_request_id)=(r.tenant_id,r.id)
      JOIN public.donations d ON (d.tenant_id,d.id)=(r.tenant_id,r.donation_id)
      WHERE r.id=p_id AND r.tenant_id=p_tenant_id AND n.channel='email' AND n.recipient_profile_id=v_recipient
        AND (v_meta->>'correctionRequestId' IS NULL OR v_meta->>'correctionRequestId'=r.id::text)
      FOR SHARE OF r,n,d;
  ELSIF (v_purpose,v_kind,p_request->>'recipient_kind') = ('operator_notification','operator_notification','profile') THEN
    PERFORM 1 FROM public.eve_notification_records n WHERE n.id=p_id AND n.tenant_id=p_tenant_id
      AND n.channel='email' AND n.recipient_profile_id=v_recipient
      AND (v_meta->>'notificationId' IS NULL OR v_meta->>'notificationId'=n.id::text) FOR SHARE;
  ELSIF (v_purpose,v_kind,p_request->>'recipient_kind') = ('test_send','test_request','typed') THEN
    PERFORM 1 FROM private.mail_test_requests r
      JOIN authz.memberships m ON (m.id,m.tenant_id)=(r.membership_id,r.tenant_id)
      JOIN public.profiles p ON p.user_id=m.user_id
      WHERE m.is_active AND m.revoked_at IS NULL AND m.role='staff' AND m.is_tenant_admin
        AND r.id=p_id AND r.tenant_id=p_tenant_id AND p.id=v_recipient FOR SHARE OF r,m,p;
  ELSIF (v_purpose,v_kind,p_request->>'recipient_kind') = ('auth_invitation','auth_request','typed') THEN
    PERFORM 1 FROM public.membership_invitations i JOIN public.profiles p ON p.user_id=i.invited_by
      WHERE i.id=p_id AND i.tenant_id=p_tenant_id AND p.id=v_recipient AND i.delivery_mode='email' FOR SHARE OF i,p;
  ELSIF (v_purpose,v_kind,p_request->>'recipient_kind') = ('auth_address_changed','address_change','login') THEN
    PERFORM 1 FROM private.login_address_changes c
      WHERE c.id=p_id AND c.tenant_id=p_tenant_id AND c.user_id=v_recipient AND c.status='applied' FOR SHARE;
  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind'='membership' AND v_purpose IN ('auth_address_change_current','auth_address_change_new')
     AND p_request->'consent'->'allowed'='false'::jsonb THEN
    PERFORM 1 FROM authz.memberships m WHERE m.id=p_id AND m.tenant_id=p_tenant_id AND m.user_id=v_recipient
      AND m.is_active AND m.revoked_at IS NULL
      AND p_request->>'recipient_kind'=CASE v_purpose WHEN 'auth_address_change_new' THEN 'typed' ELSE 'login' END FOR SHARE;
  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose IN ('auth_recovery','auth_registration','auth_account_claim','auth_address_change_current','auth_address_change_new') THEN
    PERFORM 1 FROM public.protected_action_links l
      WHERE l.id=p_id AND l.tenant_id=p_tenant_id AND 'auth_'||l.kind=v_purpose AND l.recipient_user_id=v_recipient
        AND p_request->>'recipient_kind'=CASE v_purpose WHEN 'auth_address_change_new' THEN 'typed' ELSE 'login' END
        AND (l.kind NOT IN ('address_change_current','address_change_new') OR EXISTS (
          SELECT 1 FROM private.login_address_changes c WHERE c.tenant_id=l.tenant_id AND c.user_id=l.recipient_user_id
            AND l.id=CASE l.kind WHEN 'address_change_new' THEN c.new_link_id ELSE c.current_link_id END FOR SHARE))
      FOR SHARE OF l;
  ELSE
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501';
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;

  IF v_template IS NOT NULL OR v_version IS NOT NULL THEN
    PERFORM 1 FROM public.email_templates t WHERE t.id=v_template AND t.tenant_id=p_tenant_id
      AND v_purpose IN ('correction_notice','test_send') AND (v_version IS NULL OR EXISTS (
        SELECT 1 FROM public.email_template_versions v WHERE v.id=v_version AND (v.tenant_id,v.template_id)=(t.tenant_id,t.id) FOR SHARE))
      FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.require_mail_source(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.require_mail_source(uuid,uuid,jsonb) TO tenant_guard;

GRANT EXECUTE ON FUNCTION private.mail_error_needs_scrub(text) TO tenant_guard;
GRANT EXECUTE ON FUNCTION public.mail_delivery_open(uuid,jsonb) TO tenant_guard;
GRANT EXECUTE ON FUNCTION public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean) TO tenant_guard;
GRANT EXECUTE ON FUNCTION public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz) TO tenant_guard;
GRANT EXECUTE ON FUNCTION public.mail_delivery_repair(uuid,text,text,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION public.mail_receipt_donation_refunded(uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION public.receipt_attempt_can_project(uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION public.check_correction_receipt_claim_current(uuid,uuid,uuid,uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.mail_prepare_test_request(p_tenant_id uuid, p_membership_id uuid, p_settings_id uuid, p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM 1 FROM authz.memberships m
    WHERE m.id=p_membership_id AND m.tenant_id=p_tenant_id AND m.role='staff' AND m.is_tenant_admin
      AND m.is_active AND m.revoked_at IS NULL
      AND (p_settings_id IS NULL OR EXISTS (
        SELECT 1 FROM public.tenant_email_settings s WHERE s.tenant_id=m.tenant_id AND s.id=p_settings_id
      ))
    FOR SHARE OF m;
  IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  INSERT INTO private.mail_test_requests (id,tenant_id,membership_id)
    VALUES (p_request_id,p_tenant_id,p_membership_id) ON CONFLICT (id) DO NOTHING;
  SELECT r.id INTO v_id FROM private.mail_test_requests r
    WHERE (r.id,r.tenant_id,r.membership_id)=(p_request_id,p_tenant_id,p_membership_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  RETURN pg_catalog.jsonb_build_object('id',v_id);
END;
$$;

CREATE FUNCTION public.mail_prepare_test_request(p_expected_tenant_id uuid, p_membership_id uuid, p_settings_id uuid, p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.tenant_id = p_expected_tenant_id
     AND m.id=p_membership_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  RETURN tenant_guard.mail_prepare_test_request(v_tenant,p_membership_id,p_settings_id,p_request_id);
EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM = 'tenant_guard: another tenant is already set in this transaction' THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501';
  END IF;
  RAISE;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.mail_prepare_test_request(uuid,uuid,uuid,uuid), public.mail_prepare_test_request(uuid,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.mail_prepare_test_request(uuid,uuid,uuid,uuid), public.mail_prepare_test_request(uuid,uuid,uuid,uuid) TO service_role;

-- Clear the gift before returning. A caught refusal rolls back its transaction-local
-- setting with the exception block. An uncaught refusal aborts the transaction.
CREATE FUNCTION tenant_guard.mail_delivery_open_anchored(p_tenant_id uuid, p_source_id uuid, p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM private.require_mail_source(p_tenant_id,p_source_id,p_request);
  PERFORM pg_catalog.set_config('app.mail_receipt_gift',COALESCE(p_request->>'staged_gift_id',''),true);
  v_answer := public.mail_delivery_open(p_tenant_id,p_request);
  -- The older command may have returned a prior attempt by key or follow-up.
  -- Roll back every effect if its associated gift or recipient differs.
  PERFORM 1 FROM public.email_send_logs l WHERE l.tenant_id=p_tenant_id AND l.id=(v_answer->>'id')::uuid
    AND l.source_id=p_source_id AND l.source_kind=p_request->>'source_kind' AND l.purpose=p_request->>'purpose'
    AND l.recipient_kind=p_request->>'recipient_kind' AND l.recipient_id=(p_request->>'recipient_id')::uuid
    AND l.staged_gift_id IS NOT DISTINCT FROM (p_request->>'staged_gift_id')::uuid
    AND l.template_id IS NOT DISTINCT FROM p_request->>'template_id'
    AND l.template_version_id IS NOT DISTINCT FROM (p_request->>'template_version_id')::uuid
    AND l.artifact_id IS NULL
    AND (l.resend_of IS NULL OR EXISTS (
      SELECT 1 FROM public.email_send_logs parent
      WHERE (parent.id,parent.tenant_id,parent.purpose,parent.source_kind,parent.source_id,
             parent.recipient_kind,parent.recipient_id)
          = (l.resend_of,l.tenant_id,l.purpose,l.source_kind,l.source_id,l.recipient_kind,l.recipient_id)
        AND parent.staged_gift_id IS NOT DISTINCT FROM l.staged_gift_id));
  IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.set_config('app.mail_receipt_gift','',true);
  RETURN v_answer;
END;
$$;

CREATE FUNCTION public.mail_delivery_open_anchored(p_expected_tenant_id uuid, p_source_id uuid, p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT s.tenant_id INTO v_tenant
    FROM tenant_guard.mail_gateway_anchors AS s
   WHERE s.tenant_id = p_expected_tenant_id
     AND s.id=p_source_id
     AND s.kind=COALESCE(p_request->'metadata'->>'anchor_kind',p_request->>'source_kind')
     AND s.purpose=p_request->>'purpose';
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  RETURN tenant_guard.mail_delivery_open_anchored(v_tenant,p_source_id,p_request);
EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM = 'tenant_guard: another tenant is already set in this transaction' THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501';
  END IF;
  RAISE;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.mail_delivery_open_anchored(uuid,uuid,jsonb), public.mail_delivery_open_anchored(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.mail_delivery_open_anchored(uuid,uuid,jsonb), public.mail_delivery_open_anchored(uuid,uuid,jsonb) TO service_role;

CREATE FUNCTION tenant_guard.mail_delivery_claim_anchored(p_tenant_id uuid, p_id uuid, p_source_id uuid, p_request_digest text, p_consent jsonb, p_refusal_message text, p_withhold text, p_take_up boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row public.email_send_logs%ROWTYPE;
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_row FROM public.email_send_logs l WHERE l.id=p_id AND l.tenant_id=p_tenant_id AND l.source_id=p_source_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.set_config('app.mail_receipt_gift',COALESCE(v_row.staged_gift_id::text,''),true);
  v_answer := public.mail_delivery_claim(p_tenant_id,p_id,p_request_digest,p_consent,p_refusal_message,p_withhold,p_take_up);
  PERFORM pg_catalog.set_config('app.mail_receipt_gift','',true);
  RETURN v_answer;
END;
$$;

CREATE FUNCTION public.mail_delivery_claim_anchored(p_expected_tenant_id uuid, p_id uuid, p_source_id uuid, p_request_digest text, p_consent jsonb, p_refusal_message text, p_withhold text, p_take_up boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT l.tenant_id INTO v_tenant
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_expected_tenant_id
     AND l.id=p_id
     AND l.source_id=p_source_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  RETURN tenant_guard.mail_delivery_claim_anchored(v_tenant,p_id,p_source_id,p_request_digest,p_consent,p_refusal_message,p_withhold,p_take_up);
EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM = 'tenant_guard: another tenant is already set in this transaction' THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501';
  END IF;
  RAISE;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.mail_delivery_claim_anchored(uuid,uuid,uuid,text,jsonb,text,text,boolean), public.mail_delivery_claim_anchored(uuid,uuid,uuid,text,jsonb,text,text,boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.mail_delivery_claim_anchored(uuid,uuid,uuid,text,jsonb,text,text,boolean), public.mail_delivery_claim_anchored(uuid,uuid,uuid,text,jsonb,text,text,boolean) TO service_role;

CREATE FUNCTION tenant_guard.mail_delivery_settle_anchored(p_tenant_id uuid, p_id uuid, p_source_id uuid, p_outcome text, p_message_id text, p_error_code text, p_error_message text, p_claimed_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row public.email_send_logs%ROWTYPE;
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_row FROM public.email_send_logs l WHERE l.id=p_id AND l.tenant_id=p_tenant_id AND l.source_id=p_source_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.set_config('app.mail_receipt_gift',COALESCE(v_row.staged_gift_id::text,''),true);
  v_answer := public.mail_delivery_settle(p_tenant_id,p_id,p_outcome,p_message_id,p_error_code,p_error_message,p_claimed_at);
  PERFORM pg_catalog.set_config('app.mail_receipt_gift','',true);
  RETURN v_answer;
END;
$$;

CREATE FUNCTION public.mail_delivery_settle_anchored(p_expected_tenant_id uuid, p_id uuid, p_source_id uuid, p_outcome text, p_message_id text, p_error_code text, p_error_message text, p_claimed_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT l.tenant_id INTO v_tenant
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_expected_tenant_id
     AND l.id=p_id
     AND l.source_id=p_source_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  RETURN tenant_guard.mail_delivery_settle_anchored(v_tenant,p_id,p_source_id,p_outcome,p_message_id,p_error_code,p_error_message,p_claimed_at);
EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM = 'tenant_guard: another tenant is already set in this transaction' THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501';
  END IF;
  RAISE;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.mail_delivery_settle_anchored(uuid,uuid,uuid,text,text,text,text,timestamptz), public.mail_delivery_settle_anchored(uuid,uuid,uuid,text,text,text,text,timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.mail_delivery_settle_anchored(uuid,uuid,uuid,text,text,text,text,timestamptz), public.mail_delivery_settle_anchored(uuid,uuid,uuid,text,text,text,text,timestamptz) TO service_role;

CREATE FUNCTION tenant_guard.mail_delivery_repair_anchored(p_tenant_id uuid, p_gift_id uuid, p_purpose text, p_source_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_donor uuid;
  v_kind text;
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM pg_catalog.set_config('app.mail_receipt_gift',p_gift_id::text,true);
  SELECT g.donor_id INTO v_donor FROM public.staged_gifts g WHERE g.id=p_gift_id AND g.tenant_id=p_tenant_id;
  IF NOT FOUND OR p_purpose IS NULL OR p_purpose NOT IN ('receipt','updated_receipt') THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501';
  END IF;
  v_kind := CASE p_purpose WHEN 'receipt' THEN 'staged_gift' ELSE 'receipt_snapshot' END;
  PERFORM private.require_mail_source(p_tenant_id,p_source_id,pg_catalog.jsonb_build_object(
    'purpose',p_purpose,'source_kind',v_kind,'source_id',p_source_id,'staged_gift_id',p_gift_id,
    'recipient_kind','donor','recipient_id',v_donor));
  v_answer := public.mail_delivery_repair(p_tenant_id,p_purpose,v_kind,p_source_id);
  IF v_answer->>'id' IS NOT NULL THEN
    PERFORM 1 FROM public.email_send_logs l WHERE l.tenant_id=p_tenant_id AND l.id=(v_answer->>'id')::uuid
      AND l.staged_gift_id=p_gift_id AND l.recipient_kind='donor' AND l.recipient_id=v_donor;
    IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  END IF;
  PERFORM pg_catalog.set_config('app.mail_receipt_gift','',true);
  RETURN v_answer;
END;
$$;

CREATE FUNCTION public.mail_delivery_repair_anchored(p_expected_tenant_id uuid, p_gift_id uuid, p_purpose text, p_source_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT g.tenant_id INTO v_tenant
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_expected_tenant_id
     AND g.id=p_gift_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  RETURN tenant_guard.mail_delivery_repair_anchored(v_tenant,p_gift_id,p_purpose,p_source_id);
EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM = 'tenant_guard: another tenant is already set in this transaction' THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501';
  END IF;
  RAISE;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.mail_delivery_repair_anchored(uuid,uuid,text,uuid), public.mail_delivery_repair_anchored(uuid,uuid,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.mail_delivery_repair_anchored(uuid,uuid,text,uuid), public.mail_delivery_repair_anchored(uuid,uuid,text,uuid) TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.mail_prepare_test_request(uuid,uuid,uuid,uuid) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.mail_delivery_open_anchored(uuid,uuid,jsonb) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.mail_delivery_claim_anchored(uuid,uuid,uuid,text,jsonb,text,text,boolean) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.mail_delivery_settle_anchored(uuid,uuid,uuid,text,text,text,text,timestamptz) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.mail_delivery_repair_anchored(uuid,uuid,text,uuid) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
NOTIFY pgrst, 'reload schema';
COMMIT;

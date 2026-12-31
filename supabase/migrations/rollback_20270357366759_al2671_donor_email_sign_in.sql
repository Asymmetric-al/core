-- Down for 20270357366759_al2671_donor_email_sign_in.sql (AL-2671). Run it as the migrating
-- role, after the donor app that asks for sign-in mails is rolled back.
--
-- It ends every open sign-in mail, drops the commands and the two columns, and restores
-- the bodies and the view that the migration changed. Rows of the kind sign_in stay, as
-- 'replaced'. It keeps the wider checks on public.email_send_logs, because records with the
-- purpose auth_sign_in may exist; every other record passes them as before.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on tenant_guard.mail_gateway_anchors, then on
-- public.protected_action_links. Each wait is at most five seconds.
--
-- 20270357366759 can run again after this file. It adds the three checks again as NOT VALID,
-- so run 20270357366760 again after it.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.take_sign_in_mail(text,text);
DO $move$
DECLARE
  v_body text := pg_catalog.pg_get_functiondef('private.count_link_issuance(text,text,integer)'::regprocedure);
BEGIN
  EXECUTE pg_catalog.replace(pg_catalog.replace(v_body,
    'FUNCTION private.count_link_issuance(p_account text, p_address text, p_address_limit integer)',
    'FUNCTION public.take_link_issuance(p_account text, p_address text)'),
    'v_address_hits <= p_address_limit;', 'v_address_hits <= 10;');
END $move$;
DROP FUNCTION private.count_link_issuance(text,text,integer);
DROP FUNCTION public.issue_sign_in(uuid,uuid,text,text,bytea,bytea,integer),
  public.redeem_sign_in(uuid,text,bytea,bytea,bytea), public.bind_sign_in(uuid,text,bytea,uuid),
  public.release_sign_in(uuid,text,bytea);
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

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.record_mail_communication()'::regprocedure);
  before_text constant text := $old$    WHEN 'auth_sign_in' THEN
      RETURN NULL;
$old$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.record_mail_communication()';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, '');
END $edit$;
DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.require_mail_source(uuid,uuid,jsonb)'::regprocedure);
  before_text constant text := $old$  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose='auth_sign_in' THEN
    PERFORM 1 FROM public.protected_action_links l
      WHERE l.tenant_id=p_tenant_id AND l.id=p_id AND l.kind='sign_in' AND l.id=v_recipient
        AND p_request->>'recipient_kind'='typed' AND l.status='issued'
        AND l.expires_at>pg_catalog.clock_timestamp() FOR SHARE;
  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose='auth_monthly_gift_proof' THEN$old$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.require_mail_source(uuid,uuid,jsonb)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, $new$  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose='auth_monthly_gift_proof' THEN$new$);
END $edit$;
CREATE OR REPLACE FUNCTION public.mail_link_source_id(p_kind text,p_selector text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT i.id FROM public.membership_invitations i WHERE p_kind='invitation' AND i.selector=p_selector
  UNION ALL SELECT l.id FROM public.protected_action_links l WHERE l.kind=p_kind AND l.selector=p_selector
    AND p_kind IN ('registration','recovery','account_claim','monthly_gift_proof','address_change_current','address_change_new')
$$;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.issue_account_claim_after_link(uuid,text,bytea,bigint,uuid,bytea)'::regprocedure);
  before_text constant text := $old$ARRAY['registration', 'sign_in']$old$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.issue_account_claim_after_link(uuid,text,bytea,bigint,uuid,bytea)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, $new$ARRAY['registration']$new$);
END $edit$;
DROP FUNCTION tenant_guard.issue_sign_in(uuid,text,text,bytea,bytea,integer),
  tenant_guard.redeem_sign_in(uuid,text,bytea,bytea,bytea), tenant_guard.bind_sign_in(uuid,text,bytea,uuid),
  tenant_guard.release_sign_in(uuid,text,bytea);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
DROP FUNCTION private.donor_account_host(uuid);
UPDATE public.protected_action_links SET status = 'replaced', ended_at = pg_catalog.now()
 WHERE kind = 'sign_in' AND status <> 'replaced';
DELETE FROM public.field_policies WHERE record_type = 'protected_action_links'
   AND field_key IN ('code_digest', 'code_tries');
ALTER TABLE public.protected_action_links DROP CONSTRAINT protected_action_links_code_check,
  DROP COLUMN code_digest, DROP COLUMN code_tries;
NOTIFY pgrst, 'reload schema';
COMMIT;

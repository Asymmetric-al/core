-- EXPAND-EXCEPTION: The one REVOKE without a GRANT covers private.count_link_issuance, which this file creates; only functions of this file call it, as their owner. No existing grant changes. issue=AL-2671
-- AL-2671 (FR-59, FR-87). On an organization's own donor address a donor signs in
-- with one mail: a link and an eight-digit code, both of one row in
-- public.protected_action_links. Using either one, or asking for a newer mail, ends
-- both. This migration adds that row's kind, sign_in, its commands and its mail
-- purpose, auth_sign_in. Nothing calls them before the donor app that ships with it.
--
-- No login is looked up when the mail is asked for. issue_sign_in writes the row
-- without one, redeem_sign_in proves the mailbox by link or by code, bind_sign_in
-- names the confirmed login of exactly that mailbox, and release_sign_in gives a
-- proof back that led to no session. The code is stored only as a digest that needs
-- a secret of the browser that asked, and a row takes at most five wrong codes. The four
-- public wrappers read the organization from a stored row: the sender the mail goes out
-- from, or the link itself.
--
-- Changes to what exists:
-- 1. public.protected_action_links: two columns, one check (NOT VALID, validated by
--    20270357366766) and closed field_policies rows. The one default is a constant, so no
--    row is written.
-- 2. tenant_guard.issue_account_claim_after_link also accepts a sign_in link.
-- 3. The mail purpose: tenant_guard.mail_gateway_anchors, public.mail_link_source_id,
--    private.require_mail_source, private.record_mail_communication (no history event,
--    like auth_registration), and the two checks of public.email_send_logs (NOT VALID,
--    validated by 20270357366766). Every row they allowed, they allow.
-- 4. public.take_link_issuance keeps its signature, owner, grants and answers. Its body
--    moves to private.count_link_issuance, which takes the limit for one visitor as an
--    argument: 10 for the older mails, 30 for public.take_sign_in_mail, because many
--    donors at one event share one internet address.
-- Functions that change a line are patched from the definition in the database, so later
-- changes stay.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on tenant_guard.mail_gateway_anchors, then on
-- public.protected_action_links, then on public.email_send_logs. Live mail takes them in
-- that order. Nothing is scanned. Each wait is at most five seconds.
--
-- Expand only. The running release never writes a sign_in row, and its own rows pass
-- every check. Ship the database first: an app without these functions sends no such mail.
--
-- Recovery. This file runs in one transaction. A second run fails at the new column,
-- which then exists, and changes nothing. The check is true only once this file has
-- committed. Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.release_sign_in(uuid,text,bytea)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.take_sign_in_mail(text,text)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366765.
--
-- Grants: docs/security/function-execute-grants/al-2671-donor-email-sign-in.md.
-- Down: rollback_20270357366765_al2671_donor_email_sign_in.sql.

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

ALTER TABLE public.protected_action_links
  ADD COLUMN code_digest bytea,
  ADD COLUMN code_tries smallint NOT NULL DEFAULT 0,
  ADD CONSTRAINT protected_action_links_code_check CHECK (
    (kind = 'sign_in' OR code_digest IS NULL)
    -- 'replaced' without a digest: what the down file leaves behind.
    AND (kind <> 'sign_in' OR code_digest IS NOT NULL OR status = 'replaced')
    AND (code_digest IS NULL
         OR (pg_catalog.octet_length(code_digest) = 32 AND surface = 'donor_account'))
    AND code_tries BETWEEN 0 AND 5) NOT VALID;
INSERT INTO public.field_policies
  (record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category)
SELECT 'protected_action_links', f.k, s.v, NULL, false, false, false, 'security'::public.field_sensitivity_category
  FROM (VALUES ('code_digest'), ('code_tries')) AS f(k)
 CROSS JOIN (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export')) AS s(v);

CREATE FUNCTION private.donor_account_host(p_tenant_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT n.label || '.' || h.account_zone
    FROM private.donor_account_names AS n
    JOIN public.tenants AS t ON t.id = n.tenant_id AND t.status IN ('active', 'suspended')
    JOIN private.core_surface_hosts AS h ON h.surface = 'donor_account' AND h.account_zone IS NOT NULL
   WHERE n.tenant_id = p_tenant_id AND n.is_current;
$$;
REVOKE ALL ON FUNCTION private.donor_account_host(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.donor_account_host(uuid) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.issue_sign_in(p_tenant_id uuid, p_email text, p_selector text,
  p_verifier_digest bytea, p_code_digest bytea, p_lifetime_seconds integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_host text;
  v_email text;
  v_expires timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_email := public.normalize_email(p_email);
  v_expires := pg_catalog.now() + pg_catalog.make_interval(secs => p_lifetime_seconds);
  v_host := private.donor_account_host(p_tenant_id);
  IF v_host IS NULL OR v_email IS NULL OR (p_lifetime_seconds BETWEEN 60 AND 3600) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  UPDATE public.protected_action_links AS l
     SET status = 'replaced', ended_at = pg_catalog.now()
   WHERE l.tenant_id = p_tenant_id AND l.kind = 'sign_in' AND l.recipient_email_normalized = v_email
     AND l.status IN ('issued', 'redeemed', 'opened');
  INSERT INTO public.protected_action_links (tenant_id, kind, surface, host, name_generation,
    recipient_email_normalized, recipient_epoch, selector, verifier_digest_version, verifier_digest,
    code_digest, names_giving_history, expires_at, status)
  VALUES (p_tenant_id, 'sign_in', 'donor_account', v_host, 0, v_email, 0, p_selector, 1,
    p_verifier_digest, p_code_digest, true, v_expires, 'issued');
  RETURN pg_catalog.jsonb_build_object('issued', true, 'host', v_host, 'expires_at', v_expires);
END $$;

CREATE FUNCTION tenant_guard.redeem_sign_in(p_tenant_id uuid, p_selector text, p_verifier_digest bytea,
  p_code_digest bytea, p_landing_digest bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_link public.protected_action_links;
  v_now timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  -- A link brings the verifier of its own address, a code the digest made with the secret of
  -- the browser that asked. Never both.
  IF (p_verifier_digest IS NULL) = (p_code_digest IS NULL) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  SELECT l.* INTO v_link FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.kind = 'sign_in' AND l.selector = p_selector COLLATE "C"
     FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR NOT private.protected_link_host_admits(p_tenant_id, v_link.name_generation, v_link.surface, v_link.host)
     OR (p_verifier_digest IS NOT NULL
         AND NOT private.digests_equal(v_link.verifier_digest, p_verifier_digest)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  IF v_link.status <> 'issued' OR v_link.expires_at < v_now + INTERVAL '1 second' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'ended');
  END IF;
  IF p_code_digest IS NOT NULL THEN
    IF v_link.code_tries >= 5 THEN
      RETURN pg_catalog.jsonb_build_object('status', 'refused');
    END IF;
    IF NOT private.digests_equal(v_link.code_digest, p_code_digest) THEN
      UPDATE public.protected_action_links AS l SET code_tries = l.code_tries + 1
       WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
      RETURN pg_catalog.jsonb_build_object('status', 'refused');
    END IF;
  END IF;
  IF private.is_platform_operator(private.login_by_email(v_link.recipient_email_normalized)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  IF p_landing_digest IS NOT NULL THEN
    UPDATE public.protected_action_links AS l
       SET status = 'redeemed', redeemed_at = v_now, landing_digest = p_landing_digest,
           landing_expires_at = v_now + INTERVAL '5 minutes'
     WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'status', CASE WHEN p_landing_digest IS NULL THEN 'ready' ELSE 'redeemed' END,
    'email', v_link.recipient_email_normalized);
END $$;

CREATE FUNCTION tenant_guard.bind_sign_in(p_tenant_id uuid, p_selector text, p_landing_digest bytea, p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  UPDATE public.protected_action_links AS l
     SET status = 'opened', opened_at = pg_catalog.clock_timestamp(),
         recipient_user_id = p_user_id, recipient_epoch = private.login_link_epoch(p_user_id)
   WHERE l.tenant_id = p_tenant_id AND l.kind = 'sign_in' AND l.selector = p_selector COLLATE "C"
     AND l.status = 'redeemed' AND l.landing_expires_at > pg_catalog.clock_timestamp()
     AND private.digests_equal(l.landing_digest, p_landing_digest)
     AND private.login_confirmed_email(p_user_id) = l.recipient_email_normalized
     AND NOT private.is_platform_operator(p_user_id);
  RETURN FOUND;
END $$;
CREATE FUNCTION tenant_guard.release_sign_in(p_tenant_id uuid, p_selector text, p_landing_digest bytea)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  -- Gives back a sign-in that led to no session. A bound row is 'opened', a newer mail makes it 'replaced'.
  UPDATE public.protected_action_links AS l
     SET status = 'issued', redeemed_at = NULL, landing_digest = NULL, landing_expires_at = NULL
   WHERE l.tenant_id = p_tenant_id AND l.kind = 'sign_in' AND l.selector = p_selector COLLATE "C"
     AND l.status = 'redeemed' AND l.landing_expires_at > pg_catalog.clock_timestamp()
     AND l.expires_at > pg_catalog.clock_timestamp()
     AND private.digests_equal(l.landing_digest, p_landing_digest);
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION tenant_guard.issue_sign_in(uuid,text,text,bytea,bytea,integer),
  tenant_guard.redeem_sign_in(uuid,text,bytea,bytea,bytea),
  tenant_guard.bind_sign_in(uuid,text,bytea,uuid),
  tenant_guard.release_sign_in(uuid,text,bytea) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.issue_sign_in(uuid,text,text,bytea,bytea,integer),
  tenant_guard.redeem_sign_in(uuid,text,bytea,bytea,bytea),
  tenant_guard.bind_sign_in(uuid,text,bytea,uuid),
  tenant_guard.release_sign_in(uuid,text,bytea) TO service_role;

DO $patch$
DECLARE
  v_body text := pg_catalog.pg_get_functiondef(
    'tenant_guard.issue_account_claim_after_link(uuid,text,bytea,bigint,uuid,bytea)'::regprocedure);
  v_old constant text := $q$ARRAY['registration']$q$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_old), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.issue_account_claim_after_link';
  END IF;
  EXECUTE pg_catalog.replace(v_body, v_old, $q$ARRAY['registration', 'sign_in']$q$);
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.issue_sign_in(p_expected_tenant_id uuid, p_sender_id uuid, p_email text, p_selector text,
  p_verifier_digest bytea, p_code_digest bytea, p_lifetime_seconds integer)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT e.tenant_id INTO v_tenant FROM public.tenant_email_settings AS e
   WHERE e.tenant_id = p_expected_tenant_id AND e.id = p_sender_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  RETURN tenant_guard.issue_sign_in(v_tenant, p_email, p_selector, p_verifier_digest, p_code_digest, p_lifetime_seconds);
END $$;
CREATE FUNCTION public.redeem_sign_in(p_expected_tenant_id uuid, p_selector text, p_verifier_digest bytea,
  p_code_digest bytea, p_landing_digest bytea)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT l.tenant_id INTO v_tenant FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_expected_tenant_id AND l.selector = p_selector;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN tenant_guard.redeem_sign_in(v_tenant, p_selector, p_verifier_digest, p_code_digest, p_landing_digest);
END $$;
CREATE FUNCTION public.bind_sign_in(p_expected_tenant_id uuid, p_selector text, p_landing_digest bytea, p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT l.tenant_id INTO v_tenant FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_expected_tenant_id AND l.selector = p_selector;
  IF v_tenant IS NULL THEN
    RETURN false;
  END IF;
  RETURN tenant_guard.bind_sign_in(v_tenant, p_selector, p_landing_digest, p_user_id);
END $$;
CREATE FUNCTION public.release_sign_in(p_expected_tenant_id uuid, p_selector text, p_landing_digest bytea)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT l.tenant_id INTO v_tenant FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_expected_tenant_id AND l.selector = p_selector;
  IF v_tenant IS NULL THEN
    RETURN false;
  END IF;
  RETURN tenant_guard.release_sign_in(v_tenant, p_selector, p_landing_digest);
END $$;
REVOKE ALL ON FUNCTION public.issue_sign_in(uuid,uuid,text,text,bytea,bytea,integer),
  public.redeem_sign_in(uuid,text,bytea,bytea,bytea), public.bind_sign_in(uuid,text,bytea,uuid),
  public.release_sign_in(uuid,text,bytea)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_sign_in(uuid,uuid,text,text,bytea,bytea,integer),
  public.redeem_sign_in(uuid,text,bytea,bytea,bytea), public.bind_sign_in(uuid,text,bytea,uuid),
  public.release_sign_in(uuid,text,bytea)
  TO service_role;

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
      'auth_address_changed', 'auth_account_claim', 'auth_monthly_gift_proof', 'auth_account_address', 'auth_sign_in',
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
              'test_send', 'auth_invitation', 'auth_address_change_new', 'auth_sign_in'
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
              'auth_account_claim', 'auth_monthly_gift_proof', 'auth_account_address', 'auth_sign_in'
            )) = (source_kind = 'auth_request')
            AND (purpose = 'auth_address_changed') = (source_kind = 'address_change')
            AND (purpose NOT IN (
              'auth_recovery', 'auth_registration', 'auth_invitation',
              'auth_address_change_current', 'auth_address_change_new',
              'auth_address_changed', 'auth_account_claim', 'auth_monthly_gift_proof', 'auth_account_address', 'auth_sign_in'
            ) OR staged_gift_id IS NULL)
            AND (purpose NOT IN ('receipt', 'updated_receipt') OR staged_gift_id IS NOT NULL)
        END
      )
    ) NOT VALID;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.record_mail_communication()'::regprocedure);
  before_text constant text := $old$    WHEN 'test_send', 'auth_registration', 'auth_invitation',$old$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.record_mail_communication()';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, $new$    WHEN 'auth_sign_in' THEN
      RETURN NULL;
    WHEN 'test_send', 'auth_registration', 'auth_invitation',$new$);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.require_mail_source(uuid,uuid,jsonb)'::regprocedure);
  before_text constant text := $old$  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose='auth_monthly_gift_proof' THEN$old$;
  after_text constant text := $new$  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose='auth_sign_in' THEN
    PERFORM 1 FROM public.protected_action_links l
      WHERE l.tenant_id=p_tenant_id AND l.id=p_id AND l.kind='sign_in' AND l.id=v_recipient
        AND p_request->>'recipient_kind'='typed' AND l.status='issued'
        AND l.expires_at>pg_catalog.clock_timestamp() FOR SHARE;
  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose='auth_monthly_gift_proof' THEN$new$;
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
    AND p_kind IN ('registration','recovery','account_claim','monthly_gift_proof','sign_in','address_change_current','address_change_new')
$$;
-- The body of public.take_link_issuance moves to private.count_link_issuance with the visitor limit as argument.
DO $move$
DECLARE
  v_body text := pg_catalog.pg_get_functiondef('public.take_link_issuance(text,text)'::regprocedure);
  v_name constant text := 'FUNCTION public.take_link_issuance(p_account text, p_address text)';
  v_limit constant text := 'v_address_hits <= 10;';
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_name), 1) IS DISTINCT FROM 2
     OR pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_limit), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.take_link_issuance(text,text)';
  END IF;
  EXECUTE pg_catalog.replace(pg_catalog.replace(v_body, v_name,
    'FUNCTION private.count_link_issuance(p_account text, p_address text, p_address_limit integer)'),
    v_limit, 'v_address_hits <= p_address_limit;');
END $move$;
REVOKE ALL ON FUNCTION private.count_link_issuance(text,text,integer) FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.take_link_issuance(p_account text, p_address text)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.count_link_issuance(p_account, p_address, 10) $$;
CREATE FUNCTION public.take_sign_in_mail(p_account text, p_address text)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.count_link_issuance(p_account, p_address, 30) $$;
REVOKE ALL ON FUNCTION public.take_sign_in_mail(text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.take_sign_in_mail(text,text) TO service_role;
COMMENT ON FUNCTION private.donor_account_host(uuid) IS
  'The current donor account address of an active or suspended organization (AL-2671). NULL while no donor account zone is written.';
COMMENT ON FUNCTION public.issue_sign_in(uuid,uuid,text,text,bytea,bytea,integer) IS
  'Wrapper of tenant_guard.issue_sign_in for the service key (AL-2671): one sign-in mail with a link and a code; a newer one ends the older.';
COMMENT ON FUNCTION public.redeem_sign_in(uuid,text,bytea,bytea,bytea) IS
  'Wrapper of tenant_guard.redeem_sign_in for the service key (AL-2671): proves the mailbox by link or by code, once. Without a landing digest it only looks.';
COMMENT ON FUNCTION public.bind_sign_in(uuid,text,bytea,uuid) IS
  'Wrapper of tenant_guard.bind_sign_in for the service key (AL-2671): names the confirmed login of the proven mailbox.';
COMMENT ON FUNCTION public.release_sign_in(uuid,text,bytea) IS
  'Wrapper of tenant_guard.release_sign_in for the service key (AL-2671): gives back a proof that led to no session.';
COMMENT ON FUNCTION private.count_link_issuance(text,text,integer) IS
  'Counts a mail with a link per account and per visitor (AL-2671). The body of public.take_link_issuance, with the limit for one visitor as an argument.';
COMMENT ON FUNCTION public.take_sign_in_mail(text,text) IS
  'Counts a sign-in mail (AL-2671): 3 per mailbox, together with the other mails, and 30 per visitor, in 15 minutes.';

NOTIFY pgrst, 'reload schema';
COMMIT;
